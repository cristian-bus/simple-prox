import { serve } from "https://deno.land/std@0.177.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const MAX_BODY_BYTES = 16_384;
// Código individual formato legible sin ambiguos (20 chars base32 = 100 bits de entropía)
// Acepta también variante de 16 chars (80 bits) para flexibilidad futura
const ACTIVATION_CODE_CANONICAL_RE = /^SPX-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}(?:-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}){3,4}$/;
const INSTALLATION_ID_RE = /^[A-Za-z0-9._:-]{3,128}$/;

const securityResponseHeaders = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  "Pragma": "no-cache",
  "Expires": "0",
};

function jsonResponse(body: Record<string, unknown>, status = 200, extraHeaders: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, ...securityResponseHeaders, "Content-Type": "application/json", ...extraHeaders },
  });
}

async function sha256Hex(input: string): Promise<string> {
  const msgUint8 = new TextEncoder().encode(input);
  const hashBuffer = await crypto.subtle.digest("SHA-256", msgUint8);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// Derivación determinista criptográfica de 256 bits (H1):
// Garantiza que todos los reintentos (incluso concurrentes) del mismo (codeId, installationId)
// produzcan EXACTAMENTE el mismo terminalToken sin almacenar jamás el token en texto plano
// y sin sobrescribir terminal_identities.token_hash.
async function deriveDeterministicTerminalToken(
  codeId: string,
  installationId: string,
  envGet: (k: string) => string | undefined
): Promise<string> {
  const dedicatedSecret = (envGet("TERMINAL_TOKEN_DERIVATION_SECRET") || "").trim();
  const baseSecret = dedicatedSecret || (envGet("BASIC_ACTIVATION_PRIVATE_KEY") || "").trim();
  if (!baseSecret) {
    throw new Error("Missing server secret for terminal token derivation");
  }
  // Subclave con separación estricta de dominio criptográfico
  const domainKeyMaterial = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`simple-prox:b2b-terminal-token-subkey:v1:${baseSecret}`)
  );
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    domainKeyMaterial,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const macBuffer = await crypto.subtle.sign(
    "HMAC",
    hmacKey,
    new TextEncoder().encode(`v1:${codeId}:${installationId}`)
  );
  const hex = Array.from(new Uint8Array(macBuffer))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
  return `spx_term_${hex}`;
}

// Comparación en tiempo constante sobre hashes SHA-256 (evita fugas de timing y de longitud)
async function timingSafeStringEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(a)),
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(b)),
  ]);
  const ba = new Uint8Array(ha);
  const bb = new Uint8Array(hb);
  let diff = ba.length ^ bb.length;
  for (let i = 0; i < ba.length; i++) {
    diff |= ba[i] ^ bb[i];
  }
  return diff === 0;
}

// Normaliza códigos SPX tolerando espacios, minúsculas o guiones omitidos
function normalizePotentialActivationCode(raw: string): string {
  const trimmed = raw.trim().toUpperCase().replace(/\s+/g, "");
  if (!trimmed.startsWith("SPX")) return trimmed;
  const alnum = trimmed.replace(/[^A-Z0-9]/g, "");
  if (!alnum.startsWith("SPX")) return trimmed;
  const body = alnum.slice(3);
  if (body.length === 20 || body.length === 16) {
    const groups = body.match(/.{1,4}/g) || [];
    return `SPX-${groups.join("-")}`;
  }
  return trimmed;
}

function isIndividualActivationCodeFormat(normalized: string): boolean {
  return ACTIVATION_CODE_CANONICAL_RE.test(normalized);
}

function isValidIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

function isValidIpv6(ip: string): boolean {
  return ip.includes(":") && /^[0-9a-fA-F:]{2,45}$/.test(ip) && !ip.includes(":::");
}

function isValidIpAddress(ip: string): boolean {
  return isValidIpv4(ip) || isValidIpv6(ip);
}

