-- ==============================================================================
-- Simple ProX — Migración: Identificación Permanente y Exclusión de Comercios QA
-- Archivo candidato aislado: scratch/qa_exclusion/20261209_merchants_test_exclusion.sql
-- Destino futuro autorizado: supabase/migrations/20261209_merchants_test_exclusion.sql
--
-- Propósito:
--   1. Incorporar columnas aditivas no destructivas en public.merchants:
--      is_test, test_marked_at y test_reason.
--   2. Excluir métricas de comercios marcados is_test = true de la vista
--      centralizada public.v_campaign_combined_metrics (fuente única de
--      panel-admin, v_campaign_totals, v_campaign_daily_quotas y
--      fn_is_campaign_deliverable_to_pos).
--   3. Preservar íntegros todos los registros históricos de campaign_events,
--      campaign_daily_aggregates, purge_ledger y activation_codes (reconciliación
--      4D al 100% y trazabilidad forense intacta).
--   4. Evitar fuga por RLS Y evitar llamadas por fila: utiliza una función
--      SECURITY DEFINER en esquema privado internal_metrics (no expuesto por
--      PostgREST) materializada una sola vez por consulta vía Hash Anti Join.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 1. COLUMNAS ADITIVAS EN public.merchants (100% retrocompatible con v1.3.13)
-- ==============================================================================
ALTER TABLE public.merchants
  ADD COLUMN IF NOT EXISTS is_test boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS test_marked_at timestamptz NULL,
  ADD COLUMN IF NOT EXISTS test_reason text NULL;

COMMENT ON COLUMN public.merchants.is_test IS
  'Marca permanente de comercio de prueba/QA. Cuando es true, sus métricas se excluyen de vistas comerciales y cupos sin eliminar historial.';
COMMENT ON COLUMN public.merchants.test_marked_at IS
  'Timestamp UTC en que el comercio fue marcado como QA/prueba por administración.';
COMMENT ON COLUMN public.merchants.test_reason IS
  'Motivo administrativo documentado de la marca de comercio QA/prueba (máx. 300 caracteres).';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_merchants_test_reason_len'
      AND conrelid = 'public.merchants'::regclass
  ) THEN
    ALTER TABLE public.merchants
      ADD CONSTRAINT chk_merchants_test_reason_len
      CHECK (test_reason IS NULL OR char_length(test_reason) <= 300);
  END IF;
END $$;

-- Índice parcial sobre la pequeña cardinalidad de comercios QA
CREATE INDEX IF NOT EXISTS idx_merchants_is_test_ids
  ON public.merchants (id, installation_id, commerce_id)
  WHERE is_test = true;

-- Garantizar privilegios mínimos en public.merchants (anon y authenticated no-admin
-- no pueden modificar is_test; RLS merchants_update_admin exige is_active_admin())
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON TABLE public.merchants FROM PUBLIC, anon;

-- ==============================================================================
-- 2. ESQUEMA PRIVADO Y FUNCIÓN SET-RETURNING SECURITY DEFINER (NO EXPUESTA EN POSTGREST)
-- ==============================================================================
-- Vive fuera de public para que PostgREST nunca la exponga como endpoint RPC.
-- Al ser SECURITY DEFINER con search_path vacío, impide que RLS sobre public.merchants
-- oculte is_test = true bajo cualquier rol. Al evaluarse una única vez por consulta
-- mediante CTE MATERIALIZED, PostgreSQL ejecuta un Hash Anti Join en lugar de
-- invocar una función por cada fila.
CREATE SCHEMA IF NOT EXISTS internal_metrics;

