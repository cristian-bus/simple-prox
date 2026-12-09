import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  "Pragma": "no-cache",
  "Expires": "0",
};

// Alfabeto Base32 sin caracteres ambiguos (excluye 0, O, 1, I) -> 32 símbolos = exactamente 5 bits/char
// 20 caracteres aleatorios => 100 bits de entropía criptográfica efectiva (> 80 bits requeridos), sesgo cero
const CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const CODE_GROUPS = 5;
const CODE_GROUP_LEN = 4; // SPX-XXXX-XXXX-XXXX-XXXX-XXXX
const ALLOWED_TTL_MINUTES = new Set([30, 120, 1440, 4320]);
const INSTALLATION_ID_RE = /^[A-Za-z0-9._:-]{3,128}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BODY_BYTES = 16_384;

function jsonResponse(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: corsHeaders });
}

async function sha256Hex(str: string): Promise<string> {
  const buffer = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Generación criptográficamente segura de 100 bits (sin sesgo: 256 es múltiplo exacto de 32)
export function generateSecureActivationCode(): { fullCode: string; prefix: string; entropyBits: number } {
  const totalChars = CODE_GROUPS * CODE_GROUP_LEN;
  const randomBytes = new Uint8Array(totalChars);
  crypto.getRandomValues(randomBytes);

  const chars: string[] = [];
  for (let i = 0; i < totalChars; i++) {
    chars.push(CODE_ALPHABET[randomBytes[i] & 31]);
  }

  const groups: string[] = [];
  for (let g = 0; g < CODE_GROUPS; g++) {
    groups.push(chars.slice(g * CODE_GROUP_LEN, (g + 1) * CODE_GROUP_LEN).join(""));
  }

  const fullCode = `SPX-${groups.join("-")}`;
  const prefix = `SPX-${groups[0]}`;
  return { fullCode, prefix, entropyBits: totalChars * 5 };
}

function sanitizeText(val: unknown, maxLen: number): string | null {
  if (val === undefined || val === null) return null;
  if (typeof val !== "string") return null;
  const clean = val.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!clean) return null;
  return clean.slice(0, maxLen);
}

function computeEffectiveStatus(row: Record<string, any>, nowMs: number): string {
  if (row.status === "pending" && row.expires_at && new Date(row.expires_at).getTime() <= nowMs) {
    return "expired";
  }
  return row.status || "pending";
}

function projectSafeCodeRow(row: Record<string, any>, nowMs: number) {
  // NUNCA exponer code_hash ni consumed_ip_hash
  const effectiveStatus = computeEffectiveStatus(row, nowMs);
  const retryActive = Boolean(
    effectiveStatus === "consumed" &&
    row.retry_window_until &&
    new Date(row.retry_window_until).getTime() > nowMs
  );
  return {
    id: row.id,
    code_prefix: row.code_prefix,
    plan: row.plan,
    status: row.status,
    effective_status: effectiveStatus,
    expected_store_name: row.expected_store_name,
    expected_province_code: row.expected_province_code,
    expected_province_name: row.expected_province_name,
    expected_city_code: row.expected_city_code,
    expected_city_name: row.expected_city_name,
    expected_whatsapp: row.expected_whatsapp,
    admin_notes: row.admin_notes,
    bound_installation_id: row.bound_installation_id,
    consumed_installation_id: row.consumed_installation_id,
    consumed_store_name: row.consumed_store_name,
    consumed_app_version: row.consumed_app_version,
    ttl_minutes: row.ttl_minutes,
    expires_at: row.expires_at,
    consumed_at: row.consumed_at,
    retry_window_until: row.retry_window_until,
    retry_window_active: retryActive,
    retry_count: row.retry_count || 0,
    last_retry_at: row.last_retry_at,
    created_by_email: row.created_by_email,
    created_at: row.created_at,
    cancelled_by_email: row.cancelled_by_email,
    cancelled_at: row.cancelled_at,
    cancel_reason: row.cancel_reason,
    recovery_count: row.recovery_count || 0,
    b2b_token_reissue_count: row.b2b_token_reissue_count || 0,
    recovery_reissued_by_email: row.recovery_reissued_by_email,
    recovery_reissued_at: row.recovery_reissued_at,
    recovery_reason: row.recovery_reason,
  };
}

