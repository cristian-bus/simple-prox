-- ==============================================================================
-- KioscoProX / Simple ProX — Fase A: Control Opcional de Cupos Diarios y Totales B2B
-- Archivo aislado: scratch/migration_20261202_campaign_quotas_and_delivery_rls.sql
-- Modelo: Soft Cap centralizado (compatible 100% con POS v1.3.13 vía RLS anon + terminal-sync)
-- Zona horaria oficial diaria: America/Argentina/Buenos_Aires (UTC-3)
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 1. COLUMNAS ADITIVAS Y VALIDACIONES DE LÍMITES EN public.campaigns
-- ==============================================================================
-- Todas las campañas existentes conservan is_daily_limit_enabled = false e
-- is_total_limit_enabled = false (continúan ilimitadas salvo configuración expresa).

ALTER TABLE public.campaigns
  ADD COLUMN IF NOT EXISTS total_limit integer NULL,
  ADD COLUMN IF NOT EXISTS is_total_limit_enabled boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN public.campaigns.daily_limit IS
  'Cupo diario global opcional de impresiones (día calendario Argentina). Solo aplica si is_daily_limit_enabled = true.';
COMMENT ON COLUMN public.campaigns.total_limit IS
  'Cupo total global acumulado opcional de impresiones. Solo aplica si is_total_limit_enabled = true.';
COMMENT ON COLUMN public.campaigns.is_total_limit_enabled IS
  'Indica si la campaña debe respetar el cupo total global acumulado de impresiones (total_limit). Si es false, no tiene tope total.';

-- Normalizar de forma segura solo si existiera algún valor <= 0 inactivo previo
-- (en auditoría previa: 22/22 campañas existentes tienen daily_limit = 20 y total_limit = NULL)
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_campaigns_daily_limit_positive'
      AND conrelid = 'public.campaigns'::regclass
  ) THEN
    ALTER TABLE public.campaigns
      ADD CONSTRAINT chk_campaigns_daily_limit_positive
      CHECK (daily_limit IS NULL OR daily_limit > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_campaigns_total_limit_positive'
      AND conrelid = 'public.campaigns'::regclass
  ) THEN
    ALTER TABLE public.campaigns
      ADD CONSTRAINT chk_campaigns_total_limit_positive
      CHECK (total_limit IS NULL OR total_limit > 0);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_campaigns_daily_limit_required_when_enabled'
      AND conrelid = 'public.campaigns'::regclass
  ) THEN
    ALTER TABLE public.campaigns
      ADD CONSTRAINT chk_campaigns_daily_limit_required_when_enabled
      CHECK (NOT is_daily_limit_enabled OR (daily_limit IS NOT NULL AND daily_limit > 0));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_campaigns_total_limit_required_when_enabled'
      AND conrelid = 'public.campaigns'::regclass
  ) THEN
    ALTER TABLE public.campaigns
      ADD CONSTRAINT chk_campaigns_total_limit_required_when_enabled
      CHECK (NOT is_total_limit_enabled OR (total_limit IS NOT NULL AND total_limit > 0));
  END IF;
END $$;

-- ==============================================================================
-- 2. VISTA UNIFICADA DE CUPOS (RETROCOMPATIBLE CON v_campaign_daily_quotas)
-- ==============================================================================
-- Mantiene exactamente las 7 columnas originales en el mismo orden y tipos,
-- incorporando al final las columnas de cupo total y desglose de agotamiento.
-- Lee exclusivamente de v_campaign_combined_metrics (permanente tras consolidación y purga).