// Extracción estricta de IP (H3):
// En Supabase hospedado (*.supabase.co/functions/v1/*), Cloudflare inyecta y sobrescribe
// incondicionalmente cf-connecting-ip (no falsificable por clientes externos).
// Para impedir evasión de rate limiting mediante IPs sintácticamente válidas inyectadas en
// X-Forwarded-For o X-Real-IP, las cabeceras alternativas NO se confían por defecto:
// si falta cf-connecting-ip, todas las peticiones caen al bucket compartido "untrusted_ip_bucket"
// (salvo en entorno dev local explícito con ALLOW_UNTRUSTED_IP_HEADERS=true).
function extractClientIpInfo(
  req: Request,
  envGet: (k: string) => string | undefined
): { ip: string; trusted: boolean } {
  const cfIp = req.headers.get("cf-connecting-ip")?.trim();
  if (cfIp && isValidIpAddress(cfIp)) {
    return { ip: cfIp, trusted: true };
  }

  const allowUntrusted = (envGet("ALLOW_UNTRUSTED_IP_HEADERS") ?? "false").trim().toLowerCase() === "true";
  if (allowUntrusted) {
    const realIp = req.headers.get("x-real-ip")?.trim();
    if (realIp && isValidIpAddress(realIp)) {
      return { ip: realIp, trusted: false };
    }
    const forwarded = req.headers.get("x-forwarded-for");
    if (forwarded) {
      const parts = forwarded.split(",").map((p) => p.trim()).filter(Boolean);
      for (let i = parts.length - 1; i >= 0; i--) {
        if (isValidIpAddress(parts[i])) {
          return { ip: parts[i], trusted: false };
        }
      }
    }
  }

  return { ip: "untrusted_ip_bucket", trusted: false };
}

// Extrae prefijo de red (/24 para IPv4 o /48 para IPv6) solo sobre IP confiable (cf-connecting-ip)
function extractNetworkBucket(ipInfo: { ip: string; trusted: boolean }): string | null {
  if (!ipInfo.trusted || !ipInfo.ip || ipInfo.ip === "untrusted_ip_bucket") return null;
  if (isValidIpv4(ipInfo.ip)) {
    const octets = ipInfo.ip.split(".");
    return `v4:${octets[0]}.${octets[1]}.${octets[2]}.0/24`;
  }
  if (isValidIpv6(ipInfo.ip)) {
    const parts = ipInfo.ip.split(":").slice(0, 3).join(":");
    return `v6:${parts}::/48`;
  }
  return null;
}

function sanitizeOptionalString(val: unknown, maxLen: number): string | null {
  if (val === undefined || val === null) return null;
  if (typeof val !== "string") return null;
  const clean = val.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!clean) return null;
  return clean.slice(0, maxLen);
}

function sanitizeInstallationData(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const obj = raw as Record<string, unknown>;
  const safe: Record<string, unknown> = {};
  const fields: Array<[string, number]> = [
    ["negocio", 120],
    ["direccion", 180],
    ["telefono", 40],
    ["instalador", 100],
    ["hardwareId", 64],
    ["date", 80],
    ["version", 32],
  ];
  for (const [k, maxLen] of fields) {
    const v = sanitizeOptionalString(obj[k], maxLen);
    if (v !== null) safe[k] = v;
  }
  if (obj.geo && typeof obj.geo === "object" && !Array.isArray(obj.geo)) {
    const g = obj.geo as Record<string, unknown>;
    const safeGeo: Record<string, string> = {};
    for (const gk of ["ip", "city", "region", "country"]) {
      const gv = sanitizeOptionalString(g[gk], 80);
      if (gv !== null) safeGeo[gk] = gv;
    }
    if (Object.keys(safeGeo).length > 0) safe.geo = safeGeo;
  }
  return safe;
}

function isMasterKeyFallbackEnabled(): boolean {
  const flag = (Deno.env.get("ALLOW_MASTER_KEY_FALLBACK") ?? "true").trim().toLowerCase();
  return flag !== "false" && flag !== "0" && flag !== "no" && flag !== "off";
}