async function authenticateActiveAdmin(req: Request, adminClient: any): Promise<
  | { ok: true; user: { id: string; email: string } }
  | { ok: false; response: Response }
> {
  const authHeader = req.headers.get("authorization") || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const jwt = match ? match[1].trim() : "";

  if (!jwt) {
    return {
      ok: false,
      response: jsonResponse({ success: false, error: "No autenticado: falta encabezado Authorization Bearer." }, 401),
    };
  }

  const { data: userData, error: userErr } = await adminClient.auth.getUser(jwt);
  const user = userData?.user;
  if (userErr || !user || !user.id) {
    return {
      ok: false,
      response: jsonResponse({ success: false, error: "No autenticado: sesión inválida o expirada." }, 401),
    };
  }

  const { data: adminRecord, error: adminErr } = await adminClient
    .from("admin_users")
    .select("user_id, is_active")
    .eq("user_id", user.id)
    .eq("is_active", true)
    .maybeSingle();

  if (adminErr || !adminRecord) {
    return {
      ok: false,
      response: jsonResponse(
        { success: false, error: "Acceso denegado: el usuario autenticado no posee privilegios administrativos activos." },
        403
      ),
    };
  }

  return {
    ok: true,
    user: { id: user.id, email: user.email || user.id },
  };
}

