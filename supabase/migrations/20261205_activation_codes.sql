-- ==============================================================================
-- KioscoProX / Simple ProX — Fase 1: Activación Remota Segura por Códigos Individuales
-- Migración aislada candidata: 20261205_activation_codes.sql
-- Compatibilidad: 100% compatible con cliente POS comercial v1.3.13 sin cambios al POS
-- Zona horaria de visualización: America/Argentina/Buenos_Aires (UTC-3)
-- Almacenamiento en BD: TIMESTAMPTZ (UTC estándar PostgreSQL)
-- ==============================================================================

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

-- ==============================================================================
-- 1. TABLA PRIVADA: public.activation_codes
-- ==============================================================================
-- Reglas estrictas de diseño:
-- * Almacena EXCLUSIVAMENTE el hash SHA-256 (code_hash) del código, nunca el código completo.
-- * Plan estrictamente restringido a 'Básico' mediante CHECK constraint.
-- * El vencimiento (expires_at) aplica únicamente al código de canje, NO a la licencia Básica emitida.
-- * Soporta vinculación previa opcional (bound_installation_id) y vinculación obligatoria
--   al primer installationId al momento del consumo (consumed_installation_id).
-- * Nunca almacena terminalToken en texto plano.

CREATE TABLE IF NOT EXISTS public.activation_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[0-9a-f]{64}$'),
  code_prefix text NOT NULL CHECK (length(trim(code_prefix)) BETWEEN 4 AND 16),
  plan text NOT NULL DEFAULT 'Básico' CHECK (plan = 'Básico'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'consumed', 'cancelled', 'expired')),

  -- Metadatos administrativos (informativos; no fuerzan ubicación en Onboarding v1.3.13)
  expected_store_name text NOT NULL CHECK (length(trim(expected_store_name)) BETWEEN 2 AND 120),
  expected_province_code text NULL CHECK (expected_province_code IS NULL OR length(trim(expected_province_code)) <= 16),
  expected_province_name text NULL CHECK (expected_province_name IS NULL OR length(trim(expected_province_name)) <= 80),
  expected_city_code text NULL CHECK (expected_city_code IS NULL OR length(trim(expected_city_code)) <= 64),
  expected_city_name text NULL CHECK (expected_city_name IS NULL OR length(trim(expected_city_name)) <= 100),
  expected_whatsapp text NULL CHECK (expected_whatsapp IS NULL OR length(trim(expected_whatsapp)) <= 32),
  admin_notes text NULL CHECK (admin_notes IS NULL OR length(admin_notes) <= 500),

  -- Vinculación previa opcional y vinculación efectiva al consumo
  bound_installation_id text NULL CHECK (bound_installation_id IS NULL OR length(trim(bound_installation_id)) BETWEEN 3 AND 128),
  consumed_installation_id text NULL CHECK (consumed_installation_id IS NULL OR length(trim(consumed_installation_id)) BETWEEN 3 AND 128),
  consumed_store_name text NULL CHECK (consumed_store_name IS NULL OR length(consumed_store_name) <= 160),
  consumed_ip_hash text NULL CHECK (consumed_ip_hash IS NULL OR consumed_ip_hash ~ '^[0-9a-f]{64}$'),
  consumed_app_version text NULL CHECK (consumed_app_version IS NULL OR length(consumed_app_version) <= 32),

  -- Control de vigencia de código e idempotencia segura de reintentos
  ttl_minutes integer NOT NULL DEFAULT 120 CHECK (ttl_minutes IN (30, 120, 1440, 4320)),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz NULL,
  retry_window_until timestamptz NULL,
  retry_count integer NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  last_retry_at timestamptz NULL,

  -- Auditoría administrativa
  created_by_user_id uuid NOT NULL,
  created_by_email text NOT NULL CHECK (length(trim(created_by_email)) BETWEEN 3 AND 255),
  created_at timestamptz NOT NULL DEFAULT now(),

  cancelled_by_user_id uuid NULL,
  cancelled_by_email text NULL,
  cancelled_at timestamptz NULL,
  cancel_reason text NULL CHECK (cancel_reason IS NULL OR length(cancel_reason) <= 300),

  -- Recuperación administrativa auditada (más allá de la ventana inicial de reintento, máx. 3)
  recovery_count integer NOT NULL DEFAULT 0 CHECK (recovery_count BETWEEN 0 AND 3),
  b2b_token_reissue_count integer NOT NULL DEFAULT 0 CHECK (b2b_token_reissue_count BETWEEN 0 AND 3),
  recovery_reissued_by_user_id uuid NULL,
  recovery_reissued_by_email text NULL,
  recovery_reissued_at timestamptz NULL,
  recovery_reason text NULL CHECK (recovery_reason IS NULL OR length(recovery_reason) <= 300),

  CONSTRAINT chk_activation_codes_consumed_consistency CHECK (
    (status <> 'consumed') OR (consumed_at IS NOT NULL AND consumed_installation_id IS NOT NULL)
  ),
  CONSTRAINT chk_activation_codes_cancelled_consistency CHECK (
    (status <> 'cancelled') OR (cancelled_at IS NOT NULL)
  )
);

