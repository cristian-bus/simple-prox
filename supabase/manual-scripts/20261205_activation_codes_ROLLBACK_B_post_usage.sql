-- ==============================================================================
-- KioscoProX / Simple ProX — ROLLBACK B (POST-USO REAL, PRESERVANDO HISTORIAL)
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
-- Propósito:
--   Desactiva el consumo, reentrega B2B y recuperación de códigos de activación
--   y cancela únicamente códigos pendientes, PRESERVANDO íntegramente:
--     * public.activation_codes (historial completo de auditoría, solo lectura)
--     * public.activation_code_recoveries (auditoría individual de recuperaciones, solo lectura)
--     * public.merchants (comercios registrados)
--     * public.terminal_identities (identidades B2B y credenciales existentes)
--     * public.campaigns, métricas, distribuidores e información financiera
--     * Todas las licencias Básicas y Pro ya emitidas
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 0. Guarda activo de drenaje (H4): abortar si existen consultas activas en curso
DO $$
DECLARE
  v_active_queries bigint := 0;
BEGIN
  SELECT count(*) INTO v_active_queries
  FROM pg_stat_activity
  WHERE pid <> pg_backend_pid()
    AND datname = current_database()
    AND state <> 'idle'
    AND query ~* '(activation_codes|activation_code_recoveries|consume_activation_code|rollback_activation_code_consumption|authorize_activation_code_recovery|verify_unauthenticated_terminal_token)';

  IF v_active_queries > 0 THEN
    RAISE EXCEPTION 'ROLLBACK_B_ABORTED_IN_FLIGHT: Existen % consultas activas en pg_stat_activity usando objetos de activation_codes. Confirmar retirada de Edge Functions y esperar drenaje antes de reintentar.', v_active_queries;
  END IF;
END $$;

-- 1. Cancelar únicamente códigos pendientes sin tocar historial consumido/vencido/cancelado
DO $$
BEGIN
  IF to_regclass('public.activation_codes') IS NOT NULL THEN
    UPDATE public.activation_codes
    SET status = 'cancelled',
        cancelled_at = now(),
        cancelled_by_email = 'system_rollback',
        cancel_reason = 'Cancelación preventiva por rollback post-uso'
    WHERE status = 'pending';
  END IF;
END $$;

-- 2. Retirar todas las RPCs operativas de consumo, verificación B2B y recuperación
DROP FUNCTION IF EXISTS public.verify_unauthenticated_terminal_token(uuid, text, text);
DROP FUNCTION IF EXISTS public.reissue_unauthenticated_terminal_token(uuid, text, text);
DROP FUNCTION IF EXISTS public.authorize_activation_code_recovery(uuid, uuid, text, text, integer);
DROP FUNCTION IF EXISTS public.rollback_activation_code_consumption(uuid, text, text);
DROP FUNCTION IF EXISTS public.consume_activation_code(text, text, text, text, text, integer);

-- 3. Mantener tablas de auditoría en modo solo lectura histórica (sin DROP TABLE)
--    y reforzar aislamiento RLS.
DO $$
BEGIN
  IF to_regclass('public.activation_codes') IS NOT NULL THEN
    ALTER TABLE public.activation_codes ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.activation_codes FROM PUBLIC, anon, authenticated;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.activation_codes FROM service_role;
    GRANT SELECT ON TABLE public.activation_codes TO service_role;
  END IF;

  IF to_regclass('public.activation_code_recoveries') IS NOT NULL THEN
    ALTER TABLE public.activation_code_recoveries ENABLE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.activation_code_recoveries FROM PUBLIC, anon, authenticated;
    REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.activation_code_recoveries FROM service_role;
    GRANT SELECT ON TABLE public.activation_code_recoveries TO service_role;
  END IF;
END $$;

COMMIT;