function pemToArrayBuffer(pem: string): ArrayBuffer {
  const b64 = pem.replace(/(-----(BEGIN|END) PRIVATE KEY-----|\n|\r|\s)/g, "");
  const binaryString = atob(b64);
  const bytes = new Uint8Array(binaryString.length);
  for (let i = 0; i < binaryString.length; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function handleActivateDeviceRequest(
  req: Request,
  deps?: {
    supabaseClient?: any;
    envGet?: (k: string) => string | undefined;
  }
): Promise<Response> {
  const envGet = deps?.envGet || ((k: string) => Deno.env.get(k));

  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  if (req.method !== "POST") {
    return jsonResponse({ success: false, error: "Método no permitido." }, 405);
  }

  try {
    // 0. Validar tamaño del payload antes de parsear JSON
    const rawBodyText = await req.text();
    if (!rawBodyText || rawBodyText.length > MAX_BODY_BYTES) {
      return jsonResponse({ success: false, error: "Solicitud inválida o demasiado grande." }, 400);
    }

    let parsedBody: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawBodyText);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return jsonResponse({ success: false, error: "Formato de solicitud inválido." }, 400);
      }
      parsedBody = parsed as Record<string, unknown>;
    } catch {
      return jsonResponse({ success: false, error: "JSON de solicitud inválido." }, 400);
    }

    // Compatible con v1.3.13 (masterKey) y futura v1.3.14 (activationCode)
    const rawInput = typeof parsedBody.activationCode === "string" && parsedBody.activationCode.trim()
      ? parsedBody.activationCode
      : (typeof parsedBody.masterKey === "string" ? parsedBody.masterKey : "");

    const installationId = typeof parsedBody.installationId === "string"
      ? parsedBody.installationId.trim()
      : "";

    if (!installationId || !INSTALLATION_ID_RE.test(installationId)) {
      return jsonResponse({ success: false, error: "Identificador de instalación inválido o faltante." }, 400);
    }

    const trimmedInput = rawInput.trim();
    if (!trimmedInput || trimmedInput.length < 4 || trimmedInput.length > 128) {
      return jsonResponse({ success: false, error: "Código de activación requerido o formato inválido." }, 400);
    }

    const installationData = sanitizeInstallationData(parsedBody.installationData);

    // 1. Cliente Supabase service_role
    let supabase = deps?.supabaseClient;
    if (!supabase) {
      const supabaseUrl = envGet("SUPABASE_URL");
      const supabaseServiceKey = envGet("SUPABASE_SERVICE_ROLE_KEY");
      if (!supabaseUrl || !supabaseServiceKey) {
        console.error("[CONFIG ERROR] SUPABASE_URL o SUPABASE_SERVICE_ROLE_KEY no configurados.");
        return jsonResponse({ success: false, error: "Error interno de configuración de base de datos." }, 500);
      }
      supabase = createClient(supabaseUrl, supabaseServiceKey);
    }

    // 2. Claves de rate limiting basadas en installationId ESTABLE (NO en hardwareId aleatorio) + IP + subred
    // Nota de seguridad: installationId no es identidad física/criptográfica del hardware,
    // pero es persistente en la instalación; no incluir hardwareId aleatorio cierra la evasión
    // del límite de 5 intentos por instalación que ocurría en v2.
    const deviceKey = `dev:${await sha256Hex(installationId)}`;
    const clientIpInfo = extractClientIpInfo(req, envGet);
    const clientIp = clientIpInfo.ip;
    const ipHash = await sha256Hex(clientIp);
    const ipKey = `ip:${ipHash}`;

    // 3. Rate limiting atómico en PostgreSQL (dispositivo + IP, Fail-Closed ante error de RPC)
    const { data: limitCheck, error: rpcError } = await supabase.rpc(
      "check_and_record_activation_attempt",
      {
        p_device_key: deviceKey,
        p_ip_key: ipKey,
        p_max_device_attempts: 5,
        p_max_ip_attempts: 15,
        p_window_seconds: 900,
        p_block_seconds: 900,
      }
    );

    if (rpcError) {
      console.error("[RATE LIMIT RPC ERROR]:", rpcError);
      return jsonResponse({ success: false, error: "Error de verificación de seguridad." }, 500);
    }

    if (!limitCheck || limitCheck.allowed === false) {
      const retryAfter = limitCheck?.retry_after_seconds || 900;
      console.warn(`[RATE LIMIT EXCEEDED] Bloqueo activo. Motivo: ${limitCheck?.reason}. Retry after: ${retryAfter}s`);
      return jsonResponse(
        {
          success: false,
          code: "RATE_LIMITED",
          error: "Demasiados intentos de activación. Dispositivo o red bloqueados temporalmente.",
          retryAfter,
        },
        429,
        { "Retry-After": String(retryAfter) }
      );
    }

    // Control adicional por subred (/24 IPv4 o /48 IPv6) contra abuso distribuido (H3: solo sobre IP confiable + Fail-Closed)
    const netBucket = extractNetworkBucket(clientIpInfo);
    if (netBucket) {
      const netKey = `net:${await sha256Hex(netBucket)}`;
      const { data: netCheck, error: netErr } = await supabase.rpc(
        "check_and_record_activation_attempt",
        {
          p_device_key: netKey,
          p_ip_key: netKey,
          p_max_device_attempts: 40,
          p_max_ip_attempts: 40,
          p_window_seconds: 900,
          p_block_seconds: 900,
        }
      );
      if (netErr) {
        console.error("[RATE LIMIT NET RPC ERROR]:", netErr);
        return jsonResponse({ success: false, error: "Error de verificación de seguridad de red." }, 500);
      }
      if (!netCheck || netCheck.allowed === false) {
        const retryAfter = netCheck?.retry_after_seconds || 900;
        console.warn(`[RATE LIMIT NET EXCEEDED] Subred bloqueada temporalmente. Retry after: ${retryAfter}s`);
        return jsonResponse(
          {
            success: false,
            code: "RATE_LIMITED_NETWORK",
            error: "Demasiados intentos de activación desde esta red. Reintenta más tarde.",
            retryAfter,
          },
          429,
          { "Retry-After": String(retryAfter) }
        );
      }
    }

    // 4. VALIDACIÓN DE CREDENCIAL: Código Individual (prioritario) o Clave Maestra (fallback deshabilitable)
    const normalizedCode = normalizePotentialActivationCode(trimmedInput);
    const looksLikeIndividualCode = isIndividualActivationCodeFormat(normalizedCode);

    let authMethod: "activation_code" | "master_key" = "activation_code";
    let consumedCodeId: string | null = null;
    let consumptionMode: "consumed" | "idempotent_retry" | "master_key" = "consumed";

    if (looksLikeIndividualCode) {
      const codeHash = await sha256Hex(normalizedCode);
      const { data: consumeRes, error: consumeErr } = await supabase.rpc("consume_activation_code", {
        p_code_hash: codeHash,
        p_installation_id: installationId,
        p_store_name: (installationData.negocio as string) || null,
        p_ip_hash: ipHash,
        p_app_version: (installationData.version as string) || null,
        p_retry_window_seconds: 900,
      });

      if (consumeErr) {
        console.error("[ACTIVATION CODE RPC ERROR]:", consumeErr);
        return jsonResponse({ success: false, error: "Error verificando el código de activación." }, 500);
      }

      if (!consumeRes || consumeRes.success !== true) {
        const reasonCode = consumeRes?.code || "CODE_INVALID";
        // Códigos HTTP distintos de 401 permiten que POS v1.3.13 muestre el mensaje exacto del servidor
        const httpStatus =
          reasonCode === "CODE_EXPIRED" || reasonCode === "CODE_CANCELLED" ? 410
          : reasonCode === "CODE_ALREADY_USED" || reasonCode === "RETRY_WINDOW_EXPIRED" ? 409
          : reasonCode === "INSTALLATION_MISMATCH" ? 403
          : 400;

        console.warn(`[ACTIVATION CODE REJECTED] inst=${installationId} reason=${reasonCode}`);
        return jsonResponse(
          {
            success: false,
            code: reasonCode,
            error: consumeRes?.error || "Código de activación inválido o no disponible.",
          },
          httpStatus
        );
      }

      // Defensa adicional contra escalada a Pro
      if (consumeRes.plan !== "Básico") {
        console.error(`[SECURITY BLOCK] Intento de emitir plan no Básico: ${consumeRes.plan}`);
        return jsonResponse({ success: false, code: "PLAN_NOT_ALLOWED", error: "Plan no autorizado." }, 403);
      }

      authMethod = "activation_code";
      consumedCodeId = consumeRes.code_id || null;
      consumptionMode = consumeRes.mode === "idempotent_retry" ? "idempotent_retry" : "consumed";
    } else {
      // Fallback temporal de Clave Maestra (deshabilitable explícitamente vía ALLOW_MASTER_KEY_FALLBACK=false)
      const fallbackFlag = (envGet("ALLOW_MASTER_KEY_FALLBACK") ?? "true").trim().toLowerCase();
      const allowMasterFallback = fallbackFlag !== "false" && fallbackFlag !== "0" && fallbackFlag !== "no" && fallbackFlag !== "off";

      if (!allowMasterFallback) {
        console.warn(`[AUTH FAILED] Fallback de clave maestra deshabilitado y formato no corresponde a código individual. inst=${installationId}`);
        return jsonResponse(
          {
            success: false,
            code: "INVALID_ACTIVATION_CODE",
            error: "Código de activación inválido. Ingresá un código individual con formato SPX-XXXX-XXXX-XXXX-XXXX-XXXX.",
          },
          400
        );
      }

      const validMasterKey = envGet("MASTER_ACTIVATION_KEY");
      if (!validMasterKey) {
        console.error("Configuración de servidor incompleta: MASTER_ACTIVATION_KEY no existe.");
        return jsonResponse({ success: false, error: "Error interno del servidor." }, 500);
      }

      const masterMatches = await timingSafeStringEqual(trimmedInput, validMasterKey);
      if (!masterMatches) {
        console.warn(`[AUTH FAILED] Credencial de activación incorrecta para instalación ${installationId}`);
        return jsonResponse(
          {
            success: false,
            code: "INVALID_CREDENTIALS",
            error: "Código de activación o clave maestra incorrectos.",
          },
          401
        );
      }

      authMethod = "master_key";
      consumptionMode = "master_key";
    }

    // 5. Limpiar contador de rate-limit de dispositivo tras validación exitosa
    await supabase.rpc("clear_activation_rate_limit", { p_device_key: deviceKey });

    // 6. Recuperar llave privada Ed25519 BÁSICA (jamás se usa clave privada Pro)
    const privateKeyPem = envGet("BASIC_ACTIVATION_PRIVATE_KEY");
    if (!privateKeyPem) {
      console.error("Configuración incompleta: BASIC_ACTIVATION_PRIVATE_KEY no existe.");
      if (authMethod === "activation_code" && consumptionMode === "consumed" && consumedCodeId) {
        await supabase.rpc("rollback_activation_code_consumption", {
          p_code_id: consumedCodeId,
          p_installation_id: installationId,
          p_reason: "missing_signing_key",
        });
      }
      return jsonResponse({ success: false, error: "Error interno del servidor al emitir licencia." }, 500);
    }

    // 7. Firmar certificado Ed25519 Básico (100% compatible con verifyBasicActivationCertificate de v1.3.13)
    let token: string;
    let payload: Record<string, unknown>;
    try {
      const privateKey = await crypto.subtle.importKey(
        "pkcs8",
        pemToArrayBuffer(privateKeyPem),
        { name: "Ed25519" },
        false,
        ["sign"]
      );

      payload = {
        version: 1,
        type: "initial_activation", // Propósito explícito (No autoriza Plan Pro)
        plan: "Básico",             // Siempre Básico, sin vencimiento de licencia
        installationId,
        issuedAt: new Date().toISOString(),
        installationData,
      };

      const payloadStr = JSON.stringify(payload);
      const payloadBytes = new TextEncoder().encode(payloadStr);
      const signatureBytes = await crypto.subtle.sign("Ed25519", privateKey, payloadBytes);

      const payloadB64 = btoa(String.fromCharCode(...new Uint8Array(payloadBytes)));
      const signatureB64 = btoa(String.fromCharCode(...new Uint8Array(signatureBytes)));
      token = `${payloadB64}.${signatureB64}`;
    } catch (signErr) {
      console.error("[SIGNING ERROR] Falló la firma Ed25519 Básica:", signErr);
      // Compensación atómica: si fue el primer consumo y falló la firma, restaurar el código a pending
      if (authMethod === "activation_code" && consumptionMode === "consumed" && consumedCodeId) {
        await supabase.rpc("rollback_activation_code_consumption", {
          p_code_id: consumedCodeId,
          p_installation_id: installationId,
          p_reason: "ed25519_sign_failed",
        });
      }
      return jsonResponse({ success: false, error: "Error interno al firmar el certificado de activación." }, 500);
    }

    console.log(`[SUCCESS] Activación inicial Básica firmada inst=${installationId} method=${authMethod} mode=${consumptionMode}`);

    // 8. Aprovisionamiento seguro de identidad B2B (p_allow_rotation = false: nunca rota credenciales activas ni duplica)
    // Nunca se almacena terminalToken en claro para resolver idempotencia.
    let rawTerminalToken: string | null = null;
    let b2bProvisioningStatus = "provisioned";

    try {
      // H1: Para códigos individuales derivamos determinísticamente vía HMAC-SHA256 sobre secreto del servidor + (codeId, installationId).
      // Garantiza que dos reintentos concurrentes entreguen SIEMPRE el mismo terminalToken sin sobrescribir token_hash
      // y sin almacenar jamás el token en texto plano. Para master_key se conserva generación aleatoria estándar.
      const candidateToken = (authMethod === "activation_code" && consumedCodeId)
        ? await deriveDeterministicTerminalToken(consumedCodeId, installationId, envGet)
        : ("spx_term_" + crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, ""));
      const tokenHash = await sha256Hex(candidateToken);

      const merchantData = {
        storeName: (installationData.negocio as string) || `Kiosco ${installationId}`,
        address: (installationData.direccion as string) || null,
        phone: (installationData.telefono as string) || null,
        installer: (installationData.instalador as string) || (authMethod === "activation_code" ? "Activación por código" : null),
        appVersion: (installationData.version as string) || "1.3.13",
      };

      const { data: rpcResult, error: rpcErr } = await supabase.rpc("enroll_terminal_with_license", {
        p_installation_id: installationId,
        p_token_hash: tokenHash,
        p_merchant_data: merchantData,
        p_allow_rotation: false,
      });

      if (rpcErr) {
        console.warn(`[ACTIVATE WARNING] RPC enroll_terminal_with_license falló:`, rpcErr);
        rawTerminalToken = null;
        b2bProvisioningStatus = "deferred_rpc_error";
      } else if (!rpcResult?.success) {
        if (rpcResult?.code === "ALREADY_ENROLLED") {
          // H1: Verificar atómicamente (SIN mutar token_hash) si es seguro reentregar el MISMO token derivado:
          // exige status='active', token_hash coincidente (no rotado) y last_used_at = created_at (nunca autenticó en terminal-sync).
          if (authMethod === "activation_code" && consumptionMode === "idempotent_retry" && consumedCodeId) {
            const { data: verifyRes, error: verifyErr } = await supabase.rpc("verify_unauthenticated_terminal_token", {
              p_code_id: consumedCodeId,
              p_installation_id: installationId,
              p_expected_token_hash: tokenHash,
            });
            if (verifyErr) {
              console.warn(`[ACTIVATE WARNING] RPC verify_unauthenticated_terminal_token falló:`, verifyErr);
              rawTerminalToken = null;
              b2bProvisioningStatus = "deferred_verify_error";
            } else if (verifyRes?.success === true) {
              rawTerminalToken = candidateToken;
              b2bProvisioningStatus = "recovered_unauthenticated_token";
            } else if (verifyRes?.code === "ALREADY_AUTHENTICATED") {
              rawTerminalToken = null;
              b2bProvisioningStatus = "already_authenticated_preserved";
            } else if (verifyRes?.code === "TOKEN_ALREADY_ROTATED") {
              rawTerminalToken = null;
              b2bProvisioningStatus = "token_already_rotated";
            } else if (verifyRes?.code === "TERMINAL_REVOKED") {
              rawTerminalToken = null;
              b2bProvisioningStatus = "terminal_revoked";
            } else {
              rawTerminalToken = null;
              b2bProvisioningStatus = "already_enrolled_preserved";
            }
          } else {
            rawTerminalToken = null;
            b2bProvisioningStatus = "already_enrolled_preserved";
          }
        } else if (rpcResult?.code === "TERMINAL_REVOKED") {
          rawTerminalToken = null;
          b2bProvisioningStatus = "terminal_revoked";
        } else {
          rawTerminalToken = null;
          b2bProvisioningStatus = "deferred";
        }
      } else {
        rawTerminalToken = candidateToken;
        b2bProvisioningStatus = "provisioned";
      }
    } catch (enrollErr) {
      console.warn(`[ACTIVATE WARNING] Error aprovisionando identidad de terminal:`, enrollErr);
      rawTerminalToken = null;
      b2bProvisioningStatus = "deferred_exception";
    }

    return jsonResponse({
      success: true,
      token,
      payload,
      terminalToken: rawTerminalToken,
      activationMode: consumptionMode,
      b2bProvisioningStatus,
    });
  } catch (err) {
    console.error("Error procesando solicitud:", err);
    return jsonResponse({ success: false, error: "Error procesando solicitud." }, 400);
  }
}

// Entrypoint Deno Edge Runtime (evita auto-serve cuando es importado en tests)
if (typeof Deno !== "undefined" && typeof (globalThis as any).__ISOLATED_TEST_MODE__ === "undefined") {
  serve((req) => handleActivateDeviceRequest(req));
}