export async function handleActivationCodesAdminRequest(
  req: Request,
  deps?: {
    adminClient?: any;
    envGet?: (k: string) => string | undefined;
  }
): Promise<Response> {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const envGet = deps?.envGet || ((k: string) => Deno.env.get(k));
  let adminClient = deps?.adminClient;
  if (!adminClient) {
    const supabaseUrl = envGet("SUPABASE_URL") ?? "";
    const supabaseServiceKey = envGet("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    if (!supabaseUrl || !supabaseServiceKey) {
      return jsonResponse({ success: false, error: "Configuración de servidor incompleta." }, 500);
    }
    adminClient = createClient(supabaseUrl, supabaseServiceKey);
  }

  // Autenticación estricta de administrador activo para TODAS las acciones
  const auth = await authenticateActiveAdmin(req, adminClient);
  if (!auth.ok) return auth.response;

  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/+$/, "");
  const action = pathname.split("/").pop() || "";

  try {
    // -------------------------------------------------------------------------
    // POST /create — Generar nuevo código individual (Plan Básico fijo)
    // -------------------------------------------------------------------------
    if (action === "create" && req.method === "POST") {
      const rawText = await req.text();
      if (!rawText || rawText.length > MAX_BODY_BYTES) {
        return jsonResponse({ success: false, error: "Payload inválido o demasiado grande." }, 400);
      }

      let body: Record<string, unknown>;
      try {
        const parsed = JSON.parse(rawText);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          return jsonResponse({ success: false, error: "JSON inválido." }, 400);
        }
        body = parsed as Record<string, unknown>;
      } catch {
        return jsonResponse({ success: false, error: "JSON malformado." }, 400);
      }

      // Bloqueo explícito contra intento de emisión de Plan Pro
      if (body.plan !== undefined && String(body.plan).trim() !== "Básico") {
        return jsonResponse(
          {
            success: false,
            code: "PRO_NOT_ALLOWED",
            error: "Los códigos individuales solo pueden emitir activaciones del Plan Básico. Las licencias Pro utilizan firma offline dedicada.",
          },
          400
        );
      }

      const storeName = sanitizeText(body.storeName ?? body.expectedStoreName, 120);
      if (!storeName || storeName.length < 2) {
        return jsonResponse({ success: false, error: "El nombre del comercio es obligatorio (mínimo 2 caracteres)." }, 400);
      }

      const provinceCode = sanitizeText(body.provinceCode, 16);
      const provinceName = sanitizeText(body.provinceName, 80);
      const cityCode = sanitizeText(body.cityCode, 64);
      const cityName = sanitizeText(body.cityName, 100);
      const whatsapp = sanitizeText(body.whatsapp, 32);
      const adminNotes = sanitizeText(body.notes ?? body.adminNotes, 500);

      let boundInstallationId: string | null = null;
      if (body.boundInstallationId !== undefined && body.boundInstallationId !== null && String(body.boundInstallationId).trim() !== "") {
        const cand = sanitizeText(body.boundInstallationId, 128);
        if (!cand || !INSTALLATION_ID_RE.test(cand)) {
          return jsonResponse({ success: false, error: "El installationId opcional tiene formato inválido." }, 400);
        }
        boundInstallationId = cand;
      }

      const ttlMinutes = body.ttlMinutes !== undefined ? Number(body.ttlMinutes) : 120;
      if (!Number.isInteger(ttlMinutes) || !ALLOWED_TTL_MINUTES.has(ttlMinutes)) {
        return jsonResponse(
          { success: false, error: "Vencimiento no permitido. Opciones válidas: 30 min, 2 horas (120), 24 horas (1440) o 72 horas (4320)." },
          400
        );
      }

      const { fullCode, prefix, entropyBits } = generateSecureActivationCode();
      const codeHash = await sha256Hex(fullCode);
      const nowMs = Date.now();
      const expiresAt = new Date(nowMs + ttlMinutes * 60 * 1000).toISOString();

      const insertPayload = {
        code_hash: codeHash,
        code_prefix: prefix,
        plan: "Básico",
        status: "pending",
        expected_store_name: storeName,
        expected_province_code: provinceCode,
        expected_province_name: provinceName,
        expected_city_code: cityCode,
        expected_city_name: cityName,
        expected_whatsapp: whatsapp,
        admin_notes: adminNotes,
        bound_installation_id: boundInstallationId,
        ttl_minutes: ttlMinutes,
        expires_at: expiresAt,
        created_by_user_id: auth.user.id,
        created_by_email: auth.user.email,
      };

      const { data: createdRow, error: insertErr } = await adminClient
        .from("activation_codes")
        .insert(insertPayload)
        .select("*")
        .single();

      if (insertErr || !createdRow) {
        console.error("[ACTIVATION CODES CREATE ERROR]:", insertErr);
        return jsonResponse({ success: false, error: "No se pudo registrar el código de activación." }, 500);
      }

      // Devuelve fullCode UNA ÚNICA VEZ; en BD solo existe code_hash
      return jsonResponse(
        {
          success: true,
          activationCode: fullCode,
          entropyBits,
          record: projectSafeCodeRow(createdRow, nowMs),
        },
        201
      );
    }

    // -------------------------------------------------------------------------
    // GET /list — Historial y contadores (nunca expone code_hash ni IP hash)
    // -------------------------------------------------------------------------
    if ((action === "list" || action === "activation-codes") && req.method === "GET") {
      const { data: rows, error: listErr } = await adminClient
        .from("activation_codes")
        .select(
          "id, code_prefix, plan, status, expected_store_name, expected_province_code, expected_province_name, expected_city_code, expected_city_name, expected_whatsapp, admin_notes, bound_installation_id, consumed_installation_id, consumed_store_name, consumed_app_version, ttl_minutes, expires_at, consumed_at, retry_window_until, retry_count, last_retry_at, created_by_email, created_at, cancelled_by_email, cancelled_at, cancel_reason, recovery_count, b2b_token_reissue_count, recovery_reissued_by_email, recovery_reissued_at, recovery_reason"
        )
        .order("created_at", { ascending: false })
        .limit(500);

      if (listErr) {
        console.error("[ACTIVATION CODES LIST ERROR]:", listErr);
        return jsonResponse({ success: false, error: "No se pudo consultar el historial de activaciones." }, 500);
      }

      const nowMs = Date.now();
      const projected = (rows || []).map((r: any) => projectSafeCodeRow(r, nowMs));

      const counts = { total: projected.length, pending: 0, consumed: 0, expired: 0, cancelled: 0 };
      for (const item of projected) {
        if (item.effective_status === "pending") counts.pending++;
        else if (item.effective_status === "consumed") counts.consumed++;
        else if (item.effective_status === "expired") counts.expired++;
        else if (item.effective_status === "cancelled") counts.cancelled++;
      }

      return jsonResponse({ success: true, counts, items: projected }, 200);
    }

    // -------------------------------------------------------------------------
    // POST /cancel — Cancelar código pendiente con auditoría
    // -------------------------------------------------------------------------
    if (action === "cancel" && req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return jsonResponse({ success: false, error: "Solicitud inválida." }, 400);
      }

      const codeId = typeof body.codeId === "string" ? body.codeId.trim() : "";
      if (!UUID_RE.test(codeId)) {
        return jsonResponse({ success: false, error: "ID de código inválido." }, 400);
      }

      const cancelReason = sanitizeText(body.reason, 300) || "Cancelado manualmente por el administrador";
      const nowIso = new Date().toISOString();

      const { data: updated, error: updErr } = await adminClient
        .from("activation_codes")
        .update({
          status: "cancelled",
          cancelled_by_user_id: auth.user.id,
          cancelled_by_email: auth.user.email,
          cancelled_at: nowIso,
          cancel_reason: cancelReason,
        })
        .eq("id", codeId)
        .eq("status", "pending")
        .select("*")
        .maybeSingle();

      if (updErr) {
        console.error("[ACTIVATION CODES CANCEL ERROR]:", updErr);
        return jsonResponse({ success: false, error: "Error cancelando el código." }, 500);
      }

      if (!updated) {
        return jsonResponse(
          { success: false, code: "NOT_PENDING", error: "El código no existe o ya no se encuentra en estado pendiente." },
          409
        );
      }

      return jsonResponse({ success: true, record: projectSafeCodeRow(updated, Date.now()) }, 200);
    }

    // -------------------------------------------------------------------------
    // POST /authorize-recovery — Ventana auditada de reintento 15m para mismo equipo
    // -------------------------------------------------------------------------
    if (action === "authorize-recovery" && req.method === "POST") {
      const body = await req.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return jsonResponse({ success: false, error: "Solicitud inválida." }, 400);
      }

      const codeId = typeof body.codeId === "string" ? body.codeId.trim() : "";
      if (!UUID_RE.test(codeId)) {
        return jsonResponse({ success: false, error: "ID de código inválido." }, 400);
      }

      const reason = sanitizeText(body.reason, 300);
      if (!reason || reason.length < 5) {
        return jsonResponse(
          { success: false, code: "REASON_REQUIRED", error: "Debés ingresar un motivo específico para autorizar la recuperación (mínimo 5 caracteres)." },
          400
        );
      }
      const windowMinutes = body.windowMinutes !== undefined ? Number(body.windowMinutes) : 15;

      const { data: rpcRes, error: rpcErr } = await adminClient.rpc("authorize_activation_code_recovery", {
        p_code_id: codeId,
        p_admin_user_id: auth.user.id,
        p_admin_email: auth.user.email,
        p_reason: reason,
        p_window_minutes: Number.isInteger(windowMinutes) ? windowMinutes : 15,
      });

      if (rpcErr) {
        console.error("[ACTIVATION CODES RECOVERY ERROR]:", rpcErr);
        return jsonResponse({ success: false, error: "Error al autorizar ventana de recuperación." }, 500);
      }

      if (!rpcRes || rpcRes.success !== true) {
        const errCode = rpcRes?.code || "RECOVERY_FAILED";
        const httpStatus = errCode === "TERMINAL_REVOKED_OR_SUSPENDED" ? 403 : 409;
        return jsonResponse({ success: false, code: errCode, error: rpcRes?.error || "No se pudo autorizar la recuperación." }, httpStatus);
      }

      return jsonResponse({ success: true, recovery: rpcRes }, 200);
    }

    return jsonResponse({ success: false, error: "Ruta o método no soportado." }, 404);
  } catch (err) {
    console.error("[ACTIVATION CODES UNEXPECTED ERROR]:", err);
    return jsonResponse({ success: false, error: "Error interno del servidor." }, 500);
  }
}

if (typeof Deno !== "undefined" && typeof (globalThis as any).__ISOLATED_TEST_MODE__ === "undefined") {
  Deno.serve((req: Request) => handleActivationCodesAdminRequest(req));
}
