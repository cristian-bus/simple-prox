-- ==============================================================================
-- KioscoProX / Simple ProX — Rollback Seguro (Post-Uso Sin Pérdida de Datos)
-- Archivo aislado: scratch/rollback_20261202_campaign_quotas_and_delivery_rls.sql
-- Propósito:
--   Revierte las políticas RLS de entrega por cupos y restaura la vista
--   v_campaign_daily_quotas a su definición previa (7 columnas), PRESERVANDO
--   íntegramente las campañas, métricas históricas y columnas/valores de
--   total_limit e is_total_limit_enabled ya configurados.
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- 1. Restaurar políticas SELECT previas de public.campaigns
DROP POLICY IF EXISTS "campaigns_select_pos_eligible" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_select_admin" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_select_active" ON public.campaigns;
DROP POLICY IF EXISTS "campaigns_select_anon" ON public.campaigns;

CREATE POLICY "campaigns_select_admin"
  ON public.campaigns
  FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

CREATE POLICY "campaigns_select_active"
  ON public.campaigns
  FOR SELECT
  TO public
  USING (status = 'active');

CREATE POLICY "campaigns_select_anon"
  ON public.campaigns
  FOR SELECT
  TO anon
  USING (status = 'active' AND is_daily_limit_enabled = false);

-- 2. Eliminar la función auxiliar de evaluación RLS (ya no referenciada por políticas)
DROP FUNCTION IF EXISTS public.fn_is_campaign_deliverable_to_pos(uuid);

-- 3. Restaurar v_campaign_daily_quotas a su definición exacta previa (7 columnas)
DROP VIEW IF EXISTS public.v_campaign_daily_quotas;

CREATE VIEW public.v_campaign_daily_quotas
WITH (security_invoker = true) AS
WITH today_counts AS (
  SELECT
    v.campaign_id,
    SUM(v.event_count)::bigint AS impressions_today
  FROM public.v_campaign_combined_metrics v
  WHERE v.event_type = 'impression'
    AND v.event_date = (now() AT TIME ZONE 'America/Argentina/Buenos_Aires')::date
    AND v.campaign_id IS NOT NULL
  GROUP BY v.campaign_id
)
SELECT
  c.id AS campaign_id,
  c.title,
  c.status,
  c.daily_limit,
  c.is_daily_limit_enabled,
  COALESCE(tc.impressions_today, 0::bigint) AS impressions_today,
  CASE
    WHEN NOT c.is_daily_limit_enabled THEN false
    WHEN c.daily_limit IS NULL OR c.daily_limit <= 0 THEN false
    WHEN COALESCE(tc.impressions_today, 0::bigint) >= c.daily_limit THEN true
    ELSE false
  END AS is_quota_exhausted
FROM public.campaigns c
LEFT JOIN today_counts tc ON tc.campaign_id = c.id;

REVOKE ALL ON public.v_campaign_daily_quotas FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.v_campaign_daily_quotas TO service_role;

-- NOTA DE PRESERVACIÓN DE DATOS:
-- NO se ejecutan DROP COLUMN sobre total_limit ni is_total_limit_enabled para
-- preservar cualquier configuración comercial cargada por el administrador,
-- ni se borran registros de campaigns, campaign_events o campaign_daily_aggregates.

COMMIT;
