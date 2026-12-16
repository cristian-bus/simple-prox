import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type, x-terminal-id, x-terminal-token",
  "Access-Control-Expose-Headers": "x-official-location, x-server-time-ms",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
  "Cache-Control": "no-store",
  "Content-Type": "application/json"
};

// =============================================================================
// CATÁLOGO GEOGRÁFICO CANÓNICO DE ARGENTINA (COHERENTE CON src/utils/argentinaGeo.js)
// =============================================================================
export interface OfficialLocation {
  provinceCode: string;
  provinceName: string;
  cityCode: string;
  cityName: string;
}

const ARGENTINA_PROVINCE_MAP: Record<string, string> = {
  "AR-C": "Ciudad Autónoma de Buenos Aires",
  "AR-B": "Buenos Aires",
  "AR-K": "Catamarca",
  "AR-H": "Chaco",
  "AR-U": "Chubut",
  "AR-X": "Córdoba",
  "AR-W": "Corrientes",
  "AR-E": "Entre Ríos",
  "AR-P": "Formosa",
  "AR-Y": "Jujuy",
  "AR-L": "La Pampa",
  "AR-F": "La Rioja",
  "AR-M": "Mendoza",
  "AR-N": "Misiones",
  "AR-Q": "Neuquén",
  "AR-R": "Río Negro",
  "AR-A": "Salta",
  "AR-J": "San Juan",
  "AR-D": "San Luis",
  "AR-Z": "Santa Cruz",
  "AR-S": "Santa Fe",
  "AR-G": "Santiago del Estero",
  "AR-V": "Tierra del Fuego",
  "AR-T": "Tucumán"
};

const ARGENTINA_CITIES_MAP: Record<string, Array<{ code: string; name: string }>> = {
  "AR-C": [
    { code: "CABA-CENTRO", name: "Centro / Microcentro" },
    { code: "CABA-PALERMO", name: "Palermo" },
    { code: "CABA-BELGRANO", name: "Belgrano / Núñez" },
    { code: "CABA-CABALLITO", name: "Caballito / Almagro" },
    { code: "CABA-FLORES", name: "Flores / Floresta" },
    { code: "CABA-SUR", name: "Barracas / La Boca" },
    { code: "CABA-VILLA-URQUIZA", name: "Villa Urquiza / Devoto" },
    { code: "CABA-OTRA", name: "Otros Barrios CABA" }
  ],
  "AR-B": [
    { code: "BA-LA-PLATA", name: "La Plata" },
    { code: "BA-MAR-DEL-PLATA", name: "Mar del Plata" },
    { code: "BA-BAHIA-BLANCA", name: "Bahía Blanca" },
    { code: "BA-TANDIL", name: "Tandil" },
    { code: "BA-SAN-ISIDRO", name: "San Isidro / V. López" },
    { code: "BA-VICENTE-LOPEZ", name: "Vicente López" },
    { code: "BA-SAN-MARTIN", name: "General San Martín" },
    { code: "BA-TIGRE", name: "Tigre" },
    { code: "BA-PILAR", name: "Pilar" },
    { code: "BA-QUILMES", name: "Quilmes" },
    { code: "BA-LANUS", name: "Lanús" },
    { code: "BA-LOMAS", name: "Lomas de Zamora" },
    { code: "BA-AVELLANEDA", name: "Avellaneda" },
    { code: "BA-MORON", name: "Morón" },
    { code: "BA-LA-MATANZA", name: "La Matanza" },
    { code: "BA-SAN-MIGUEL", name: "San Miguel" },
    { code: "BA-MERLO", name: "Merlo" },
    { code: "BA-MORENO", name: "Moreno" },
    { code: "BA-PERGAMINO", name: "Pergamino" },
    { code: "BA-OLAVARRIA", name: "Olavarría" },
    { code: "BA-JUNIN", name: "Junín" },
    { code: "BA-OTRA", name: "Otra localidad de Buenos Aires" }
  ],
  "AR-D": [
    { code: "SL-CAPITAL", name: "San Luis Capital" },
    { code: "SL-VILLA-MERCEDES", name: "Villa Mercedes" },
    { code: "SL-MERLO", name: "Villa de Merlo" },
    { code: "SL-LA-PUNTA", name: "La Punta" },
    { code: "SL-JUANA-KOSLAY", name: "Juana Koslay" },
    { code: "SL-POTRERO", name: "Potrero de los Funes" },
    { code: "SL-QUINES", name: "Quines" },
    { code: "SL-SANTA-ROSA", name: "Santa Rosa del Conlara" },
    { code: "SL-OTRA", name: "Otra localidad de San Luis" }
  ],
  "AR-X": [
    { code: "CBA-CAPITAL", name: "Córdoba Capital" },
    { code: "CBA-RIO-CUARTO", name: "Río Cuarto" },
    { code: "CBA-VILLA-MARIA", name: "Villa María" },
    { code: "CBA-CARLOS-PAZ", name: "Villa Carlos Paz" },
    { code: "CBA-SAN-FRANCISCO", name: "San Francisco" },
    { code: "CBA-ALTA-GRACIA", name: "Alta Gracia" },
    { code: "CBA-RIO-TERCERO", name: "Río Tercero" },
    { code: "CBA-BELL-VILLE", name: "Bell Ville" },
    { code: "CBA-VILLA-ALLENDE", name: "Villa Allende" },
    { code: "CBA-OTRA", name: "Otra localidad de Córdoba" }
  ],
  "AR-S": [
    { code: "SF-ROSARIO", name: "Rosario" },
    { code: "SF-SANTA-FE", name: "Santa Fe Capital" },
    { code: "SF-RAFAELA", name: "Rafaela" },
    { code: "SF-VENADO-TUERTO", name: "Venado Tuerto" },
    { code: "SF-RECONQUISTA", name: "Reconquista" },
    { code: "SF-SANTO-TOME", name: "Santo Tomé" },
    { code: "SF-VILLA-GOB-GALVEZ", name: "Villa Gobernador Gálvez" },
    { code: "SF-ESPERANZA", name: "Esperanza" },
    { code: "SF-OTRA", name: "Otra localidad de Santa Fe" }
  ],
  "AR-M": [
    { code: "MDZ-CAPITAL", name: "Mendoza Capital" },
    { code: "MDZ-GUAYMALLEN", name: "Guaymallén" },
    { code: "MDZ-GODOY-CRUZ", name: "Godoy Cruz" },
    { code: "MDZ-LAS-HERAS", name: "Las Heras" },
    { code: "MDZ-SAN-RAFAEL", name: "San Rafael" },
    { code: "MDZ-MAIPU", name: "Maipú" },
    { code: "MDZ-LUJAN", name: "Luján de Cuyo" },
    { code: "MDZ-SAN-MARTIN", name: "San Martín" },
    { code: "MDZ-OTRA", name: "Otra localidad de Mendoza" }
  ],
  "AR-J": [
    { code: "SJ-CAPITAL", name: "San Juan Capital" },
    { code: "SJ-RAWSON", name: "Rawson" },
    { code: "SJ-RIVADAVIA", name: "Rivadavia" },
    { code: "SJ-CHIMBAS", name: "Chimbas" },
    { code: "SJ-SANTA-LUCIA", name: "Santa Lucía" },
    { code: "SJ-CAUCETE", name: "Caucete" },
    { code: "SJ-POCITO", name: "Pocito" },
    { code: "SJ-JACHAL", name: "Jáchal" },
    { code: "SJ-OTRA", name: "Otra localidad de San Juan" }
  ],
  "AR-T": [
    { code: "TUC-CAPITAL", name: "San Miguel de Tucumán" },
    { code: "TUC-BANDA-RIO-SALI", name: "Banda del Río Salí" },
    { code: "TUC-YERBA-BUENA", name: "Yerba Buena" },
    { code: "TUC-CONCEPCION", name: "Concepción" },
    { code: "TUC-TAFI-VIEJO", name: "Tafí Viejo" },
    { code: "TUC-AGUILARES", name: "Aguilares" },
    { code: "TUC-OTRA", name: "Otra localidad de Tucumán" }
  ],
  "AR-E": [
    { code: "ER-PARANA", name: "Paraná" },
    { code: "ER-CONCORDIA", name: "Concordia" },
    { code: "ER-GUALEGUAYCHU", name: "Gualeguaychú" },
    { code: "ER-CONCEPCION-URUGUAY", name: "Concepción del Uruguay" },
    { code: "ER-GUALEGUAY", name: "Gualeguay" },
    { code: "ER-VILLAGUAY", name: "Villaguay" },
    { code: "ER-CHAJARI", name: "Chajarí" },
    { code: "ER-OTRA", name: "Otra localidad de Entre Ríos" }
  ],
  "AR-A": [
    { code: "SLA-CAPITAL", name: "Salta Capital" },
    { code: "SLA-ORAN", name: "San Ramón de la Nueva Orán" },
    { code: "SLA-TARTAGAL", name: "Tartagal" },
    { code: "SLA-GRAL-GUEMES", name: "General Güemes" },
    { code: "SLA-METAN", name: "San José de Metán" },
    { code: "SLA-ROSARIO-LERMA", name: "Rosario de Lerma" },
    { code: "SLA-OTRA", name: "Otra localidad de Salta" }
  ]
};

