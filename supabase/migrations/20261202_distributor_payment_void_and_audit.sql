-- ==============================================================================
-- SIMPLE PROX — MIGRACIÓN SQL DEFINITIVA (ENTORNO AISLADO / PROPUESTA)
-- MÓDULO: ANULACIÓN SEGURA, CORRECCIÓN ADMINISTRATIVA Y AUDITORÍA DE PAGOS B2B
-- Proyecto objetivo futuro: qtixbiikhvhzwshfgyeo
-- Correcciones obligatorias aplicadas:
--   1. NEW.created_by := auth.uid() forzado server-side (sin confiar en cliente).
--   2. Campos de auditoría (updated_by, created_at, updated_at, status, voided_*)
--      protegidos contra manipulación durante INSERT y UPDATE.
--   3. Validación explícita auth.uid() IS NULL y public.is_active_admin() IS NOT TRUE
--      (rechaza tanto FALSE como NULL).
--   4. Uso directo de now() para todas las columnas timestamptz.
--   5. Constraint CHECK reforzada exigiendo voided_by IS NOT NULL en pagos voided.
--   6. Permisos efectivos mínimos (REVOKE ALL + GRANT SELECT/EXECUTE estrictos).
--   7. Zona horaria argentina (America/Argentina/Buenos_Aires) coherente en due_date.
--   8. Bloqueo determinista (1° distributor_invoices, 2° distributor_payments)
--      anti-deadlock para concurrencia de altas, anulaciones y ediciones.
--   9. Defensa física anti-DELETE en distributor_payments y audit_log.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- 1. Extender public.distributor_payments con columnas retrocompatibles
ALTER TABLE public.distributor_payments
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS voided_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS voided_by uuid NULL,
  ADD COLUMN IF NOT EXISTS voided_by_email text NULL,
  ADD COLUMN IF NOT EXISTS void_reason text NULL,
  ADD COLUMN IF NOT EXISTS receipt_number text NULL,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN IF NOT EXISTS updated_by uuid NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'distributor_payments_status_check'
  ) THEN
    ALTER TABLE public.distributor_payments
      ADD CONSTRAINT distributor_payments_status_check
      CHECK (status IN ('active', 'voided'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'distributor_payments_void_consistency_check'
  ) THEN
    ALTER TABLE public.distributor_payments
      ADD CONSTRAINT distributor_payments_void_consistency_check
      CHECK (
        (
          status = 'active'
          AND voided_at IS NULL
          AND voided_by IS NULL
          AND voided_by_email IS NULL
          AND void_reason IS NULL
        )
        OR
        (
          status = 'voided'
          AND voided_at IS NOT NULL
          AND voided_by IS NOT NULL
          AND void_reason IS NOT NULL
          AND length(trim(void_reason)) >= 5
          AND length(trim(void_reason)) <= 500
        )
      );
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_distributor_payments_invoice_active
  ON public.distributor_payments (invoice_id)
  WHERE status = 'active';

-- 2. Tabla inmutable de auditoría de pagos
CREATE TABLE IF NOT EXISTS public.distributor_payment_audit_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id uuid NOT NULL REFERENCES public.distributor_payments(id) ON DELETE RESTRICT,
  invoice_id uuid NOT NULL REFERENCES public.distributor_invoices(id) ON DELETE RESTRICT,
  action text NOT NULL CHECK (action IN ('void', 'admin_update')),
  reason text NOT NULL CHECK (length(trim(reason)) >= 5 AND length(trim(reason)) <= 500),
  actor_user_id uuid NOT NULL,
  actor_email text NULL,
  old_values jsonb NOT NULL,
  new_values jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_audit_payment_created
  ON public.distributor_payment_audit_log (payment_id, created_at DESC);

ALTER TABLE public.distributor_payment_audit_log ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "payment_audit_admin_select" ON public.distributor_payment_audit_log;
CREATE POLICY "payment_audit_admin_select"
  ON public.distributor_payment_audit_log
  FOR SELECT TO authenticated
  USING (public.is_active_admin() IS TRUE);

-- Permisos efectivos estrictos sobre la tabla de auditoría (solo lectura para authenticated vía RLS)
REVOKE ALL ON TABLE public.distributor_payment_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.distributor_payment_audit_log TO authenticated;

-- 3. Protección física anti-modificación / anti-eliminación sobre auditoría y pagos
CREATE OR REPLACE FUNCTION public.fn_block_audit_log_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Violación de Integridad de Auditoría: Los registros de distributor_payment_audit_log son estrictamente inmutables (no se permite % ).', TG_OP;
END;
$function$;

DROP TRIGGER IF EXISTS trg_block_audit_log_mutation ON public.distributor_payment_audit_log;
CREATE TRIGGER trg_block_audit_log_mutation
  BEFORE UPDATE OR DELETE ON public.distributor_payment_audit_log
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_block_audit_log_mutation();

CREATE OR REPLACE FUNCTION public.fn_block_payment_physical_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  RAISE EXCEPTION 'Violación de Integridad Contable: No se permite eliminar físicamente un pago. Utilice la anulación lógica (rpc_void_distributor_payment).';
END;
$function$;

DROP TRIGGER IF EXISTS trg_block_payment_physical_delete ON public.distributor_payments;
CREATE TRIGGER trg_block_payment_physical_delete
  BEFORE DELETE ON public.distributor_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_block_payment_physical_delete();

-- 4. Reforzar trigger BEFORE INSERT en distributor_payments
CREATE OR REPLACE FUNCTION public.fn_process_distributor_payment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor_id uuid;
  v_inv RECORD;
  v_active_paid NUMERIC(12,2);
  v_new_paid NUMERIC(12,2);
  v_new_status TEXT;
  v_today_ar DATE;
BEGIN
  -- Validar identidad y privilegios administrativos (rechazando explícitamente NULL y FALSE)
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sesión no autenticada (auth.uid nulo).';
  END IF;
  IF public.is_active_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Acceso denegado: se requieren privilegios administrativos activos para registrar pagos.';
  END IF;

  -- Validar clave de idempotencia
  IF EXISTS (SELECT 1 FROM public.distributor_payments WHERE idempotency_key = NEW.idempotency_key) THEN
    RAISE EXCEPTION 'Operación duplicada: Ya existe un cobro registrado con la clave de idempotencia %.', NEW.idempotency_key;
  END IF;

  -- Forzar server-side todos los campos de identidad, estado y auditoría (nunca confiar en el cliente)
  NEW.created_by := v_actor_id;
  NEW.created_at := now();
  NEW.updated_at := now();
  NEW.updated_by := NULL;
  NEW.status := 'active';
  NEW.voided_at := NULL;
  NEW.voided_by := NULL;
  NEW.voided_by_email := NULL;
  NEW.void_reason := NULL;

  -- Bloqueo pesimista sobre la cuota (mismo orden raíz que anulación/edición)
  SELECT * INTO v_inv
  FROM public.distributor_invoices
  WHERE id = NEW.invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cuota/Factura % inexistente.', NEW.invoice_id;
  END IF;

  IF v_inv.status = 'cancelled' THEN
    RAISE EXCEPTION 'No se puede registrar un cobro sobre una cuota cancelada.';
  END IF;

  IF NEW.distributor_id IS DISTINCT FROM v_inv.distributor_id THEN
    RAISE EXCEPTION 'Inconsistencia: el distribuidor del pago (%) no coincide con el distribuidor de la cuota (%).',
      NEW.distributor_id, v_inv.distributor_id;
  END IF;

  -- Fuente única de verdad: suma de pagos activos existentes + nuevo pago
  SELECT COALESCE(SUM(amount), 0.00)
  INTO v_active_paid
  FROM public.distributor_payments
  WHERE invoice_id = NEW.invoice_id
    AND status = 'active';

  IF (v_active_paid + NEW.amount) > v_inv.amount_original THEN
    RAISE EXCEPTION 'Monto inválido: El pago de % supera el saldo pendiente de % (Original: %, Pagado activo: %).',
      NEW.amount, (v_inv.amount_original - v_active_paid), v_inv.amount_original, v_active_paid;
  END IF;

  v_new_paid := v_active_paid + NEW.amount;
  v_today_ar := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;

  IF v_new_paid >= v_inv.amount_original THEN
    v_new_status := 'paid';
  ELSIF v_inv.due_date < v_today_ar THEN
    v_new_status := 'overdue';
  ELSE
    v_new_status := 'partial';
  END IF;

  -- Actualización atómica con pg_trigger_depth() = 2 (cumple trg_enforce_invoice_integrity)
  UPDATE public.distributor_invoices
  SET amount_paid = v_new_paid,
      status = v_new_status,
      updated_at = now()
  WHERE id = NEW.invoice_id;

  RETURN NEW;
END;
$function$;

-- 5. Coherencia de zona horaria argentina y guarda IS NOT TRUE en fn_check_overdue_invoices()
CREATE OR REPLACE FUNCTION public.fn_check_overdue_invoices()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_updated integer;
  v_today_ar date;
BEGIN
  IF current_user NOT IN ('service_role', 'postgres') THEN
    IF auth.uid() IS NULL OR public.is_active_admin() IS NOT TRUE THEN
      RAISE EXCEPTION 'Acceso denegado: se requieren privilegios administrativos activos para ejecutar el mantenimiento de cuotas.';
    END IF;
  END IF;

  v_today_ar := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;

  UPDATE public.distributor_invoices
  SET status = 'overdue',
      updated_at = now()
  WHERE status IN ('pending', 'partial')
    AND due_date < v_today_ar
    AND amount_paid < amount_original;

  GET DIAGNOSTICS v_updated = ROW_COUNT;
  RETURN v_updated;
END;
$function$;

-- 6. Trigger BEFORE UPDATE en distributor_payments: blindar campos inmutables y auditoría
CREATE OR REPLACE FUNCTION public.fn_guard_payment_immutability()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.invoice_id IS DISTINCT FROM OLD.invoice_id
     OR NEW.distributor_id IS DISTINCT FROM OLD.distributor_id
     OR NEW.amount IS DISTINCT FROM OLD.amount
     OR NEW.payment_date IS DISTINCT FROM OLD.payment_date
     OR NEW.idempotency_key IS DISTINCT FROM OLD.idempotency_key
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Violación de Integridad Contable: No se permite modificar importe, cuota, distribuidor, fecha contable, creador ni clave de idempotencia de un pago.';
  END IF;

  IF OLD.status = 'voided' THEN
    RAISE EXCEPTION 'Operación no permitida: Un pago anulado es estrictamente inmutable y no puede modificarse ni reactivarse.';
  END IF;

  IF NEW.status = 'active' THEN
    IF NEW.voided_at IS NOT NULL OR NEW.voided_by IS NOT NULL OR NEW.voided_by_email IS NOT NULL OR NEW.void_reason IS NOT NULL THEN
      RAISE EXCEPTION 'Violación de Integridad: Un pago vigente no puede contener metadatos de anulación.';
    END IF;
  END IF;

  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_payment_immutability ON public.distributor_payments;
CREATE TRIGGER trg_guard_payment_immutability
  BEFORE UPDATE ON public.distributor_payments
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_guard_payment_immutability();

-- 7. Trigger AFTER UPDATE OF status en distributor_payments: recálculo atómico de cuota
CREATE OR REPLACE FUNCTION public.fn_recalc_invoice_on_payment_void()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_inv RECORD;
  v_new_paid NUMERIC(12,2);
  v_new_status TEXT;
  v_today_ar DATE;
BEGIN
  SELECT * INTO v_inv
  FROM public.distributor_invoices
  WHERE id = NEW.invoice_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cuota % inexistente durante recálculo por anulación.', NEW.invoice_id;
  END IF;

  SELECT COALESCE(SUM(amount), 0.00)
  INTO v_new_paid
  FROM public.distributor_payments
  WHERE invoice_id = NEW.invoice_id
    AND status = 'active';

  v_today_ar := (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;

  IF v_inv.status = 'cancelled' THEN
    v_new_status := 'cancelled';
  ELSIF v_new_paid >= v_inv.amount_original THEN
    v_new_status := 'paid';
  ELSIF v_inv.due_date < v_today_ar THEN
    v_new_status := 'overdue';
  ELSIF v_new_paid > 0 THEN
    v_new_status := 'partial';
  ELSE
    v_new_status := 'pending';
  END IF;

  -- Ejecuta con pg_trigger_depth() = 2 (cumple trg_enforce_invoice_integrity sin debilitarlo)
  UPDATE public.distributor_invoices
  SET amount_paid = v_new_paid,
      status = v_new_status,
      updated_at = now()
  WHERE id = NEW.invoice_id;

  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_recalc_invoice_on_payment_void ON public.distributor_payments;
CREATE TRIGGER trg_recalc_invoice_on_payment_void
  AFTER UPDATE OF status ON public.distributor_payments
  FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status = 'voided')
  EXECUTE FUNCTION public.fn_recalc_invoice_on_payment_void();

-- 8. RPC 1: Anulación segura, atómica e idempotente de un pago
CREATE OR REPLACE FUNCTION public.rpc_void_distributor_payment(
  p_payment_id uuid,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor_id uuid;
  v_actor_email text;
  v_reason text;
  v_invoice_id uuid;
  v_inv_before RECORD;
  v_inv_after RECORD;
  v_pay RECORD;
  v_now timestamptz := now();
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sesión no autenticada (auth.uid nulo).';
  END IF;
  IF public.is_active_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Acceso denegado: se requieren privilegios administrativos activos.';
  END IF;

  v_actor_email := NULLIF(trim(coalesce(auth.jwt() ->> 'email', '')), '');
  v_reason := trim(coalesce(p_reason, ''));

  IF length(v_reason) < 5 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Motivo inválido: debe ingresar un motivo de anulación de entre 5 y 500 caracteres.';
  END IF;

  SELECT invoice_id INTO v_invoice_id
  FROM public.distributor_payments
  WHERE id = p_payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pago % inexistente.', p_payment_id;
  END IF;

  -- Orden determinista de bloqueos (1° cuota, 2° pago) anti-deadlock
  SELECT * INTO v_inv_before
  FROM public.distributor_invoices
  WHERE id = v_invoice_id
  FOR UPDATE;

  SELECT * INTO v_pay
  FROM public.distributor_payments
  WHERE id = p_payment_id
  FOR UPDATE;

  -- Protección atómica e idempotente contra doble anulación (consecutiva o concurrente)
  IF v_pay.status = 'voided' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'ALREADY_VOIDED',
      'message', 'Este pago ya fue anulado previamente.',
      'payment_id', v_pay.id,
      'voided_at', v_pay.voided_at,
      'voided_by', v_pay.voided_by,
      'voided_by_email', v_pay.voided_by_email,
      'void_reason', v_pay.void_reason,
      'invoice_amount_paid', v_inv_before.amount_paid,
      'invoice_balance', (v_inv_before.amount_original - v_inv_before.amount_paid),
      'invoice_status', v_inv_before.status
    );
  END IF;

  IF v_inv_before.status = 'cancelled' THEN
    RAISE EXCEPTION 'No se puede anular un pago perteneciente a una cuota cancelada.';
  END IF;

  UPDATE public.distributor_payments
  SET status = 'voided',
      voided_at = v_now,
      voided_by = v_actor_id,
      voided_by_email = v_actor_email,
      void_reason = v_reason,
      updated_by = v_actor_id
  WHERE id = p_payment_id;

  SELECT * INTO v_inv_after
  FROM public.distributor_invoices
  WHERE id = v_invoice_id;

  INSERT INTO public.distributor_payment_audit_log (
    payment_id, invoice_id, action, reason, actor_user_id, actor_email, old_values, new_values
  ) VALUES (
    p_payment_id,
    v_invoice_id,
    'void',
    v_reason,
    v_actor_id,
    v_actor_email,
    jsonb_build_object(
      'payment_status', v_pay.status,
      'payment_amount', v_pay.amount,
      'invoice_amount_paid', v_inv_before.amount_paid,
      'invoice_status', v_inv_before.status
    ),
    jsonb_build_object(
      'payment_status', 'voided',
      'voided_at', v_now,
      'voided_by', v_actor_id,
      'voided_by_email', v_actor_email,
      'invoice_amount_paid', v_inv_after.amount_paid,
      'invoice_balance', (v_inv_after.amount_original - v_inv_after.amount_paid),
      'invoice_status', v_inv_after.status
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'code', 'VOIDED',
    'payment_id', p_payment_id,
    'invoice_id', v_invoice_id,
    'voided_at', v_now,
    'voided_by', v_actor_id,
    'voided_by_email', v_actor_email,
    'invoice_amount_paid', v_inv_after.amount_paid,
    'invoice_balance', (v_inv_after.amount_original - v_inv_after.amount_paid),
    'invoice_status', v_inv_after.status
  );
END;
$function$;

-- 9. RPC 2: Corrección controlada de datos administrativos (solo pagos vigentes)
CREATE OR REPLACE FUNCTION public.rpc_update_distributor_payment_metadata(
  p_payment_id uuid,
  p_payment_method text,
  p_receipt_number text,
  p_reference_code text,
  p_notes text,
  p_reason text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor_id uuid;
  v_actor_email text;
  v_reason text;
  v_method text;
  v_receipt text;
  v_ref text;
  v_notes text;
  v_invoice_id uuid;
  v_pay RECORD;
BEGIN
  v_actor_id := auth.uid();
  IF v_actor_id IS NULL THEN
    RAISE EXCEPTION 'Acceso denegado: sesión no autenticada (auth.uid nulo).';
  END IF;
  IF public.is_active_admin() IS NOT TRUE THEN
    RAISE EXCEPTION 'Acceso denegado: se requieren privilegios administrativos activos.';
  END IF;

  v_actor_email := NULLIF(trim(coalesce(auth.jwt() ->> 'email', '')), '');
  v_reason := trim(coalesce(p_reason, ''));
  v_method := lower(trim(coalesce(p_payment_method, '')));
  v_receipt := NULLIF(trim(coalesce(p_receipt_number, '')), '');
  v_ref := NULLIF(trim(coalesce(p_reference_code, '')), '');
  v_notes := NULLIF(trim(coalesce(p_notes, '')), '');

  IF length(v_reason) < 5 OR length(v_reason) > 500 THEN
    RAISE EXCEPTION 'Motivo inválido: debe indicar un motivo de corrección de entre 5 y 500 caracteres.';
  END IF;

  IF v_method NOT IN ('transferencia', 'efectivo', 'cheque', 'otro') THEN
    RAISE EXCEPTION 'Medio de pago inválido: %.', v_method;
  END IF;

  SELECT invoice_id INTO v_invoice_id
  FROM public.distributor_payments
  WHERE id = p_payment_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pago % inexistente.', p_payment_id;
  END IF;

  -- Mismo orden determinista de bloqueos (1° cuota, 2° pago) para serializar edición vs anulación concurrente
  PERFORM 1 FROM public.distributor_invoices WHERE id = v_invoice_id FOR UPDATE;

  SELECT * INTO v_pay
  FROM public.distributor_payments
  WHERE id = p_payment_id
  FOR UPDATE;

  IF v_pay.status = 'voided' THEN
    RAISE EXCEPTION 'No se pueden editar datos administrativos de un pago anulado.';
  END IF;

  IF v_pay.payment_method IS NOT DISTINCT FROM v_method
     AND v_pay.receipt_number IS NOT DISTINCT FROM v_receipt
     AND v_pay.reference_code IS NOT DISTINCT FROM v_ref
     AND v_pay.notes IS NOT DISTINCT FROM v_notes THEN
    RETURN jsonb_build_object(
      'success', true,
      'code', 'NO_CHANGES',
      'payment_id', p_payment_id
    );
  END IF;

  UPDATE public.distributor_payments
  SET payment_method = v_method,
      receipt_number = v_receipt,
      reference_code = v_ref,
      notes = v_notes,
      updated_by = v_actor_id
  WHERE id = p_payment_id;

  INSERT INTO public.distributor_payment_audit_log (
    payment_id, invoice_id, action, reason, actor_user_id, actor_email, old_values, new_values
  ) VALUES (
    p_payment_id,
    v_pay.invoice_id,
    'admin_update',
    v_reason,
    v_actor_id,
    v_actor_email,
    jsonb_build_object(
      'payment_method', v_pay.payment_method,
      'receipt_number', v_pay.receipt_number,
      'reference_code', v_pay.reference_code,
      'notes', v_pay.notes
    ),
    jsonb_build_object(
      'payment_method', v_method,
      'receipt_number', v_receipt,
      'reference_code', v_ref,
      'notes', v_notes
    )
  );

  RETURN jsonb_build_object(
    'success', true,
    'code', 'UPDATED',
    'payment_id', p_payment_id
  );
END;
$function$;

-- 10. Permisos efectivos estrictos de funciones (triggers sin EXECUTE público; RPCs solo authenticated)
REVOKE ALL ON FUNCTION public.fn_block_audit_log_mutation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_block_payment_physical_delete() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_guard_payment_immutability() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_recalc_invoice_on_payment_void() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.fn_process_distributor_payment() FROM PUBLIC, anon, authenticated;

REVOKE ALL ON FUNCTION public.rpc_void_distributor_payment(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_void_distributor_payment(uuid, text) TO authenticated;

REVOKE ALL ON FUNCTION public.rpc_update_distributor_payment_metadata(uuid, text, text, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_update_distributor_payment_metadata(uuid, text, text, text, text, text) TO authenticated;

COMMIT;
