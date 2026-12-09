-- ==============================================================================
-- Simple ProX — Procedimiento Controlado: Desactivación y Revocación de Comercio QA
-- Archivo candidato aislado: scratch/qa_exclusion/20261209_deactivate_qa_sandbox_merchant.sql
--
-- Alcance ESTRICTO:
--   Actúa EXCLUSIVAMENTE sobre el comercio QA:
--     * id / installation_id: 795f9c2a-4b5b-4d15-bfb1-a34a6a9c4b77
--     * nombre esperado:      QA SANDBOX ACTIVACION REAL
--
-- Garantías:
--   - NO modifica "prueba final", "Mayra" ni ningún otro comercio.
--   - NO elimina filas de merchants, terminal_identities, campaign_events,
--     campaign_daily_aggregates ni activation_codes.
--   - Conserva íntegros los 3 códigos de activación QA como historial de auditoría.
--   - Aborta automáticamente si el registro objetivo no coincide exactamente.
--
-- PRERREQUISITO:
--   1. Haber tomado respaldo manual fresco de Supabase producción.
--   2. Haber aplicado previamente 20261209_merchants_test_exclusion.sql.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '15s';

DO $$
DECLARE
  v_target_id CONSTANT text := '795f9c2a-4b5b-4d15-bfb1-a34a6a9c4b77';
  v_merchant_name text;
  v_merchant_rows integer := 0;
  v_terminal_rows integer := 0;
  v_now timestamptz := now();
BEGIN
  -- 1. Verificar existencia exacta del comercio QA objetivo
  SELECT m.name INTO v_merchant_name
  FROM public.merchants m
  WHERE m.id = v_target_id
    AND m.installation_id = v_target_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'QA_TARGET_NOT_FOUND: No existe el comercio QA % en public.merchants.', v_target_id;
  END IF;

  IF v_merchant_name IS DISTINCT FROM 'QA SANDBOX ACTIVACION REAL' THEN
    RAISE EXCEPTION 'QA_TARGET_NAME_MISMATCH: Se esperaba "QA SANDBOX ACTIVACION REAL" y se encontró "%". Abortando.', v_merchant_name;
  END IF;

  -- 2. Marcar como comercio de prueba y desactivar (sin eliminar la fila)
  UPDATE public.merchants
  SET
    status = 'inactive',
    is_test = true,
    test_marked_at = COALESCE(test_marked_at, v_now),
    test_reason = 'Comercio QA Sandbox E2E activación remota v1.3.13 (desactivado tras cierre de pruebas)'
  WHERE id = v_target_id
    AND installation_id = v_target_id;

  GET DIAGNOSTICS v_merchant_rows = ROW_COUNT;
  IF v_merchant_rows <> 1 THEN
    RAISE EXCEPTION 'QA_MERCHANT_ROWCOUNT_UNEXPECTED: Se esperaba actualizar exactamente 1 fila en merchants, actualizadas: %.', v_merchant_rows;
  END IF;

  -- 3. Revocar exclusivamente la identidad B2B del comercio QA (sin eliminar la fila)
  --    Equivalente transaccional a POST /functions/v1/terminal-sync/revoke
  UPDATE public.terminal_identities
  SET
    status = 'revoked',
    revoked_at = COALESCE(revoked_at, v_now),
    revocation_reason = 'Cierre de prueba QA Sandbox E2E activación remota v1.3.13'
  WHERE installation_id = v_target_id;

  GET DIAGNOSTICS v_terminal_rows = ROW_COUNT;
  IF v_terminal_rows <> 1 THEN
    RAISE EXCEPTION 'QA_TERMINAL_ROWCOUNT_UNEXPECTED: Se esperaba revocar exactamente 1 fila en terminal_identities, actualizadas: %.', v_terminal_rows;
  END IF;

  -- 4. Expirar cualquier ticket de enrolamiento pendiente de esta instalación QA
  UPDATE public.terminal_enrollment_tickets
  SET status = 'expired'
  WHERE installation_id = v_target_id
    AND status = 'pending';
END $$;

COMMIT;
