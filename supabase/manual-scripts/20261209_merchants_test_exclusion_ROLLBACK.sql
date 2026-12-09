-- ==============================================================================
-- Simple ProX — Rollback Seguro y No Destructivo (Opción B): Exclusión de Métricas QA
-- Archivo candidato aislado: scratch/qa_exclusion/20261209_merchants_test_exclusion_ROLLBACK.sql
-- Destino futuro autorizado: supabase/manual-scripts/20261209_merchants_test_exclusion_ROLLBACK.sql
--
-- GARANTÍAS DE SEGURIDAD DEL ROLLBACK (OPCIÓN B):
--   1. Restaura public.v_campaign_combined_metrics exactamente a su definición
--      previa (20261106_campaign_statistics_aggregates.sql) sin perder ningún evento.
--   2. Retira exclusivamente los objetos auxiliares de esta implementación:
--      internal_metrics.fn_test_merchant_ids(), esquema internal_metrics (sin CASCADE)
--      e índice parcial idx_merchants_is_test_ids.
--   3. CONSERVA íntegras las columnas is_test, test_marked_at y test_reason en
--      public.merchants (junto con su restricción chk_merchants_test_reason_len y
--      todos sus valores), permitiendo auditoría y reaplicación idempotente de la
--      migración sin perder la clasificación QA ni sus motivos.
--   4. NO reactiva comercios desactivados (merchants.status permanece sin cambios)
--      ni credenciales revocadas (terminal_identities.status permanece 'revoked').
--   5. NO modifica ni elimina historial de auditoría (campaign_events,
--      campaign_daily_aggregates, purge_ledger, activation_codes ni
--      activation_code_recoveries).
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Restaurar la definición original de public.v_campaign_combined_metrics
--    (libera la dependencia de la vista sobre internal_metrics.fn_test_merchant_ids)
CREATE OR REPLACE VIEW public.v_campaign_combined_metrics
WITH (security_invoker = true) AS
SELECT
    unified.campaign_id,
    unified.event_date,
    unified.event_type,
    unified.merchant_id,
    SUM(unified.event_count)::bigint AS event_count
FROM (
    -- 1. Histórico consolidado permanente
    SELECT
        cda.campaign_id,
        cda.event_date,
        cda.event_type,
        cda.merchant_id,
        cda.event_count::bigint AS event_count
    FROM public.campaign_daily_aggregates cda

    UNION ALL

    -- 2. Eventos crudos aún no consolidados (en vuelo)
    SELECT
        ce.campaign_id,
        (ce.timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AS event_date,
        ce.event_type,
        ce.merchant_id,
        COUNT(*)::bigint AS event_count
    FROM public.campaign_events ce
    WHERE ce.aggregated_at IS NULL
      AND ce.campaign_id IS NOT NULL
    GROUP BY
        ce.campaign_id,
        (ce.timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')::date,
        ce.event_type,
        ce.merchant_id
) unified
GROUP BY
    unified.campaign_id,
    unified.event_date,
    unified.event_type,
    unified.merchant_id;

COMMENT ON VIEW public.v_campaign_combined_metrics IS
  'Vista unificada de métricas 4D con security_invoker: combina el histórico consolidado con eventos crudos respetando RLS.';

REVOKE ALL ON public.v_campaign_combined_metrics FROM PUBLIC, anon;
GRANT SELECT ON public.v_campaign_combined_metrics TO authenticated, service_role;

-- 2. Retirar únicamente los objetos auxiliares exclusivos (sin CASCADE; falla si hay
--    dependencias inesperadas en lugar de eliminar objetos ajenos)
DROP FUNCTION IF EXISTS internal_metrics.fn_test_merchant_ids();
DROP SCHEMA IF EXISTS internal_metrics;
DROP INDEX IF EXISTS public.idx_merchants_is_test_ids;

-- 3. Sanity check: confirmar preservación de columnas de clasificación QA y retiro de función
DO $$
DECLARE
  v_preserved_cols integer;
  v_leftover_fn integer;
BEGIN
  SELECT count(*) INTO v_preserved_cols
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'merchants'
    AND column_name IN ('is_test', 'test_marked_at', 'test_reason');

  IF v_preserved_cols <> 3 THEN
    RAISE EXCEPTION 'ROLLBACK_SANITY_FAIL: Las columnas de clasificación QA debían preservarse (encontradas: %).', v_preserved_cols;
  END IF;

  SELECT count(*) INTO v_leftover_fn
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'internal_metrics' AND p.proname = 'fn_test_merchant_ids';

  IF v_leftover_fn <> 0 THEN
    RAISE EXCEPTION 'ROLLBACK_SANITY_FAIL: internal_metrics.fn_test_merchant_ids() aún existe.';
  END IF;
END $$;

-- NOTAS DE SEGURIDAD INTENCIONALES:
--   - NO se ejecuta DROP COLUMN sobre is_test, test_marked_at ni test_reason.
--   - NO se ejecuta UPDATE sobre public.merchants.status ni public.terminal_identities.status.
--   - NO se modifica ni elimina ningún dato histórico de métricas ni códigos de activación.

COMMIT;