CREATE OR REPLACE VIEW public.v_campaign_daily_quotas
WITH (security_invoker = true) AS
WITH impression_metrics AS (
  SELECT
    v.campaign_id,
    COALESCE(SUM(v.event_count) FILTER (
      WHERE v.event_date = (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
    ), 0)::bigint AS impressions_today,
    COALESCE(SUM(v.event_count), 0)::bigint AS impressions_total
  FROM public.v_campaign_combined_metrics v
  WHERE v.event_type = 'impression'
    AND v.campaign_id IS NOT NULL
  GROUP BY v.campaign_id
),
evaluated AS (
  SELECT
    c.id AS campaign_id,
    c.title,
    c.status,
    c.daily_limit,
    c.is_daily_limit_enabled,
    COALESCE(im.impressions_today, 0::bigint) AS impressions_today,
    c.total_limit,
    c.is_total_limit_enabled,
    COALESCE(im.impressions_total, 0::bigint) AS impressions_total,
    CASE
      WHEN NOT c.is_daily_limit_enabled THEN false
      WHEN c.daily_limit IS NULL OR c.daily_limit <= 0 THEN true
      WHEN COALESCE(im.impressions_today, 0::bigint) >= c.daily_limit THEN true
      ELSE false
    END AS is_daily_quota_exhausted,
    CASE
      WHEN NOT c.is_total_limit_enabled THEN false
      WHEN c.total_limit IS NULL OR c.total_limit <= 0 THEN true
      WHEN COALESCE(im.impressions_total, 0::bigint) >= c.total_limit THEN true
      ELSE false
    END AS is_total_quota_exhausted
  FROM public.campaigns c
  LEFT JOIN impression_metrics im ON im.campaign_id = c.id
)
SELECT
  campaign_id,
  title,
  status,
  daily_limit,
  is_daily_limit_enabled,
  impressions_today,
  (is_daily_quota_exhausted OR is_total_quota_exhausted) AS is_quota_exhausted,
  total_limit,
  is_total_limit_enabled,
  impressions_total,
  is_daily_quota_exhausted,
  is_total_quota_exhausted
FROM evaluated;

COMMENT ON VIEW public.v_campaign_daily_quotas IS
  'Vista centralizada de cupos publicitarios diarios (hora AR) y totales acumulados sobre v_campaign_combined_metrics. Acceso exclusivo a service_role.';

REVOKE ALL ON public.v_campaign_daily_quotas FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.v_campaign_daily_quotas TO service_role;

-- ==============================================================================
-- 3. FUNCIÓN SECURITY DEFINER PARA EVALUACIÓN SEGURA EN RLS DE POS (anon)
-- ==============================================================================
-- Recibe ÚNICAMENTE p_campaign_id (sin parámetros de límite externos para impedir
-- oráculos de conteo sobre métricas privadas). Retorna solo un booleano.
-- Comparte exactamente el mismo criterio que v_campaign_daily_quotas y terminal-sync.

CREATE OR REPLACE FUNCTION public.fn_is_campaign_deliverable_to_pos(
  p_campaign_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_camp RECORD;
  v_today_ar date;
  v_impressions_today bigint := 0;
  v_impressions_total bigint := 0;
BEGIN
  IF p_campaign_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT
    c.status,
    c.is_daily_limit_enabled,
    c.daily_limit,
    c.is_total_limit_enabled,
    c.total_limit
  INTO v_camp
  FROM public.campaigns c
  WHERE c.id = p_campaign_id;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  -- Solo campañas explícitamente activas son elegibles para entrega al POS
  IF v_camp.status IS DISTINCT FROM 'active' THEN
    RETURN false;
  END IF;

  -- Fast-path: campañas sin ningún límite habilitado no consultan métricas
  IF NOT COALESCE(v_camp.is_daily_limit_enabled, false)
     AND NOT COALESCE(v_camp.is_total_limit_enabled, false) THEN
    RETURN true;
  END IF;

  -- Límite diario global (día calendario Argentina, reinicio 00:00 AR)
  IF COALESCE(v_camp.is_daily_limit_enabled, false) THEN
    IF v_camp.daily_limit IS NULL OR v_camp.daily_limit <= 0 THEN
      RETURN false; -- Fail-safe
    END IF;

    v_today_ar := (pg_catalog.now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date;

    SELECT COALESCE(pg_catalog.sum(v.event_count), 0)::bigint
    INTO v_impressions_today
    FROM public.v_campaign_combined_metrics v
    WHERE v.campaign_id = p_campaign_id
      AND v.event_type = 'impression'
      AND v.event_date = v_today_ar;

    IF v_impressions_today >= v_camp.daily_limit THEN
      RETURN false;
    END IF;
  END IF;

  -- Límite total global acumulado (inmune a consolidación y purga de 30 días)
  IF COALESCE(v_camp.is_total_limit_enabled, false) THEN
    IF v_camp.total_limit IS NULL OR v_camp.total_limit <= 0 THEN
      RETURN false; -- Fail-safe
    END IF;

    SELECT COALESCE(pg_catalog.sum(v.event_count), 0)::bigint
    INTO v_impressions_total
    FROM public.v_campaign_combined_metrics v
    WHERE v.campaign_id = p_campaign_id
      AND v.event_type = 'impression';

    IF v_impressions_total >= v_camp.total_limit THEN
      RETURN false;
    END IF;
  END IF;

  RETURN true;
END;
$$;

COMMENT ON FUNCTION public.fn_is_campaign_deliverable_to_pos(uuid) IS
  'Evalúa de forma segura (sin exponer conteos privados) si una campaña activa cumple sus cupos diarios (hora AR) y totales para entregarse al POS.';

REVOKE ALL ON FUNCTION public.fn_is_campaign_deliverable_to_pos(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.fn_is_campaign_deliverable_to_pos(uuid) TO anon, service_role;

-- ==============================================================================
-- 4. POLÍTICAS RLS DIFERENCIADAS EN public.campaigns (CIERRE DE BYPASS PERMISIVO)
-- ==============================================================================
-- Auditoría previa detectó campaigns_select_active (TO public, status='active')
-- que anulaba por OR a campaigns_select_anon. Se eliminan ambas y se dejan
-- políticas estrictamente separadas por rol:
--   * authenticated -> campaigns_select_admin (solo is_active_admin(), ve todas las campañas)
--   * anon          -> campaigns_select_pos_eligible (solo activas dentro de cupo)

ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "campaigns_select_public" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_select_active" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_select_anon" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_select_pos_eligible" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_select_admin" ON public.campaigns;

-- Lectura administrativa: solo administradores activos (ven todos los estados y cupos)
CREATE POLICY "campaigns_select_admin"
  ON public.campaigns
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

-- Lectura POS (v1.3.13 y anteriores vía REST anon): solo campañas activas y dentro de sus cupos
-- Short-circuit en SQL: las campañas ilimitadas ni siquiera invocan la función de métricas
CREATE POLICY "campaigns_select_pos_eligible"
  ON public.campaigns
  FOR SELECT
  TO anon
  USING (
    status = 'active'
    AND (
      (NOT is_daily_limit_enabled AND NOT is_total_limit_enabled)
      OR public.fn_is_campaign_deliverable_to_pos(id)
    )
  );

-- Principio de mínimo privilegio sobre public.campaigns para anon (solo SELECT)
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON TABLE public.campaigns FROM anon;
GRANT SELECT ON TABLE public.campaigns TO anon;

-- ==============================================================================
-- 5. SANITY CHECK INTERNO DE INTEGRIDAD (ABORTA TRANSACCIÓN SI FALLA)
-- ==============================================================================
DO $$
DECLARE
  v_extra_public_policies integer;
BEGIN
  SELECT count(*)
  INTO v_extra_public_policies
  FROM pg_policies
  WHERE schemaname = 'public'
    AND tablename = 'campaigns'
    AND cmd IN ('SELECT', 'ALL')
    AND (roles @> ARRAY['public']::name[] OR (roles @> ARRAY['anon']::name[] AND policyname <> 'campaigns_select_pos_eligible'));

  IF v_extra_public_policies > 0 THEN
    RAISE EXCEPTION 'SANITY_FAIL: Existen % políticas SELECT/ALL permisivas adicionales sobre public.campaigns que podrían eludir los cupos.', v_extra_public_policies;
  END IF;
END $$;

COMMIT;
