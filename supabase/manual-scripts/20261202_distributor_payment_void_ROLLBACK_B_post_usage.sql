-- ==============================================================================
-- SIMPLE PROX — ESTRATEGIA DE REVERSIÓN B (POST-USO CON DATOS AUDITADOS)
-- Escenario: YA existen pagos anulados o correcciones administrativas registradas.
-- Principios:
--   1. NO elimina columnas, registros financieros ni tabla de auditoría.
--   2. Deshabilita de inmediato la ejecución de las nuevas RPCs para authenticated
--      (congelamiento seguro mientras se diagnostica cualquier incidente).
--   3. Conserva intactos los triggers de integridad (fn_process_distributor_payment,
--      fn_guard_payment_immutability, fn_block_payment_physical_delete,
--      fn_block_audit_log_mutation) y las políticas RLS de lectura para que
--      los saldos y la trazabilidad sigan siendo 100% íntegros.
--   4. IMPORTANTE EN INTERFAZ: NO revertir panel-admin/index.html a una versión
--      anterior que ignore p.status === 'voided' y contabilice pagos anulados como
--      vigentes; en su lugar, mantener la visualización filtrada de anulados y
--      ocultar únicamente los botones de "Anular pago" y "Editar datos administrativos".
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

-- Deshabilitar ejecución de ambas RPCs administrativas sin destruir esquema ni historial
REVOKE EXECUTE ON FUNCTION public.rpc_void_distributor_payment(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rpc_update_distributor_payment_metadata(uuid, text, text, text, text, text) FROM PUBLIC, anon, authenticated;

-- Preservar intactos:
--   * public.distributor_payments (incluyendo status='voided', voided_at, voided_by, void_reason)
--   * public.distributor_payment_audit_log (lectura SELECT para is_active_admin())
--   * trg_process_distributor_payment (sigue sumando SOLO status='active')
--   * trg_guard_payment_immutability, trg_block_payment_physical_delete, trg_block_audit_log_mutation

COMMIT;
