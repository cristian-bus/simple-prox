-- ==============================================================================
-- SIMPLE PROX — ESTRATEGIA DE REVERSIÓN A (PRE-USO EN PRODUCCIÓN)
-- Escenario: Aún NO existen pagos con status = 'voided' ni filas en
--            public.distributor_payment_audit_log.
-- Si existiera algún pago anulado o fila de auditoría, ABORTA automáticamente
-- para evitar pérdida de trazabilidad o inconsistencia contable (usar Estrategia B).
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- Guarda de seguridad: abortar si ya existen anulaciones o auditoría registrada
DO $$
DECLARE
  v_voided_cnt integer;
  v_audit_cnt integer;
BEGIN
  SELECT count(*) INTO v_voided_cnt FROM public.distributor_payments WHERE status = 'voided';
  SELECT count(*) INTO v_audit_cnt FROM public.distributor_payment_audit_log;
  IF v_voided_cnt > 0 OR v_audit_cnt > 0 THEN
    RAISE EXCEPTION 'ABORTANDO ROLLBACK A: Existen % pagos anulados y % registros de auditoría. Utilice obligatoriamente la Estrategia de Reversión B para preservar el historial financiero.', v_voided_cnt, v_audit_cnt;
  END IF;
END $$;

-- 1. Eliminar RPCs
DROP FUNCTION IF EXISTS public.rpc_void_distributor_payment(uuid, text);
DROP FUNCTION IF EXISTS public.rpc_update_distributor_payment_metadata(uuid, text, text, text, text, text);

-- 2. Eliminar triggers nuevos
DROP TRIGGER IF EXISTS trg_recalc_invoice_on_payment_void ON public.distributor_payments;
DROP TRIGGER IF EXISTS trg_guard_payment_immutability ON public.distributor_payments;
DROP TRIGGER IF EXISTS trg_block_payment_physical_delete ON public.distributor_payments;
DROP TRIGGER IF EXISTS trg_block_audit_log_mutation ON public.distributor_payment_audit_log;

DROP FUNCTION IF EXISTS public.fn_recalc_invoice_on_payment_void();
DROP FUNCTION IF EXISTS public.fn_guard_payment_immutability();
DROP FUNCTION IF EXISTS public.fn_block_payment_physical_delete();
DROP FUNCTION IF EXISTS public.fn_block_audit_log_mutation();

-- 3. Eliminar tabla de auditoría (vacía verificada)
DROP TABLE IF EXISTS public.distributor_payment_audit_log;

-- 4. Restaurar definiciones originales previas de fn_process_distributor_payment y fn_check_overdue_invoices
CREATE OR REPLACE FUNCTION public.fn_process_distributor_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_inv RECORD;
  v_new_paid NUMERIC(12,2);
  v_new_status TEXT;
BEGIN
  IF EXISTS (SELECT 1 FROM public.distributor_payments WHERE idempotency_key = NEW.idempotency_key) THEN
    RAISE EXCEPTION 'Operación duplicada: Ya existe un cobro registrado con la clave de idempotencia %.', NEW.idempotency_key;
  END IF;

  SELECT * INTO v_inv FROM public.distributor_invoices
  WHERE id = NEW.invoice_id FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cuota/Factura % inexistente.', NEW.invoice_id;
  END IF;

  IF (v_inv.amount_paid + NEW.amount) > v_inv.amount_original THEN
    RAISE EXCEPTION 'Monto inválido: El pago de % supera el saldo pendiente de % (Original: %, Pagado antes: %).',
      NEW.amount, (v_inv.amount_original - v_inv.amount_paid), v_inv.amount_original, v_inv.amount_paid;
  END IF;

  v_new_paid := v_inv.amount_paid + NEW.amount;

  IF v_new_paid >= v_inv.amount_original THEN
    v_new_status := 'paid';
  ELSE
    v_new_status := 'partial';
  END IF;

  IF NEW.created_by IS NULL THEN
    NEW.created_by := auth.uid();
  END IF;

  UPDATE public.distributor_invoices
  SET amount_paid = v_new_paid,
      status = v_new_status,
      updated_at = timezone('utc'::text, now())
  WHERE id = NEW.invoice_id;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_check_overdue_invoices()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_updated integer;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres') THEN
    IF NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Acceso denegado: se requieren privilegios administrativos para ejecutar el mantenimiento de cuotas.';
    END IF;
  END IF;

  UPDATE public.distributor_invoices
  SET status = 'overdue',
      updated_at = timezone('utc'::text, now())
  WHERE status IN ('pending', 'partial')
    AND due_date < CURRENT_DATE
    AND amount_paid < amount_original;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$function$;

-- 5. Quitar índice, constraints y columnas nuevas de distributor_payments
DROP INDEX IF EXISTS public.idx_distributor_payments_invoice_active;

ALTER TABLE public.distributor_payments
  DROP CONSTRAINT IF EXISTS distributor_payments_void_consistency_check,
  DROP CONSTRAINT IF EXISTS distributor_payments_status_check,
  DROP COLUMN IF EXISTS status,
  DROP COLUMN IF EXISTS voided_at,
  DROP COLUMN IF EXISTS voided_by,
  DROP COLUMN IF EXISTS voided_by_email,
  DROP COLUMN IF EXISTS void_reason,
  DROP COLUMN IF EXISTS receipt_number,
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS updated_by;

COMMIT;