function normalizeGeoStr(str: unknown): string {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function getCanonicalCitiesForProvince(provCode: string): Array<{ code: string; name: string }> {
  if (ARGENTINA_CITIES_MAP[provCode]) {
    return ARGENTINA_CITIES_MAP[provCode];
  }
  const provName = ARGENTINA_PROVINCE_MAP[provCode];
  if (!provName) return [];
  return [
    { code: `${provCode}-CAPITAL`, name: `${provName} Capital` },
    { code: `${provCode}-OTRA`, name: `Otra localidad de ${provName}` }
  ];
}

export function validateAndCanonicalizeLocation(input: Record<string, unknown>): {
  provided: boolean;
  valid: boolean;
  location: OfficialLocation | null;
  reason?: string;
} {
  const rawProvCode = typeof input?.provinceCode === "string" ? input.provinceCode.trim().toUpperCase() : "";
  const rawProvName = typeof input?.provinceName === "string" ? input.provinceName.trim() : "";
  const rawCityCode = typeof input?.cityCode === "string" ? input.cityCode.trim().toUpperCase() : "";
  const rawCityName = typeof input?.cityName === "string"
    ? input.cityName.trim()
    : (typeof input?.city === "string" ? input.city.trim() : "");

  if (!rawProvCode && !rawCityCode && !rawProvName && !rawCityName) {
    return { provided: false, valid: false, location: null, reason: "NOT_PROVIDED" };
  }

  const canonicalProvName = ARGENTINA_PROVINCE_MAP[rawProvCode];
  if (!rawProvCode || !canonicalProvName) {
    return { provided: true, valid: false, location: null, reason: "INVALID_PROVINCE_CODE" };
  }

  // Si se envió provinceName explícito, exigir coherencia con provinceCode
  if (rawProvName) {
    const nSent = normalizeGeoStr(rawProvName);
    const nCanon = normalizeGeoStr(canonicalProvName);
    const cabaAlias = rawProvCode === "AR-C" && (nSent === "caba" || nSent === "capital federal");
    if (nSent !== nCanon && !cabaAlias) {
      return { provided: true, valid: false, location: null, reason: "PROVINCE_NAME_MISMATCH" };
    }
  }

  const allowedCities = getCanonicalCitiesForProvince(rawProvCode);
  let matchedCity: { code: string; name: string } | undefined;

  if (rawCityCode) {
    matchedCity = allowedCities.find(c => c.code.toUpperCase() === rawCityCode);
    if (!matchedCity) {
      return { provided: true, valid: false, location: null, reason: "CITY_NOT_IN_PROVINCE" };
    }
  } else if (rawCityName) {
    const nCity = normalizeGeoStr(rawCityName);
    matchedCity = allowedCities.find(c => normalizeGeoStr(c.name) === nCity);
    if (!matchedCity) {
      return { provided: true, valid: false, location: null, reason: "INVALID_CITY_NAME" };
    }
  } else {
    return { provided: true, valid: false, location: null, reason: "MISSING_CITY" };
  }

  if (rawCityName) {
    const nSentCity = normalizeGeoStr(rawCityName);
    const nCanonCity = normalizeGeoStr(matchedCity.name);
    if (nSentCity !== nCanonCity) {
      return { provided: true, valid: false, location: null, reason: "CITY_NAME_MISMATCH" };
    }
  }

  return {
    provided: true,
    valid: true,
    location: {
      provinceCode: rawProvCode,
      provinceName: canonicalProvName,
      cityCode: matchedCity.code,
      cityName: matchedCity.name
    }
  };
}

export function buildOfficialLocationFromRow(row: Record<string, any> | null | undefined): OfficialLocation | null {
  if (!row) return null;
  const provCode = typeof row.province_code === "string" ? row.province_code.trim().toUpperCase() : "";
  const cityCode = typeof row.city_code === "string" ? row.city_code.trim().toUpperCase() : "";
  if (!provCode || !cityCode) return null;

  const canonicalProvName = ARGENTINA_PROVINCE_MAP[provCode];
  if (!canonicalProvName) return null;
  const allowedCities = getCanonicalCitiesForProvince(provCode);
  const matchedCity = allowedCities.find(c => c.code.toUpperCase() === cityCode);

  return {
    provinceCode: provCode,
    provinceName: canonicalProvName,
    cityCode: matchedCity ? matchedCity.code : cityCode,
    cityName: matchedCity ? matchedCity.name : (typeof row.city_name === "string" && row.city_name.trim() ? row.city_name.trim() : (typeof row.city === "string" && row.city.trim() ? row.city.trim() : cityCode))
  };
}

function extractB2BMetaFromDescription(description: unknown): Record<string, any> {
  if (!description || typeof description !== "string") return {};
  const match = description.match(/<!--B2B_META:(.*?)-->/);
  if (!match || !match[1]) return {};
  try {
    const parsed = JSON.parse(match[1]);
    return (parsed && typeof parsed === "object") ? parsed : {};
  } catch {
    return {};
  }
}

export function isCampaignActiveNow(campaign: Record<string, any>, nowMs = Date.now()): boolean {
  if (!campaign) return false;
  if (campaign.deleted === true || campaign.status === "deleted") return false;
  const st = String(campaign.status || "active").toLowerCase();
  if (st !== "active" && st !== "activa") return false;

  const meta = extractB2BMetaFromDescription(campaign.description);
  const start = (meta.startDate !== undefined && meta.startDate !== null && meta.startDate !== "") ? meta.startDate : (campaign.start_date || campaign.startDate || null);
  const end = (meta.endDate !== undefined && meta.endDate !== null && meta.endDate !== "") ? meta.endDate : (campaign.end_date || campaign.endDate || null);

  if (start) {
    const sStr = String(start).trim();
    const startMs = /^\d{4}-\d{2}-\d{2}$/.test(sStr)
      ? Date.parse(`${sStr}T00:00:00-03:00`)
      : Date.parse(sStr);
    if (!Number.isNaN(startMs) && startMs > nowMs + 60_000) {
      return false; // Programada futura
    }
  }

  if (end) {
    const eStr = String(end).trim();
    const endMs = /^\d{4}-\d{2}-\d{2}$/.test(eStr)
      ? Date.parse(`${eStr}T23:59:59.999-03:00`)
      : Date.parse(eStr);
    if (!Number.isNaN(endMs) && endMs < nowMs) {
      return false; // Vencida
    }
  }

  return true;
}

export function isCampaignGeographicallyEligible(
  campaign: Record<string, any>,
  officialLocation: OfficialLocation | null
): boolean {
  if (!campaign) return false;
  const desc = typeof campaign.description === "string" ? campaign.description : "";
  const meta = extractB2BMetaFromDescription(desc);

  let targetProvinces: unknown = campaign.target_provinces || campaign.targetProvinces || meta.targetProvinces;
  const targetCities: unknown = campaign.target_cities || campaign.targetCities || meta.targetCities;

  // Inferencia histórica equivalente a src/utils/b2bUtils.js
  if (!targetProvinces || (Array.isArray(targetProvinces) && targetProvinces.length === 0)) {
    const sup = String(campaign.supplier_name || campaign.supplierName || "").toLowerCase();
    const descLower = desc.toLowerCase();
    const phone = String(campaign.whatsapp_number || campaign.whatsappNumber || "").replace(/\D/g, "");

    if (sup.includes("san luis") || descLower.includes("san luis") || phone.startsWith("549266") || phone.startsWith("266")) {
      targetProvinces = ["AR-D"];
    } else if (sup.includes("córdoba") || sup.includes("cordoba") || descLower.includes("córdoba") || descLower.includes("cordoba") || phone.startsWith("549351") || phone.startsWith("351") || phone.startsWith("549358")) {
      targetProvinces = ["AR-X"];
    }
  }

  // Nacional ('ALL' o sin restricción geográfica): elegible para todo comercio
  if (!targetProvinces || !Array.isArray(targetProvinces) || targetProvinces.length === 0 || targetProvinces.some(tp => normalizeGeoStr(tp) === "all")) {
    return true;
  }

  // Si la campaña es regional/local y el comercio aún no tiene ubicación oficial, no entregar campañas de otra zona
  if (!officialLocation || !officialLocation.provinceCode) {
    return false;
  }

  const provCode = normalizeGeoStr(officialLocation.provinceCode);
  const provName = normalizeGeoStr(officialLocation.provinceName);

  const matchesProvince = targetProvinces.some(tp => {
    const normTp = normalizeGeoStr(tp);
    return normTp === "all" || normTp === provCode || (provName && normTp === provName);
  });

  if (!matchesProvince) {
    return false;
  }

  // Segmentación por localidad / múltiples ciudades
  if (Array.isArray(targetCities) && targetCities.length > 0 && !targetCities.some(tc => normalizeGeoStr(tc) === "all")) {
    const cityCode = normalizeGeoStr(officialLocation.cityCode);
    const cityName = normalizeGeoStr(officialLocation.cityName);

    const matchesCity = targetCities.some(tc => {
      const normTc = normalizeGeoStr(tc);
      if (!normTc || normTc === "all") return true;
      return (cityCode && normTc === cityCode) || (cityName && normTc === cityName);
    });

    if (!matchesCity) {
      return false;
    }
  }

  return true;
}

async function sha256Hex(str: string): Promise<string> {
  const buffer = new TextEncoder().encode(str);
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return Array.from(new Uint8Array(digest))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("");
}

const BASIC_PUBLIC_KEY_JWK = {
  crv: "Ed25519",
  x: "E8DDN-xpkQijtwuNNIA_W9FzXhZQFqjBUDo9PSffCmc",
  kty: "OKP"
};

async function verifyBasicLicenseToken(token: string, expectedInstallationId: string): Promise<{ valid: boolean; error?: string; payload?: any }> {
  try {
    if (!token || typeof token !== "string" || !token.includes(".")) {
      return { valid: false, error: "Formato de certificado inválido" };
    }
    const [b64Payload, b64Signature] = token.split(".");
    if (!b64Payload || !b64Signature) {
      return { valid: false, error: "Token de activación incompleto" };
    }

    const payloadStr = atob(b64Payload);
    const payloadBytes = new TextEncoder().encode(payloadStr);

    const binarySig = atob(b64Signature);
    const sigBytes = new Uint8Array(binarySig.length);
    for (let i = 0; i < binarySig.length; i++) {
      sigBytes[i] = binarySig.charCodeAt(i);
    }

    const payload = JSON.parse(payloadStr);
    if (payload.version !== 1) return { valid: false, error: "Versión de licencia no soportada" };
    if (payload.type !== "initial_activation") return { valid: false, error: "Tipo de certificado inválido" };
    if (payload.plan !== "Básico") return { valid: false, error: "Plan de licencia no autorizado" };
    if (payload.installationId !== expectedInstallationId) {
      return { valid: false, error: "El certificado no corresponde a este installationId" };
    }

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      BASIC_PUBLIC_KEY_JWK,
      { name: "Ed25519" },
      false,
      ["verify"]
    );

    const isValid = await crypto.subtle.verify(
      { name: "Ed25519" },
      cryptoKey,
      sigBytes,
      payloadBytes
    );

    if (!isValid) {
      return { valid: false, error: "Firma digital del certificado inválida" };
    }

    return { valid: true, payload };
  } catch (err: any) {
    return { valid: false, error: err.message || "Error al verificar certificado" };
  }
}

