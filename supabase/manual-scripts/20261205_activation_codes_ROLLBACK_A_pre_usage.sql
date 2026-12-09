-- ==============================================================================
-- KioscoProX / Simple ProX — ROLLBACK A (PRE-USO REAL)
-- ==============================================================================
-- PROCEDIMIENTO OBLIGATORIO DE REVERSIÓN (H4 — NO DEPENDER SOLO DE ESPERA FIJA):
--   PASO 1 (Bloqueo de nuevas emisiones y recuperaciones):
--     Retirar o desactivar la Edge Function activation-codes para cortar toda
--     creación, cancelación y recuperación administrativa nueva.
--   PASO 2 (Restauración del panel administrador anterior):
--     Restaurar panel-admin/index.html desde su respaldo .bak verificado.
--   PASO 3 (Restauración de activate-device original):
--     Re-desplegar Edge Function activate-device v2 desde su respaldo verificado
--     y confirmar en `supabase functions list` que activate-device v2 está ACTIVE
--     y que activation-codes ya no figura activa.
--   PASO 4 (Drenaje y verificación activa de solicitudes en curso):
--     Confirmar mediante consulta a pg_stat_activity que no existen consultas
--     en ejecución sobre activation_codes ni sobre las 4 RPCs de activación:
--       SELECT pid, state, wait_event, query
--       FROM pg_stat_activity
--       WHERE pid <> pg_backend_pid() AND state <> 'idle'
--         AND query ~* '(activation_codes|consume_activation_code|rollback_activation_code_consumption|authorize_activation_code_recovery|verify_unauthenticated_terminal_token)';
--     Nota: este script incluye además un guarda automático sobre pg_stat_activity
--     que ABORTA la transacción si detecta actividad en curso.
--   PASO 5 (Ejecución segura del rollback SQL):
--     Ejecutar este script ÚNICAMENTE tras verificar los Pasos 1 a 4.
--
-- Usar EXCLUSIVAMENTE antes de emitir o consumir códigos reales de producción.
-- Si existen registros consumidos o recuperaciones registradas, ABORTA
-- automáticamente para proteger la auditoría y exige usar ROLLBACK B (post-uso).
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

DO $$
DECLARE
  v_active_queries bigint := 0;
  v_consumed_count bigint := 0;
  v_recovery_count bigint := 0;
BEGIN
  -- 1. Guarda activo de drenaje (H4): abortar si hay solicitudes en curso usando las RPCs o tablas
  SELECT count(*) INTO v_active_queries
  FROM pg_stat_activity
  WHERE pid <> pg_backend_pid()
    AND datname = current_database()
    AND state <> 'idle'
    AND query ~* '(activation_codes|activation_code_recoveries|consume_activation_code|rollback_activation_code_consumption|authorize_activation_code_recovery|verify_unauthenticated_terminal_token)';

  IF v_active_queries > 0 THEN
    RAISE EXCEPTION 'ROLLBACK_A_ABORTED_IN_FLIGHT: Existen % consultas activas en pg_stat_activity usando objetos de activation_codes. Confirmar retirada de Edge Functions y esperar drenaje antes de reintentar.', v_active_queries;
  END IF;

  -- 2. Guarda anti-pérdida de auditoría
  IF to_regclass('public.activation_codes') IS NOT NULL THEN
    SELECT count(*) INTO v_consumed_count
    FROM public.activation_codes
    WHERE status = 'consumed';

    IF v_consumed_count > 0 THEN
      RAISE EXCEPTION 'ROLLBACK_A_ABORTED: Existen % códigos consumidos en public.activation_codes. Utilizar ROLLBACK B (post-uso) para preservar historial y auditoría.', v_consumed_count;
    END IF;
  END IF;

  IF to_regclass('public.activation_code_recoveries') IS NOT NULL THEN
    SELECT count(*) INTO v_recovery_count
    FROM public.activation_code_recoveries;

    IF v_recovery_count > 0 THEN
      RAISE EXCEPTION 'ROLLBACK_A_ABORTED: Existen % registros de recuperación auditada en public.activation_code_recoveries. Utilizar ROLLBACK B (post-uso).', v_recovery_count;
    END IF;
  END IF;
END $$;

DROP FUNCTION IF EXISTS public.verify_unauthenticated_terminal_token(uuid, text, text);
DROP FUNCTION IF EXISTS public.reissue_unauthenticated_terminal_token(uuid, text, text);
DROP FUNCTION IF EXISTS public.authorize_activation_code_recovery(uuid, uuid, text, text, integer);
DROP FUNCTION IF EXISTS public.rollback_activation_code_consumption(uuid, text, text);
DROP FUNCTION IF EXISTS public.consume_activation_code(text, text, text, text, text, integer);
DROP TABLE IF EXISTS public.activation_code_recoveries;
DROP TABLE IF EXISTS public.activation_codes;

COMMIT;