COMMENT ON TABLE public.activation_codes IS
  'Códigos individuales de activación de un solo uso para Plan Básico (almacena exclusivamente SHA-256). Acceso directo bloqueado a anon y authenticated.';

-- Índices para consultas administrativas, auditoría y consumo rápido
CREATE INDEX IF NOT EXISTS idx_activation_codes_created_at
  ON public.activation_codes (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activation_codes_status_expires
  ON public.activation_codes (status, expires_at);

CREATE INDEX IF NOT EXISTS idx_activation_codes_bound_inst
  ON public.activation_codes (bound_installation_id)
  WHERE bound_installation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_activation_codes_consumed_inst
  ON public.activation_codes (consumed_installation_id)
  WHERE consumed_installation_id IS NOT NULL;

-- ==============================================================================
-- 2. RLS ESTRICTA Y PRIVILEGIOS MÍNIMOS
-- ==============================================================================
-- Ni anon ni authenticated tienen acceso directo a public.activation_codes
-- (evita exponer code_hash y consumed_ip_hash vía PostgREST).
-- Toda lectura/gestión administrativa pasa por la Edge Function activation-codes
-- verificando JWT + public.admin_users(is_active = true).

ALTER TABLE public.activation_codes ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.activation_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.activation_codes TO service_role;

-- ==============================================================================
-- 2B. TABLA APPEND-ONLY DE AUDITORÍA INDIVIDUAL DE RECUPERACIONES (H5)
-- ==============================================================================
-- Registra cada recuperación administrativa autorizada de forma inmutable (máx. 3 por código).

CREATE TABLE IF NOT EXISTS public.activation_code_recoveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  activation_code_id uuid NOT NULL REFERENCES public.activation_codes(id) ON DELETE RESTRICT,
  consumed_installation_id text NOT NULL CHECK (length(trim(consumed_installation_id)) BETWEEN 3 AND 128),
  recovery_number integer NOT NULL CHECK (recovery_number BETWEEN 1 AND 3),
  authorized_by_user_id uuid NOT NULL,
  authorized_by_email text NOT NULL CHECK (length(trim(authorized_by_email)) BETWEEN 3 AND 255),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 3 AND 300),
  window_minutes integer NOT NULL CHECK (window_minutes BETWEEN 5 AND 60),
  retry_window_until timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_activation_code_recovery_number UNIQUE (activation_code_id, recovery_number)
);

CREATE INDEX IF NOT EXISTS idx_activation_code_recoveries_code_id
  ON public.activation_code_recoveries (activation_code_id, created_at DESC);

ALTER TABLE public.activation_code_recoveries ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.activation_code_recoveries FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON TABLE public.activation_code_recoveries TO service_role;

COMMENT ON TABLE public.activation_code_recoveries IS
  'Registro individual inmutable (append-only) de cada recuperación administrativa autorizada sobre un código consumido (máximo 3 por código).';