export async function handleTerminalSyncRequest(
  req: Request,
  deps?: {
    adminClient?: any;
    envGet?: (k: string) => string | undefined;
  }
): Promise<Response> {
  // Manejo de CORS preflight
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  const url = new URL(req.url);
  const pathname = url.pathname.replace(/\/+$/, "");
  const action = pathname.split("/").pop() || "";

  const envGet = deps?.envGet || ((k: string) => (typeof Deno !== "undefined" ? Deno.env.get(k) : undefined));
  const adminClient = deps?.adminClient || createClient(
    envGet("SUPABASE_URL") ?? "",
    envGet("SUPABASE_SERVICE_ROLE_KEY") ?? ""
  );

  try {
    // -------------------------------------------------------------------------
    // RUTA: /issue-ticket (Emisión de Enrollment Ticket - Autoridad Admin Estricta)
    // -------------------------------------------------------------------------
    if (action === "issue-ticket" && req.method === "POST") {
      const authHeader = req.headers.get("authorization") || "";
      const jwt = authHeader.replace(/^Bearer\s+/i, "");
      
      if (!jwt) {
        return new Response(JSON.stringify({ 
          success: false, 
          error: "No autenticado: falta encabezado Authorization Bearer" 
        }), {
          status: 401,
          headers: corsHeaders
        });
      }

      // 1. Validar autenticidad del JWT con Supabase Auth
      const { data: { user }, error: userError } = await adminClient.auth.getUser(jwt);
      if (userError || !user) {
        return new Response(JSON.stringify({ 
          success: false, 
          error: "No autenticado: token JWT inválido o expirado" 
        }), {
          status: 401,
          headers: corsHeaders
        });
      }

      // 2. REGLA CRÍTICA: Validar privilegios de administrador real (admin_users)
      // Un usuario 'authenticated' común NO tiene permiso para emitir tickets
      const { data: adminRecord, error: adminQueryErr } = await adminClient
        .from("admin_users")
        .select("user_id, is_active")
        .eq("user_id", user.id)
        .eq("is_active", true)
        .maybeSingle();

      if (adminQueryErr || !adminRecord) {
        return new Response(JSON.stringify({
          success: false,
          error: "Acceso denegado: el usuario autenticado no posee privilegios administrativos autorizados"
        }), {
          status: 403,
          headers: corsHeaders
        });
      }

      const body = await req.json().catch(() => ({}));
      const targetInstallationId = String(body.installationId || "").trim();

      if (!targetInstallationId || targetInstallationId.length < 3) {
        return new Response(JSON.stringify({ success: false, error: "installationId inválido" }), {
          status: 400,
          headers: corsHeaders
        });
      }

      // 3. PROBLEMA B (Fase 0.2.1b): Validar pre-provisión del comercio en merchants
      const { data: merchantRecord, error: merchantErr } = await adminClient
        .from("merchants")
        .select("id, commerce_id, name")
        .eq("id", targetInstallationId)
        .maybeSingle();

      if (merchantErr || !merchantRecord) {
        return new Response(JSON.stringify({
          success: false,
          code: "MERCHANT_NOT_PROVISIONED",
          error: "MERCHANT_NOT_PROVISIONED: El comercio asociado a este installationId no ha sido provisionado administrativamente"
        }), {
          status: 422,
          headers: corsHeaders
        });
      }

      // 4. PROBLEMA A (Fase 0.2.1b): Comprobar si ya existe una identidad previa en terminal_identities
      const { data: existingIdentity } = await adminClient
        .from("terminal_identities")
        .select("installation_id, status")
        .eq("installation_id", targetInstallationId)
        .maybeSingle();

      if (existingIdentity) {
        if (existingIdentity.status === "active") {
          return new Response(JSON.stringify({
            success: false,
            code: "ALREADY_ENROLLED",
            error: "La terminal ya se encuentra enrolada con credencial activa"
          }), {
            status: 409,
            headers: corsHeaders
          });
        } else if (existingIdentity.status === "revoked") {
          // Fase 0.2.1c: Permitir emisión de ticket a terminal revocada si es solicitado por admin verificado
          // La emisión del ticket por el admin constituye la autorización explícita para el re-enrolamiento.
        } else {
          // suspended u otro estado: no emitir ticket de enrolamiento normal
          return new Response(JSON.stringify({
            success: false,
            code: "REENROLL_REQUIRES_ADMIN_RESET",
            error: `La terminal se encuentra en estado '${existingIdentity.status}'. El re-enrolamiento requiere revocación administrativa previa.`
          }), {
            status: 409,
            headers: corsHeaders
          });
        }
      }

      // 5. PROBLEMA B: Derivar commerce_id y store_name exclusivamente server-side desde merchants
      // (body.commerceId y body.storeName son COMPLETAMENTE ignorados para evitar asociación cruzada)
      const derivedCommerceId = merchantRecord.commerce_id || targetInstallationId;
      const derivedStoreName = merchantRecord.name || null;

      // 6. REGLA DE TICKET PENDING ÚNICO (Fase 0.2.1b - Ajuste Final):
      // Comprobar si existe algún ticket en estado 'pending' para esta instalación
      const nowIso = new Date().toISOString();
      const { data: pendingTickets } = await adminClient
        .from("terminal_enrollment_tickets")
        .select("ticket_hash, expires_at")
        .eq("installation_id", targetInstallationId)
        .eq("status", "pending");

      if (pendingTickets && pendingTickets.length > 0) {
        for (const pt of pendingTickets) {
          if (pt.expires_at > nowIso) {
            // Existe un ticket pending válido y vigente: rechazar con 409
            return new Response(JSON.stringify({
              success: false,
              code: "ENROLLMENT_TICKET_ALREADY_PENDING",
              error: "Ya existe un ticket de enrolamiento pendiente y vigente para esta terminal"
            }), {
              status: 409,
              headers: corsHeaders
            });
          } else {
            // Ticket pending pero expirado: transicionar server-side a 'expired' (sin borrar historial)
            await adminClient
              .from("terminal_enrollment_tickets")
              .update({ status: "expired" })
              .eq("ticket_hash", pt.ticket_hash);
          }
        }
      }

      // 7. Generar ticket criptográfico de 256 bits de un solo uso
      const rawTicket = "spx_ticket_" + crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
      const ticketHash = await sha256Hex(rawTicket);
      // Duración unificada estricta server-side: 30 minutos exactos
      const expiresAt = new Date(Date.now() + 30 * 60 * 1000).toISOString();

      const { error: insertTicketError } = await adminClient
        .from("terminal_enrollment_tickets")
        .insert({
          ticket_hash: ticketHash,
          installation_id: targetInstallationId,
          commerce_id: derivedCommerceId,
          store_name: derivedStoreName,
          expires_at: expiresAt,
          status: "pending",
          created_by: user.email || user.id
        });

      if (insertTicketError) {
        // Detección de colisión concurrente por constraint de base de datos (UNIQUE idx_terminal_enrollment_tickets_single_pending)
        if (
          insertTicketError.code === "23505" ||
          (insertTicketError.message && insertTicketError.message.includes("idx_terminal_enrollment_tickets_single_pending"))
        ) {
          return new Response(JSON.stringify({
            success: false,
            code: "ENROLLMENT_TICKET_ALREADY_PENDING",
            error: "Ya existe un ticket de enrolamiento pendiente para esta terminal"
          }), {
            status: 409,
            headers: corsHeaders
          });
        }

        return new Response(JSON.stringify({ success: false, error: "Error al registrar ticket de enrolamiento" }), {
          status: 500,
          headers: corsHeaders
        });
      }

      return new Response(JSON.stringify({
        success: true,
        enrollmentTicket: rawTicket,
        installationId: targetInstallationId,
        expiresAt
      }), {
        status: 200,
        headers: corsHeaders
      });
    }

    // -------------------------------------------------------------------------
    // RUTA: /revoke (Revocación Administrativa de Terminal - Fase 0.2.1c)
    // -------------------------------------------------------------------------
    if (action === "revoke" && req.method === "POST") {
      const authHeader = req.headers.get("authorization") || "";
      const jwt = authHeader.replace(/^Bearer\s+/i, "");

      if (!jwt) {
        return new Response(JSON.stringify({
          success: false,
          error: "No autenticado: falta encabezado Authorization Bearer"
        }), {
          status: 401,
          headers: corsHeaders
        });
      }

      // 1. Validar autenticidad del JWT con Supabase Auth
      const { data: { user }, error: userError } = await adminClient.auth.getUser(jwt);
      if (userError || !user) {
        return new Response(JSON.stringify({
          success: false,
          error: "Sesión inválida o expirada"
        }), {
          status: 401,
          headers: corsHeaders
        });
      }

      // 2. Validar privilegios de administrador real (admin_users)
      const { data: adminRecord, error: adminQueryErr } = await adminClient
        .from("admin_users")
        .select("user_id, is_active")
        .eq("user_id", user.id)
        .eq("is_active", true)
        .maybeSingle();

      if (adminQueryErr || !adminRecord) {
        return new Response(JSON.stringify({
          success: false,
          error: "Acceso denegado: el usuario autenticado no posee privilegios administrativos autorizados"
        }), {
          status: 403,
          headers: corsHeaders
        });
      }

      const body = await req.json().catch(() => ({}));
      const targetInstallationId = String(body.installationId || "").trim();
      const reason = String(body.reason || "Revocación administrativa por pérdida de credencial").trim().slice(0, 255);

      if (!targetInstallationId || targetInstallationId.length < 3) {
        return new Response(JSON.stringify({ success: false, error: "installationId inválido" }), {
          status: 400,
          headers: corsHeaders
        });
      }

      // 3. Verificar que la terminal existe en terminal_identities
      const { data: targetIdentity, error: identityErr } = await adminClient
        .from("terminal_identities")
        .select("installation_id, commerce_id, status")
        .eq("installation_id", targetInstallationId)
        .maybeSingle();

      if (identityErr || !targetIdentity) {
        return new Response(JSON.stringify({
          success: false,
          code: "TERMINAL_NOT_FOUND",
          error: "La terminal indicada no existe en terminal_identities"
        }), {
          status: 404,
          headers: corsHeaders
        });
      }

      const nowIso = new Date().toISOString();

      // 4. Actualizar a 'revoked' con timestamps y motivos de auditoría (sin borrar la fila)
      const { error: updateErr } = await adminClient
        .from("terminal_identities")
        .update({
          status: "revoked",
          revoked_at: nowIso,
          revocation_reason: reason
        })
        .eq("installation_id", targetInstallationId);

      if (updateErr) {
        return new Response(JSON.stringify({
          success: false,
          error: "Error al revocar la terminal en base de datos"
        }), {
          status: 500,
          headers: corsHeaders
        });
      }

      // 5. Invalidar cualquier ticket pending anterior de esta instalación para evitar carreras
      await adminClient
        .from("terminal_enrollment_tickets")
        .update({ status: "expired" })
        .eq("installation_id", targetInstallationId)
        .eq("status", "pending");

      return new Response(JSON.stringify({
        success: true,
        installationId: targetInstallationId,
        status: "revoked",
        revokedAt: nowIso,
        revocationReason: reason
      }), {
        status: 200,
        headers: corsHeaders
      });
    }

    // -------------------------------------------------------------------------
    // RUTA: /enroll (Enrolamiento Seguro: Consumo Atómico Transaccional con RPC)
    // -------------------------------------------------------------------------
    if (action === "enroll" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const installationId = String(body.installationId || "").trim();
      const enrollmentTicket = String(body.enrollmentTicket || "").trim();

      // REGLA CRÍTICA: installationId no es secreto; exige obligatoriamente enrollmentTicket
      if (!installationId || !enrollmentTicket) {
        return new Response(JSON.stringify({ 
          success: false, 
          error: "Autenticación requerida: se requiere installationId y enrollmentTicket válido para enrolar" 
        }), {
          status: 401,
          headers: corsHeaders
        });
      }

      const ticketHash = await sha256Hex(enrollmentTicket);
      // Generar token de terminal criptográfico de alta entropía (256 bits)
      const rawToken = "spx_term_" + crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
      const tokenHash = await sha256Hex(rawToken);

      // Consumo y Enrolamiento Atómico Transaccional vía PostgreSQL RPC
      // No confía en body.commerceId ni body.storeName. No auto-crea merchants. No reactiva terminales revocadas/suspendidas.
      const { data: enrollResult, error: rpcError } = await adminClient
        .rpc("enroll_terminal_with_ticket", {
          p_ticket_hash: ticketHash,
          p_installation_id: installationId,
          p_token_hash: tokenHash
        });

      if (rpcError) {
        return new Response(JSON.stringify({ success: false, error: "Error en procedimiento de enrolamiento" }), {
          status: 500,
          headers: corsHeaders
        });
      }

      if (!enrollResult || !enrollResult.success) {
        const statusCode = (enrollResult?.code === "ALREADY_ENROLLED" || enrollResult?.code === "REENROLL_REQUIRES_ADMIN_RESET") ? 409
                         : enrollResult?.code === "MERCHANT_NOT_PROVISIONED" ? 422
                         : 403;

        return new Response(JSON.stringify({
          success: false,
          code: enrollResult?.code || "ENROLL_FAILED",
          error: enrollResult?.error || "No se pudo enrolar la terminal"
        }), {
          status: statusCode,
          headers: corsHeaders
        });
      }

      return new Response(JSON.stringify({
        success: true,
        terminalToken: rawToken,
        installationId: enrollResult.installation_id,
        commerceId: enrollResult.commerce_id
      }), {
        status: 200,
        headers: corsHeaders
      });
    }

    // -------------------------------------------------------------------------
    // RUTA: /enroll-license (Enrolamiento Seguro para Terminales con Licencia Básica)
    // -------------------------------------------------------------------------
    if (action === "enroll-license" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const installationId = String(body.installationId || "").trim();
      const licenseToken = String(body.licenseToken || "").trim();
      const rawMerchantData = (body.merchantData && typeof body.merchantData === "object" && !Array.isArray(body.merchantData))
        ? body.merchantData as Record<string, unknown>
        : {};
      // Defensa en profundidad: /enroll-license nunca debe transportar ni alterar ubicación oficial
      const merchantData: Record<string, unknown> = {
        storeName: rawMerchantData.storeName ?? rawMerchantData.name ?? undefined,
        address: rawMerchantData.address ?? undefined,
        phone: rawMerchantData.phone ?? undefined,
        installer: rawMerchantData.installer ?? undefined,
        appVersion: rawMerchantData.appVersion ?? undefined
      };

      if (!installationId || !licenseToken) {
        return new Response(JSON.stringify({
          success: false,
          error: "Autenticación requerida: se requiere installationId y licenseToken válido para enrolar"
        }), {
          status: 401,
          headers: corsHeaders
        });
      }

      // 1. Validar criptográficamente el certificado Ed25519
      const certCheck = await verifyBasicLicenseToken(licenseToken, installationId);
      if (!certCheck.valid) {
        console.warn(`[ENROLL LICENSE] Rechazado para ${installationId}: ${certCheck.error}`);
        return new Response(JSON.stringify({
          success: false,
          code: "INVALID_CERTIFICATE",
          error: certCheck.error || "Certificado digital inválido o alterado"
        }), {
          status: 401,
          headers: corsHeaders
        });
      }

      // 2. Generar credencial de terminal segura (256 bits) y su hash SHA-256
      const rawToken = "spx_term_" + crypto.randomUUID().replace(/-/g, "") + crypto.randomUUID().replace(/-/g, "");
      const tokenHash = await sha256Hex(rawToken);
      const nowIso = new Date().toISOString();

      // 3. ENROLAMIENTO ATÓMICO EXCLUSIVO MEDIANTE RPC (PostgreSQL Lock FOR UPDATE)
      // p_allow_rotation = false: un certificado de licencia por sí solo SOLO permite el primer enrolamiento.
      // Si la terminal ya está activa, se rechaza con 409 ALREADY_ENROLLED para impedir rotación no autorizada.
      const { data: rpcResult, error: rpcError } = await adminClient.rpc("enroll_terminal_with_license", {
        p_installation_id: installationId,
        p_token_hash: tokenHash,
        p_merchant_data: merchantData,
        p_allow_rotation: false
      });

      if (rpcError) {
        console.error(`[ENROLL LICENSE RPC ERROR] para ${installationId}:`, rpcError);
        // Regla de Oro: NO ejecutar fallbacks de escritura no atómicos que puedan vulnerar la revocación o la concurrencia.
        // Se responde con error controlado 503. El POS continúa operando offline sin perder ventas ni licencias.
        return new Response(JSON.stringify({
          success: false,
          code: "RPC_UNAVAILABLE",
          error: "Servicio de enrolamiento transaccional no disponible en el servidor. Reintente más tarde."
        }), {
          status: 503,
          headers: corsHeaders
        });
      }

      if (!rpcResult || !rpcResult.success) {
        const status = rpcResult?.code === "TERMINAL_REVOKED" ? 403
                     : rpcResult?.code === "ALREADY_ENROLLED" ? 409
                     : 400;
        return new Response(JSON.stringify({
          success: false,
          code: rpcResult?.code || "ENROLL_FAILED",
          error: rpcResult?.error || "No se pudo enrolar la terminal"
        }), {
          status,
          headers: corsHeaders
        });
      }

      console.log(`[ENROLL LICENSE SUCCESS] Terminal enrolada exitosamente con licencia: ${installationId}`);

      const { data: enrolledMerchant } = await adminClient
        .from("merchants")
        .select("province_code, province_name, city_code, city_name, city")
        .eq("id", installationId)
        .maybeSingle();

      const officialLocation = buildOfficialLocationFromRow(enrolledMerchant);

      return new Response(JSON.stringify({
        success: true,
        terminalToken: rawToken,
        installationId,
        officialLocation,
        serverTimeMs: Date.now()
      }), {
        status: 200,
        headers: corsHeaders
      });
    }

    // -------------------------------------------------------------------------
    // AUTENTICACIÓN GENERAL PARA RUTAS OPERATIVAS (Heartbeat, Register, Events)
    // -------------------------------------------------------------------------
    const termId = req.headers.get("x-terminal-id")?.trim();
    const termToken = req.headers.get("x-terminal-token")?.trim();

    if (!termId || !termToken) {
      return new Response(JSON.stringify({ success: false, error: "Autenticación requerida: faltan encabezados de terminal" }), {
        status: 401,
        headers: corsHeaders
      });
    }

    const tokenHash = await sha256Hex(termToken);
    const { data: identity, error: authError } = await adminClient
      .from("terminal_identities")
      .select("installation_id, status")
      .eq("installation_id", termId)
      .eq("token_hash", tokenHash)
      .eq("status", "active")
      .maybeSingle();

    if (authError || !identity) {
      return new Response(JSON.stringify({ success: false, error: "Credencial de terminal inválida o revocada" }), {
        status: 401,
        headers: corsHeaders
      });
    }

    // Actualizar last_used_at en background
    adminClient
      .from("terminal_identities")
      .update({ last_used_at: new Date().toISOString() })
      .eq("installation_id", termId)
      .then(() => {});

    // -------------------------------------------------------------------------
    // RUTA: /campaigns (Entrega de Campañas B2B con Filtrado Geográfico Oficial y Cupos)
    // -------------------------------------------------------------------------
    if (action === "campaigns" && req.method === "GET") {
      // 0. Consultar ubicación oficial autorizada del comercio autenticado en Supabase
      // REGLA CRÍTICA: Jamás confiar en query params ni headers del cliente para segmentación geográfica.
      const { data: merchantRow, error: merchErr } = await adminClient
        .from("merchants")
        .select("province_code, province_name, city_code, city_name, city")
        .eq("id", termId)
        .maybeSingle();

      if (merchErr) {
        console.error("[terminal-sync] Error al consultar ubicación oficial del comercio:", merchErr);
        return new Response(JSON.stringify({ success: false, error: "Error al verificar ubicación oficial del comercio" }), {
          status: 500,
          headers: corsHeaders
        });
      }

      const officialLocation = buildOfficialLocationFromRow(merchantRow);

      // 1. Consultar campañas activas (mismo criterio base status = 'active' que la política RLS anon)
      const { data: allCampaigns, error: campErr } = await adminClient
        .from("campaigns")
        .select("id, title, description, category, type, supplier_name, price, regular_price, unit_price, badge_text, image_url, logo_url, cta_text, whatsapp_number, whatsapp_message, status, priority, daily_limit, is_daily_limit_enabled, total_limit, is_total_limit_enabled, start_date, end_date, created_at")
        .eq("status", "active");

      if (campErr || !allCampaigns) {
        console.error("[terminal-sync] Error al consultar campañas:", campErr);
        return new Response(JSON.stringify({ success: false, error: "Error al consultar campañas" }), {
          status: 500,
          headers: corsHeaders
        });
      }

      const hasAnyLimit = (c: any) => Boolean(c.is_daily_limit_enabled) || Boolean(c.is_total_limit_enabled);

      // 2. Consultar vista centralizada v_campaign_daily_quotas mediante service_role
      // (evalúa tanto cupo diario AR como cupo total acumulado en is_quota_exhausted)
      const { data: quotas, error: quotaErr } = await adminClient
        .from("v_campaign_daily_quotas")
        .select("campaign_id, is_quota_exhausted, is_daily_quota_exhausted, is_total_quota_exhausted");

      let quotaEligibleCampaigns: any[] = [];

      if (quotaErr || !quotas) {
        console.warn("[terminal-sync] Error al consultar v_campaign_daily_quotas. Aplicando Fail-Safe.");
        quotaEligibleCampaigns = allCampaigns.filter((c: any) => !hasAnyLimit(c));
      } else {
        const quotaMap = new Map<string, boolean>();
        for (const q of quotas) {
          const exhausted = Boolean(q.is_quota_exhausted) || Boolean(q.is_daily_quota_exhausted) || Boolean(q.is_total_quota_exhausted);
          quotaMap.set(q.campaign_id, exhausted);
        }

        quotaEligibleCampaigns = allCampaigns.filter((c: any) => {
          if (!hasAnyLimit(c)) {
            return true;
          }
          if (!quotaMap.has(c.id)) {
            return false; // Exclusión preventiva por falta de información de cupo
          }
          return quotaMap.get(c.id) === false;
        });
      }

      // 3. Filtrado estricto por vigencia temporal y segmentación geográfica oficial en servidor
      const nowMs = Date.now();
      const filteredCampaigns = quotaEligibleCampaigns.filter((c: any) =>
        isCampaignActiveNow(c, nowMs) && isCampaignGeographicallyEligible(c, officialLocation)
      );

      const respHeaders: Record<string, string> = {
        ...corsHeaders,
        "x-server-time-ms": String(nowMs)
      };
      if (officialLocation) {
        respHeaders["x-official-location"] = encodeURIComponent(JSON.stringify(officialLocation));
      }

      return new Response(JSON.stringify(filteredCampaigns), {
        status: 200,
        headers: respHeaders
      });
    }

    // -------------------------------------------------------------------------
    // RUTA: /heartbeat (Telemetría Técnica + Retorno de Ubicación Oficial)
    // -------------------------------------------------------------------------
    if (action === "heartbeat" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const nowIso = new Date().toISOString();

      const updateData: Record<string, unknown> = {
        last_seen_at: nowIso,
        last_active: nowIso
      };

      if (typeof body.appVersion === "string") updateData.app_version = body.appVersion.slice(0, 30);
      if (typeof body.configVersion === "string") updateData.config_version = body.configVersion.slice(0, 30);
      if (body.status === "active" || body.status === "inactive") updateData.status = body.status;

      const { data: updatedRow } = await adminClient
        .from("merchants")
        .update(updateData)
        .eq("id", termId)
        .select("province_code, province_name, city_code, city_name, city")
        .maybeSingle();

      const officialLocation = buildOfficialLocationFromRow(updatedRow);

      return new Response(JSON.stringify({
        success: true,
        updated: true,
        installationId: termId,
        officialLocation,
        serverTimeMs: Date.now()
      }), {
        status: 200,
        headers: corsHeaders
      });
    }

    // -------------------------------------------------------------------------
    // RUTA: /register (Perfil del Comercio con Regla Write-Once Atómica para Ubicación)
    // -------------------------------------------------------------------------
    if (action === "register" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const nowIso = new Date().toISOString();

      // REGLA CRÍTICA: NO permitir alterar commerce_id, installation_id ni sobrescribir ubicación ya fijada
      const nonLocationData: Record<string, unknown> = {
        last_active: nowIso,
        last_seen_at: nowIso
      };

      if (typeof body.storeName === "string" && body.storeName.trim()) nonLocationData.name = body.storeName.trim().slice(0, 100);
      if (typeof body.name === "string" && body.name.trim()) nonLocationData.name = body.name.trim().slice(0, 100);
      if (typeof body.address === "string") nonLocationData.address = body.address.trim().slice(0, 200);
      if (typeof body.phone === "string") nonLocationData.phone = body.phone.trim().slice(0, 50);
      if (typeof body.installer === "string") nonLocationData.installer = body.installer.trim().slice(0, 100);
      if (typeof body.businessType === "string") nonLocationData.business_type = body.businessType.trim().slice(0, 50);
      if (typeof body.appVersion === "string") nonLocationData.app_version = body.appVersion.slice(0, 30);

      const locCheck = validateAndCanonicalizeLocation(body);
      let locationStatus: "assigned" | "preserved_existing" | "invalid_ignored" | "not_provided" =
        !locCheck.provided ? "not_provided" : (locCheck.valid ? "preserved_existing" : "invalid_ignored");

      // 1. Verificar existencia previa de la fila en merchants
      const { data: existingMerchant, error: selErr } = await adminClient
        .from("merchants")
        .select("id, province_code, province_name, city_code, city_name, city")
        .eq("id", termId)
        .maybeSingle();

      if (selErr) {
        return new Response(JSON.stringify({ success: false, error: "Error al consultar comercio" }), {
          status: 500,
          headers: corsHeaders
        });
      }

      let rowExisted = Boolean(existingMerchant);

      // 2. Si no existe aún: INSERT atómico con manejo de colisión concurrente (23505)
      if (!rowExisted) {
        const insertPayload: Record<string, unknown> = {
          id: termId,
          installation_id: termId,
          commerce_id: termId,
          ...nonLocationData
        };
        if (locCheck.valid && locCheck.location) {
          insertPayload.province_code = locCheck.location.provinceCode;
          insertPayload.province_name = locCheck.location.provinceName;
          insertPayload.city_code = locCheck.location.cityCode;
          insertPayload.city_name = locCheck.location.cityName;
          insertPayload.city = locCheck.location.cityName;
        }

        const { error: insErr } = await adminClient
          .from("merchants")
          .insert(insertPayload);

        if (insErr) {
          if (insErr.code === "23505") {
            // Otra solicitud concurrente creó la fila primero: continuar por la rama segura de actualización
            rowExisted = true;
          } else {
            return new Response(JSON.stringify({ success: false, error: "Error al registrar comercio" }), {
              status: 500,
              headers: corsHeaders
            });
          }
        } else if (locCheck.valid && locCheck.location) {
          locationStatus = "assigned";
        }
      }

      // 3. Si la fila ya existe: actualizar campos no-ubicacionales + write-once atómico condicional para ubicación
      if (rowExisted) {
        const { error: updErr } = await adminClient
          .from("merchants")
          .update(nonLocationData)
          .eq("id", termId);

        if (updErr) {
          return new Response(JSON.stringify({ success: false, error: "Error al actualizar comercio" }), {
            status: 500,
            headers: corsHeaders
          });
        }

        // Asignación write-once atómica a nivel de fila en PostgreSQL:
        // Solo escribe si province_code o city_code están vacíos/nulos; dos solicitudes concurrentes
        // se serializan por row-lock y únicamente la primera modifica la fila.
        if (locCheck.valid && locCheck.location) {
          const { data: assignedRows, error: locErr } = await adminClient
            .from("merchants")
            .update({
              province_code: locCheck.location.provinceCode,
              province_name: locCheck.location.provinceName,
              city_code: locCheck.location.cityCode,
              city_name: locCheck.location.cityName,
              city: locCheck.location.cityName
            })
            .eq("id", termId)
            .or("province_code.is.null,province_code.eq.,city_code.is.null,city_code.eq.")
            .select("province_code, province_name, city_code, city_name");

          if (locErr) {
            return new Response(JSON.stringify({ success: false, error: "Error al asignar ubicación inicial" }), {
              status: 500,
              headers: corsHeaders
            });
          }

          if (Array.isArray(assignedRows) && assignedRows.length > 0) {
            locationStatus = "assigned";
          } else {
            locationStatus = "preserved_existing";
          }
        }
      }

      // 4. Consultar siempre la ubicación oficial final desde Supabase y devolverla al POS
      const { data: finalMerchant } = await adminClient
        .from("merchants")
        .select("province_code, province_name, city_code, city_name, city")
        .eq("id", termId)
        .maybeSingle();

      const officialLocation = buildOfficialLocationFromRow(finalMerchant);

      return new Response(JSON.stringify({
        success: true,
        installationId: termId,
        officialLocation,
        locationStatus,
        serverTimeMs: Date.now()
      }), {
        status: 200,
        headers: corsHeaders
      });
    }

    // -------------------------------------------------------------------------
    // RUTA: /events (Lote de Métricas - Validación Estricta de Campañas)
    // -------------------------------------------------------------------------
    if (action === "events" && req.method === "POST") {
      const body = await req.json().catch(() => ({}));
      const rawEvents = Array.isArray(body.events) ? body.events : (Array.isArray(body) ? body : []);

      if (rawEvents.length === 0) {
        return new Response(JSON.stringify({ success: true, processedCount: 0 }), {
          status: 200,
          headers: corsHeaders
        });
      }

      const validTypes = new Set(["impression", "offer_open", "whatsapp_click"]);
      let sanitizedEvents = [];
      let ackCount = 0; // Conteo de eventos reconocidos para confirmar y liberar el Outbox del POS

      const nowMs = Date.now();
      const MAX_RETENTION_MS = 30 * 24 * 60 * 60 * 1000; // 30 días exactos
      const MAX_FUTURE_SKEW_MS = 5 * 60 * 1000; // Tolerancia de deriva de reloj hacia el futuro: 5 minutos
      // Formato estricto ISO 8601 con zona horaria explícita obligatoria (Z o +/-HH:MM)
      const ISO_8601_TZ_REGEX = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/;

      for (const ev of rawEvents.slice(0, 50)) { // Límite de 50 eventos por lote
        const eventType = String(ev.eventType || ev.event_type || "");
        if (!validTypes.has(eventType)) continue;

        // 1. Validación estricta de event_id (NO generar identificadores aleatorios sintéticos)
        const rawEventId = ev.eventId || ev.event_id;
        if (typeof rawEventId !== "string" || rawEventId.trim().length === 0) {
          continue; // Evento inválido sin identificador persistente
        }
        const eventId = rawEventId.trim();

        // 2. Validación estricta de timestamp (sintáctica y semántica ISO 8601 con zona horaria explícita)
        if (!ev.timestamp || typeof ev.timestamp !== "string" || !ISO_8601_TZ_REGEX.test(ev.timestamp)) {
          continue; // Timestamp ausente, sin formato ISO 8601 o sin zona horaria explícita
        }
        const dateParts = ev.timestamp.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (!dateParts) continue;
        const pYear = parseInt(dateParts[1], 10);
        const pMonth = parseInt(dateParts[2], 10);
        const pDay = parseInt(dateParts[3], 10);
        if (pMonth < 1 || pMonth > 12 || pDay < 1 || pDay > 31) continue;
        const maxDaysInMonth = new Date(Date.UTC(pYear, pMonth, 0)).getUTCDate();
        if (pDay > maxDaysInMonth) continue; // Rechazo semántico de fechas imposibles (ej. 31 de feb o 29 feb no bisiesto)

        const eventTime = new Date(ev.timestamp).getTime();
        if (isNaN(eventTime)) {
          continue; // Timestamp malformado
        }

        // 3. Regla contra fechas futuras manipuladas (más allá de 5 min de tolerancia de drift de reloj)
        if (eventTime > nowMs + MAX_FUTURE_SKEW_MS) {
          continue; // Descarte de eventos con fecha futura
        }

        // 4. Política de Retención de 30 días:
        // Si el evento tiene 30 días o más de antigüedad, se reconoce (ackCount++) para que
        // el POS lo limpie de su Outbox/Deadletter, pero NO se inserta en campaign_events,
        // previniendo de forma infalible la duplicación post-purga.
        if (eventTime <= nowMs - MAX_RETENTION_MS) {
          ackCount++;
          continue;
        }

        const rawCampaignId = ev.campaignId || ev.campaign_id;
        const campaignId = (typeof rawCampaignId === "string" && rawCampaignId.trim().length > 0)
          ? rawCampaignId.trim()
          : null;

        sanitizedEvents.push({
          event_id: eventId,
          merchant_id: termId, // FORZADO a la terminal autenticada (Imposible suplantar otro comercio)
          campaign_id: campaignId,
          event_type: eventType,
          timestamp: new Date(eventTime).toISOString(),
          synced_at: new Date(nowMs).toISOString()
        });
        ackCount++;
      }

      // Validación batch eficiente: validar existencia de campaign_id en 1 sola consulta
      const uniqueCampaignIds = [...new Set(
        sanitizedEvents
          .map(e => e.campaign_id)
          .filter((cid): cid is string => Boolean(cid))
      )];

      if (uniqueCampaignIds.length > 0) {
        const { data: existingCampaigns } = await adminClient
          .from("campaigns")
          .select("id")
          .in("id", uniqueCampaignIds);

        const existingSet = new Set((existingCampaigns || []).map((c: { id: string }) => c.id));

        // REGLA CRÍTICA: Si el evento declara un campaign_id que no existe en campaigns,
        // se DESCARTA el evento del lote (no se convierte en null).
        sanitizedEvents = sanitizedEvents.filter(e => {
          if (e.campaign_id) {
            return existingSet.has(e.campaign_id);
          }
          return true; // Conservar eventos legítimos sin campaña asociada (si existen)
        });
      }

      if (sanitizedEvents.length > 0) {
        const { error: insertError } = await adminClient
          .from("campaign_events")
          .upsert(sanitizedEvents, {
            onConflict: "event_id",
            ignoreDuplicates: true
          });

        if (insertError) {
          return new Response(JSON.stringify({ success: false, error: "Error al registrar eventos" }), {
            status: 500,
            headers: corsHeaders
          });
        }
      }

      return new Response(JSON.stringify({ 
        success: true, 
        processedCount: ackCount,
        insertedCount: sanitizedEvents.length,
        installationId: termId
      }), {
        status: 200,
        headers: corsHeaders
      });
    }

    return new Response(JSON.stringify({ success: false, error: "Endpoint no encontrado" }), {
      status: 404,
      headers: corsHeaders
    });

  } catch (err: any) {
    return new Response(JSON.stringify({ success: false, error: "Error interno del servidor" }), {
      status: 500,
      headers: corsHeaders
    });
  }
}

if (typeof Deno !== "undefined" && typeof (globalThis as any).__ISOLATED_TEST_MODE__ === "undefined") {
  Deno.serve((req: Request) => handleTerminalSyncRequest(req));
}