CREATE OR REPLACE FUNCTION internal_metrics.fn_test_merchant_ids()
RETURNS TABLE(merchant_id text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT m.id AS merchant_id
  FROM public.merchants m
  WHERE m.is_test = true
  UNION
  SELECT m.installation_id AS merchant_id
  FROM public.merchants m
  WHERE m.is_test = true AND m.installation_id IS NOT NULL
  UNION
  SELECT m.commerce_id AS merchant_id
  FROM public.merchants m
  WHERE m.is_test = true AND m.commerce_id IS NOT NULL;
$$;

COMMENT ON FUNCTION internal_metrics.fn_test_merchant_ids() IS
  'Retorna los identificadores de comercios marcados is_test = true para Hash Anti Join en v_campaign_combined_metrics. Esquema privado no expuesto por PostgREST.';

-- Privilegios explícitos (incluyendo propietario/postgres para llamadas SECURITY DEFINER
-- como fn_is_campaign_deliverable_to_pos cuando postgres no es superusuario en Supabase)
REVOKE ALL ON SCHEMA internal_metrics FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION internal_metrics.fn_test_merchant_ids() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  EXECUTE format('GRANT USAGE ON SCHEMA internal_metrics TO %I, postgres, service_role, authenticated', current_user);
  EXECUTE format('GRANT EXECUTE ON FUNCTION internal_metrics.fn_test_merchant_ids() TO %I, postgres, service_role, authenticated', current_user);
END $$;

-- ==============================================================================
-- 3. ACTUALIZACIÓN DE VISTA CENTRALIZADA public.v_campaign_combined_metrics
-- ==============================================================================
-- Conserva exactamente las mismas 5 columnas, tipos, orden, security_invoker = true
-- y permisos que la vista original de 20261106_campaign_statistics_aggregates.sql,
-- excluyendo métricas de comercios marcados is_test = true mediante Hash Anti Join.
CREATE OR REPLACE VIEW public.v_campaign_combined_metrics
WITH (security_invoker = true) AS
WITH test_merchants AS MATERIALIZED (
    SELECT t.merchant_id
    FROM internal_metrics.fn_test_merchant_ids() t
)
SELECT
    unified.campaign_id,
    unified.event_date,
    unified.event_type,
    unified.merchant_id,
    SUM(unified.event_count)::bigint AS event_count
FROM (
    -- 1. Histórico consolidado permanente (excluyendo comercios QA)
    SELECT
        cda.campaign_id,
        cda.event_date,
        cda.event_type,
        cda.merchant_id,
        cda.event_count::bigint AS event_count
    FROM public.campaign_daily_aggregates cda
    WHERE NOT EXISTS (
        SELECT 1 FROM test_merchants tm WHERE tm.merchant_id = cda.merchant_id
    )

    UNION ALL

    -- 2. Eventos crudos aún no consolidados (excluyendo comercios QA)
    SELECT
        ce.campaign_id,
        (ce.timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires')::date AS event_date,
        ce.event_type,
        ce.merchant_id,
        COUNT(*)::bigint AS event_count
    FROM public.campaign_events ce
    WHERE ce.aggregated_at IS NULL
      AND ce.campaign_id IS NOT NULL
      AND NOT EXISTS (
          SELECT 1 FROM test_merchants tm WHERE tm.merchant_id = ce.merchant_id
      )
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
  'Vista unificada de métricas comerciales 4D con security_invoker: combina histórico consolidado y eventos crudos pendientes, excluyendo comercios marcados is_test = true vía Hash Anti Join.';

REVOKE ALL ON public.v_campaign_combined_metrics FROM PUBLIC, anon;
GRANT SELECT ON public.v_campaign_combined_metrics TO authenticated, service_role;

-- ==============================================================================
-- 4. SANITY CHECK INTERNO DE INTEGRIDAD (ABORTA SI FALLA)
-- ==============================================================================
DO $$
DECLARE
  v_anon_exec boolean;
  v_anon_schema boolean;
  v_col_count integer;
BEGIN
  SELECT count(*) INTO v_col_count
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'merchants'
    AND column_name IN ('is_test', 'test_marked_at', 'test_reason');

  IF v_col_count <> 3 THEN
    RAISE EXCEPTION 'SANITY_FAIL: Faltan columnas de marca QA en public.merchants (encontradas: %).', v_col_count;
  END IF;

  SELECT has_schema_privilege('anon', 'internal_metrics', 'USAGE') INTO v_anon_schema;
  SELECT has_function_privilege('anon', 'internal_metrics.fn_test_merchant_ids()', 'EXECUTE') INTO v_anon_exec;

  IF v_anon_schema OR v_anon_exec THEN
    RAISE EXCEPTION 'SANITY_FAIL: El rol anon no debe tener acceso al esquema/función internal_metrics.';
  END IF;
END $$;

COMMIT;