-- ==============================================================================
-- 3. RPC ATÓMICA: public.consume_activation_code
-- ==============================================================================
-- Garantiza:
-- 1. Bloqueo exclusivo de fila (FOR UPDATE) para impedir consumo simultáneo por dos instalaciones.
-- 2. Transición atómica pending -> consumed vinculando consumed_installation_id.
-- 3. Validación estricta de bound_installation_id si fue configurado previamente.
-- 4. Reintento idempotente seguro para el MISMO installationId dentro de retry_window_until
--    (protege ante cortes de red sin almacenar terminalToken en claro).
-- 5. Bloqueo absoluto de reutilización desde cualquier otro installationId.

CREATE OR REPLACE FUNCTION public.consume_activation_code(
  p_code_hash text,
  p_installation_id text,
  p_store_name text DEFAULT NULL,
  p_ip_hash text DEFAULT NULL,
  p_app_version text DEFAULT NULL,
  p_retry_window_seconds integer DEFAULT 900
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_code RECORD;
  v_inst_id text;
  v_store text;
  v_app_ver text;
  v_ip_hash text;
  v_retry_secs integer;
  v_retry_until timestamptz;
BEGIN
  -- 1. Validación estricta de parámetros de entrada
  IF p_code_hash IS NULL OR p_code_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_CODE_HASH',
      'error', 'Hash de código inválido.'
    );
  END IF;

  v_inst_id := NULLIF(pg_catalog.btrim(COALESCE(p_installation_id, '')), '');
  IF v_inst_id IS NULL OR pg_catalog.length(v_inst_id) < 3 OR pg_catalog.length(v_inst_id) > 128 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_INSTALLATION_ID',
      'error', 'Identificador de instalación inválido.'
    );
  END IF;

  v_store := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_store_name, '')), 160), '');
  v_app_ver := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_app_version, '')), 32), '');
  v_ip_hash := CASE WHEN p_ip_hash IS NOT NULL AND p_ip_hash ~ '^[0-9a-f]{64}$' THEN p_ip_hash ELSE NULL END;
  v_retry_secs := GREATEST(60, LEAST(COALESCE(p_retry_window_seconds, 900), 1800));

  -- 2. Bloqueo exclusivo de fila (anti-carrera)
  SELECT *
  INTO v_code
  FROM public.activation_codes
  WHERE code_hash = p_code_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'CODE_NOT_FOUND',
      'error', 'Código de activación no encontrado.'
    );
  END IF;

  -- Defensa adicional: nunca emitir otro plan que no sea Básico
  IF v_code.plan IS DISTINCT FROM 'Básico' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'INVALID_PLAN',
      'error', 'Plan no autorizado para activación por código.'
    );
  END IF;

  -- 3. Código cancelado
  IF v_code.status = 'cancelled' THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'CODE_CANCELLED',
      'error', 'El código de activación fue cancelado por el administrador.'
    );
  END IF;

  -- 4. Código vencido (o pendiente que ya superó expires_at)
  IF v_code.status = 'expired' OR (v_code.status = 'pending' AND v_code.expires_at <= v_now) THEN
    IF v_code.status = 'pending' THEN
      UPDATE public.activation_codes
      SET status = 'expired'
      WHERE id = v_code.id;
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'CODE_EXPIRED',
      'error', 'El código de activación ha vencido. Solicitá uno nuevo al administrador.'
    );
  END IF;

  -- 5. Consumo inicial atómico (pending -> consumed)
  IF v_code.status = 'pending' THEN
    -- Si el código tiene vinculación previa a un installationId, exigir coincidencia exacta
    IF v_code.bound_installation_id IS NOT NULL AND v_code.bound_installation_id <> v_inst_id THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'INSTALLATION_MISMATCH',
        'error', 'Este código de activación está vinculado a otra instalación de Simple ProX.'
      );
    END IF;

    v_retry_until := v_now + pg_catalog.make_interval(secs => v_retry_secs);

    UPDATE public.activation_codes
    SET status = 'consumed',
        consumed_at = v_now,
        consumed_installation_id = v_inst_id,
        consumed_store_name = COALESCE(v_store, expected_store_name),
        consumed_ip_hash = v_ip_hash,
        consumed_app_version = v_app_ver,
        retry_window_until = v_retry_until
    WHERE id = v_code.id;

    RETURN jsonb_build_object(
      'success', true,
      'mode', 'consumed',
      'code_id', v_code.id,
      'code_prefix', v_code.code_prefix,
      'plan', 'Básico',
      'expected_store_name', v_code.expected_store_name,
      'consumed_at', v_now,
      'retry_window_until', v_retry_until
    );
  END IF;

  -- 6. Código ya consumido: bloquear otras instalaciones, permitir reintento idempotente solo al mismo installationId dentro de ventana
  IF v_code.status = 'consumed' THEN
    IF v_code.consumed_installation_id IS DISTINCT FROM v_inst_id THEN
      RETURN jsonb_build_object(
        'success', false,
        'code', 'CODE_ALREADY_USED',
        'error', 'Este código de activación ya fue utilizado en otro equipo.'
      );
    END IF;

    IF v_code.retry_window_until IS NOT NULL AND v_code.retry_window_until >= v_now THEN
      UPDATE public.activation_codes
      SET retry_count = retry_count + 1,
          last_retry_at = v_now,
          consumed_app_version = COALESCE(v_app_ver, consumed_app_version)
      WHERE id = v_code.id;

      RETURN jsonb_build_object(
        'success', true,
        'mode', 'idempotent_retry',
        'code_id', v_code.id,
        'code_prefix', v_code.code_prefix,
        'plan', 'Básico',
        'expected_store_name', v_code.expected_store_name,
        'retry_count', v_code.retry_count + 1,
        'retry_window_until', v_code.retry_window_until
      );
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'code', 'RETRY_WINDOW_EXPIRED',
      'error', 'Este código ya fue utilizado y expiró el plazo de reintento. Contactá al administrador para habilitar una recuperación o emitir un nuevo código.'
    );
  END IF;

  RETURN jsonb_build_object(
    'success', false,
    'code', 'INVALID_STATE',
    'error', 'Estado de código no válido.'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_activation_code(text, text, text, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_activation_code(text, text, text, text, text, integer) TO service_role;

COMMENT ON FUNCTION public.consume_activation_code(text, text, text, text, text, integer) IS
  'Consumo atómico con FOR UPDATE e idempotencia segura de reintento para códigos individuales de activación Básica. Solo ejecutable por service_role.';

-- ==============================================================================
-- 4. RPC COMPENSATORIA ANTE FALLO INTERNO DE FIRMA: rollback_activation_code_consumption
-- ==============================================================================
-- Si el servidor consume el código en primer intento pero falla la firma Ed25519
-- (error interno 500 antes de emitir el certificado), revierte atómicamente a 'pending'
-- para no quemar injustamente el código del comerciante.

CREATE OR REPLACE FUNCTION public.rollback_activation_code_consumption(
  p_code_id uuid,
  p_installation_id text,
  p_reason text DEFAULT 'signing_error'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_code RECORD;
  v_inst_id text;
BEGIN
  v_inst_id := NULLIF(pg_catalog.btrim(COALESCE(p_installation_id, '')), '');
  IF p_code_id IS NULL OR v_inst_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_PARAMS');
  END IF;

  SELECT *
  INTO v_code
  FROM public.activation_codes
  WHERE id = p_code_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'CODE_NOT_FOUND');
  END IF;

  -- Solo revertir si fue consumido por este mismo installationId, sin reintentos previos y aún no venció
  IF v_code.status <> 'consumed'
     OR v_code.consumed_installation_id IS DISTINCT FROM v_inst_id
     OR v_code.retry_count > 0 THEN
    RETURN jsonb_build_object('success', false, 'code', 'ROLLBACK_NOT_ELIGIBLE');
  END IF;

  UPDATE public.activation_codes
  SET status = CASE WHEN v_code.expires_at > v_now THEN 'pending' ELSE 'expired' END,
      consumed_at = NULL,
      consumed_installation_id = NULL,
      consumed_store_name = NULL,
      consumed_ip_hash = NULL,
      consumed_app_version = NULL,
      retry_window_until = NULL
  WHERE id = v_code.id;

  RETURN jsonb_build_object(
    'success', true,
    'reverted_to', CASE WHEN v_code.expires_at > v_now THEN 'pending' ELSE 'expired' END,
    'reason', pg_catalog.left(COALESCE(p_reason, 'signing_error'), 120)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rollback_activation_code_consumption(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.rollback_activation_code_consumption(uuid, text, text) TO service_role;

-- ==============================================================================
-- 5. RPC DE RECUPERACIÓN ADMINISTRATIVA AUDITADA (H5): authorize_activation_code_recovery
-- ==============================================================================
-- Reglas estrictas:
-- * Máximo 3 recuperaciones administrativas por código (CHECK + validación explícita).
-- * Valida que la terminal asociada en public.terminal_identities NO esté 'revoked' ni 'suspended'.
-- * Inserta un registro individual inmutable en public.activation_code_recoveries.

CREATE OR REPLACE FUNCTION public.authorize_activation_code_recovery(
  p_code_id uuid,
  p_admin_user_id uuid,
  p_admin_email text,
  p_reason text DEFAULT 'Recuperación administrativa tras fallo de red',
  p_window_minutes integer DEFAULT 15
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_code RECORD;
  v_term_status text;
  v_win_mins integer;
  v_new_until timestamptz;
  v_next_num integer;
  v_clean_email text;
  v_clean_reason text;
BEGIN
  v_clean_email := NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_admin_email, '')), 255), '');
  IF p_code_id IS NULL OR p_admin_user_id IS NULL OR v_clean_email IS NULL THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_PARAMS', 'error', 'Parámetros de auditoría incompletos.');
  END IF;

  v_clean_reason := COALESCE(NULLIF(pg_catalog.left(pg_catalog.btrim(COALESCE(p_reason, '')), 300), ''), 'Recuperación administrativa tras fallo de red');
  v_win_mins := GREATEST(5, LEAST(COALESCE(p_window_minutes, 15), 60));

  SELECT *
  INTO v_code
  FROM public.activation_codes
  WHERE id = p_code_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'CODE_NOT_FOUND', 'error', 'Código no encontrado.');
  END IF;

  IF v_code.status <> 'consumed' OR v_code.consumed_installation_id IS NULL THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'NOT_CONSUMED',
      'error', 'Solo se puede autorizar recuperación sobre un código ya consumido por una instalación.'
    );
  END IF;

  -- Límite estricto de 3 recuperaciones administrativas por código
  IF COALESCE(v_code.recovery_count, 0) >= 3 THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'RECOVERY_LIMIT_REACHED',
      'error', 'Se alcanzó el máximo permitido de 3 recuperaciones administrativas para este código. Emití un código nuevo si corresponde.'
    );
  END IF;

  -- Validar estado actual de la terminal en public.terminal_identities (Fail-Closed si está revocada o suspendida)
  SELECT status
  INTO v_term_status
  FROM public.terminal_identities
  WHERE installation_id = v_code.consumed_installation_id
  FOR UPDATE;

  IF FOUND AND v_term_status IN ('revoked', 'suspended') THEN
    RETURN jsonb_build_object(
      'success', false,
      'code', 'TERMINAL_REVOKED_OR_SUSPENDED',
      'error', 'No se puede autorizar recuperación: la terminal se encuentra en estado ''' || v_term_status || '''.'
    );
  END IF;

  v_next_num := COALESCE(v_code.recovery_count, 0) + 1;
  v_new_until := v_now + pg_catalog.make_interval(mins => v_win_mins);

  INSERT INTO public.activation_code_recoveries (
    activation_code_id,
    consumed_installation_id,
    recovery_number,
    authorized_by_user_id,
    authorized_by_email,
    reason,
    window_minutes,
    retry_window_until,
    created_at
  ) VALUES (
    v_code.id,
    v_code.consumed_installation_id,
    v_next_num,
    p_admin_user_id,
    v_clean_email,
    v_clean_reason,
    v_win_mins,
    v_new_until,
    v_now
  );

  UPDATE public.activation_codes
  SET retry_window_until = v_new_until,
      recovery_count = v_next_num,
      recovery_reissued_by_user_id = p_admin_user_id,
      recovery_reissued_by_email = v_clean_email,
      recovery_reissued_at = v_now,
      recovery_reason = v_clean_reason
  WHERE id = v_code.id;

  RETURN jsonb_build_object(
    'success', true,
    'code_id', v_code.id,
    'consumed_installation_id', v_code.consumed_installation_id,
    'recovery_number', v_next_num,
    'remaining_recoveries', 3 - v_next_num,
    'retry_window_until', v_new_until
  );
END;
$$;

REVOKE ALL ON FUNCTION public.authorize_activation_code_recovery(uuid, uuid, text, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_activation_code_recovery(uuid, uuid, text, text, integer) TO service_role;

-- ==============================================================================
-- 5B. RPC ATÓMICA DE VERIFICACIÓN SEGURA PARA REENTREGA DE TERMINALTOKEN (H1)
-- ==============================================================================
-- Resuelve de forma definitiva la pérdida de conexión Y las carreras concurrentes:
-- * activate-device deriva el terminalToken inicial determinísticamente vía HMAC-SHA256
--   usando un secreto exclusivo del servidor + (code_id, installation_id).
-- * Por lo tanto, todos los reintentos de ese mismo (code_id, installation_id) derivan
--   EXACTAMENTE el mismo terminalToken: JAMÁS se entregan dos tokens distintos ni se
--   sobrescribe terminal_identities.token_hash (eliminando tanto la carrera entre dos
--   reintentos concurrentes como la carrera contra UPDATE last_used_at en terminal-sync).
-- * NUNCA se almacena terminalToken en texto plano en la base de datos.
-- * Condiciones obligatorias verificadas atómicamente bajo FOR UPDATE:
--   1. Código 'consumed' por p_installation_id, retry_count >= 1, retry_window_until vigente,
--      y b2b_token_reissue_count < 3.
--   2. Terminal en public.terminal_identities con status = 'active' (rechaza revoked/suspended).
--   3. token_hash = p_expected_token_hash (si la terminal fue rotada manualmente por ticket,
--      rechaza con TOKEN_ALREADY_ROTATED y nunca reentrega la credencial anterior).
--   4. last_used_at IS NOT DISTINCT FROM created_at y merchants.last_seen_at <= created_at + 1s
--      (solo permite reentrega mientras la terminal nunca haya autenticado en terminal-sync).

CREATE OR REPLACE FUNCTION public.verify_unauthenticated_terminal_token(
  p_code_id uuid,
  p_installation_id text,
  p_expected_token_hash text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_inst_id text;
  v_code RECORD;
  v_term RECORD;
  v_merchant_last_seen timestamptz;
  v_next_reissue integer;
BEGIN
  v_inst_id := NULLIF(pg_catalog.btrim(COALESCE(p_installation_id, '')), '');
  IF p_code_id IS NULL OR v_inst_id IS NULL OR p_expected_token_hash IS NULL OR p_expected_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_PARAMS', 'error', 'Parámetros inválidos.');
  END IF;

  -- 1. Bloqueo exclusivo de fila en activation_codes
  SELECT *
  INTO v_code
  FROM public.activation_codes
  WHERE id = p_code_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'CODE_NOT_FOUND', 'error', 'Código no encontrado.');
  END IF;

  IF v_code.status <> 'consumed'
     OR v_code.consumed_installation_id IS DISTINCT FROM v_inst_id
     OR COALESCE(v_code.retry_count, 0) < 1
     OR v_code.retry_window_until IS NULL
     OR v_code.retry_window_until < v_now THEN
    RETURN jsonb_build_object('success', false, 'code', 'RETRY_NOT_AUTHORIZED', 'error', 'Reentrega B2B no autorizada fuera de un reintento vigente del mismo código.');
  END IF;

  IF COALESCE(v_code.b2b_token_reissue_count, 0) >= 3 THEN
    RETURN jsonb_build_object('success', false, 'code', 'REISSUE_LIMIT_REACHED', 'error', 'Se alcanzó el límite de reentregas de credencial B2B para este código.');
  END IF;

  -- 2. Bloqueo exclusivo de fila en terminal_identities (solo lectura verificada, SIN sobrescribir token_hash)
  SELECT installation_id, status, token_hash, created_at, last_used_at
  INTO v_term
  FROM public.terminal_identities
  WHERE installation_id = v_inst_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'code', 'TERMINAL_NOT_FOUND', 'error', 'Identidad de terminal no encontrada.');
  END IF;

  IF v_term.status IN ('revoked', 'suspended') THEN
    RETURN jsonb_build_object('success', false, 'code', 'TERMINAL_REVOKED', 'error', 'Terminal revocada o suspendida: reentrega bloqueada.');
  END IF;

  IF v_term.status <> 'active' THEN
    RETURN jsonb_build_object('success', false, 'code', 'INVALID_TERMINAL_STATUS', 'error', 'Estado de terminal inválido.');
  END IF;

  -- 3. Verificar coincidencia exacta del hash derivado (impide reentrega si ya fue rotado por admin/ticket)
  IF v_term.token_hash IS DISTINCT FROM p_expected_token_hash THEN
    RETURN jsonb_build_object('success', false, 'code', 'TOKEN_ALREADY_ROTATED', 'error', 'La credencial de la terminal no coincide con este código o ya fue rotada.');
  END IF;

  -- 4. Verificar que la terminal JAMÁS haya autenticado ninguna petición previa contra terminal-sync
  IF v_term.last_used_at IS DISTINCT FROM v_term.created_at THEN
    RETURN jsonb_build_object('success', false, 'code', 'ALREADY_AUTHENTICATED', 'error', 'La terminal ya autenticó actividad B2B previa. Reentrega bloqueada.');
  END IF;

  SELECT last_seen_at
  INTO v_merchant_last_seen
  FROM public.merchants
  WHERE id = v_inst_id;

  IF FOUND AND v_merchant_last_seen IS NOT NULL AND v_merchant_last_seen > (v_term.created_at + interval '1 second') THEN
    RETURN jsonb_build_object('success', false, 'code', 'ALREADY_AUTHENTICATED', 'error', 'El comercio ya registró actividad B2B posterior. Reentrega bloqueada.');
  END IF;

  -- 5. Sin mutar terminal_identities.token_hash: solo registrar auditoría de reentrega
  v_next_reissue := COALESCE(v_code.b2b_token_reissue_count, 0) + 1;
  UPDATE public.activation_codes
  SET b2b_token_reissue_count = v_next_reissue
  WHERE id = v_code.id;

  RETURN jsonb_build_object(
    'success', true,
    'installation_id', v_inst_id,
    'reissue_count', v_next_reissue,
    'remaining_reissues', 3 - v_next_reissue
  );
END;
$$;

REVOKE ALL ON FUNCTION public.verify_unauthenticated_terminal_token(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_unauthenticated_terminal_token(uuid, text, text) TO service_role;

COMMENT ON FUNCTION public.verify_unauthenticated_terminal_token(uuid, text, text) IS
  'Verifica atómicamente si es seguro reentregar el terminalToken derivado determinísticamente (sin sobrescribir token_hash y sin almacenar tokens en claro) únicamente cuando la terminal sigue activa, no fue rotada y nunca autenticó en terminal-sync.';

-- ==============================================================================
-- 6. SANITY CHECK INTERNO DE INTEGRIDAD (ABORTA TRANSACCIÓN SI FALLA)
-- ==============================================================================
DO $$
DECLARE
  v_rls_codes boolean;
  v_rls_rec boolean;
  v_public_privs integer;
BEGIN
  SELECT relrowsecurity INTO v_rls_codes
  FROM pg_class
  WHERE oid = 'public.activation_codes'::regclass;

  SELECT relrowsecurity INTO v_rls_rec
  FROM pg_class
  WHERE oid = 'public.activation_code_recoveries'::regclass;

  IF NOT COALESCE(v_rls_codes, false) OR NOT COALESCE(v_rls_rec, false) THEN
    RAISE EXCEPTION 'SANITY_FAIL: RLS no quedó habilitada en activation_codes / activation_code_recoveries';
  END IF;

  SELECT count(*) INTO v_public_privs
  FROM information_schema.role_table_grants
  WHERE table_schema = 'public'
    AND table_name IN ('activation_codes', 'activation_code_recoveries')
    AND grantee IN ('PUBLIC', 'anon', 'authenticated');

  IF v_public_privs > 0 THEN
    RAISE EXCEPTION 'SANITY_FAIL: Existen % privilegios indebidos para PUBLIC/anon/authenticated en tablas de activación', v_public_privs;
  END IF;
END $$;

COMMIT;
