// Servicio de Identidad, Terminal y Perfil del Comercio para Simple ProX
// Garantiza la separación estricta entre installationId, commerceId y licenseId.
// REGLA DE ORO: Preserva con exactitud absoluta cualquier installationId preexistente.

import { ARGENTINA_PROVINCES, getCitiesForProvince, matchProvinceAndCity } from '../utils/argentinaGeo.js';
import { APP_VERSION } from '../constants/version.js';

const STORAGE_KEYS = {
  INSTALLATION_ID: 'kioscoprox_installation_id',
  COMMERCE_PROFILE: 'kioscoprox_commerce_profile',
  BUSINESS_CONFIG: 'kioscoprox_business_config',
  MERCHANT_REGISTRATION: 'kioscoprox_merchant_registration',
  OFFICIAL_LOCATION: 'kioscoprox_official_location'
};

export const OFFICIAL_LOCATION_UPDATED_EVENT = 'kioscoprox:official-location-updated';

let lastAppliedLocationSeq = 0;
let lastAppliedServerTimeMs = 0;

function normalizeOfficialLocationInput(loc) {
  if (!loc || typeof loc !== 'object') return null;
  const provCode = typeof loc.provinceCode === 'string' ? loc.provinceCode.trim().toUpperCase() : '';
  const cityCode = typeof loc.cityCode === 'string' ? loc.cityCode.trim().toUpperCase() : '';
  if (!provCode || !cityCode) return null;

  const provObj = ARGENTINA_PROVINCES.find(p => p.code === provCode);
  if (!provObj) return null;
  const cities = getCitiesForProvince(provCode);
  const cityObj = cities.find(c => c.code.toUpperCase() === cityCode);

  return {
    provinceCode: provObj.code,
    provinceName: provObj.name,
    cityCode: cityObj ? cityObj.code : cityCode,
    cityName: cityObj ? cityObj.name : (typeof loc.cityName === 'string' && loc.cityName.trim() ? loc.cityName.trim() : cityCode)
  };
}

/**
 * Obtiene la última ubicación oficial autorizada por Supabase (usada en modo online y offline).
 */
export function getOfficialLocation() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.OFFICIAL_LOCATION);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    const normalized = normalizeOfficialLocationInput(parsed);
    if (!normalized) return null;
    return {
      ...normalized,
      serverTimeMs: Number(parsed.serverTimeMs) || 0,
      requestSeq: Number(parsed.requestSeq) || 0,
      syncedAt: parsed.syncedAt || null
    };
  } catch (e) {
    return null;
  }
}

/**
 * Aplica de forma segura la ubicación oficial recibida desde Supabase (/register, /heartbeat, /campaigns, /enroll-license).
 * Descarta respuestas antiguas/fuera de orden y notifica a la UI/motor B2B únicamente si la ubicación cambió.
 */
export function applyOfficialLocationFromServer(officialLocation, meta = {}) {
  const normalized = normalizeOfficialLocationInput(officialLocation);
  if (!normalized) {
    return { applied: false, reason: 'invalid_location' };
  }

  const incomingServerTimeMs = Number(meta.serverTimeMs) || 0;
  const incomingSeq = Number(meta.requestSeq) || 0;
  const existing = getOfficialLocation();
  const storedServerTimeMs = Math.max(lastAppliedServerTimeMs, existing?.serverTimeMs || 0);
  const storedSeq = Math.max(lastAppliedLocationSeq, existing?.requestSeq || 0);

  // Protección anti-out-of-order: rechazar respuestas más viejas que la última ubicación oficial aplicada
  if (incomingServerTimeMs > 0 && storedServerTimeMs > 0 && incomingServerTimeMs < storedServerTimeMs) {
    return { applied: false, stale: true, reason: 'stale_server_timestamp' };
  }
  if (incomingSeq > 0 && storedSeq > 0 && incomingSeq < storedSeq && (incomingServerTimeMs === 0 || incomingServerTimeMs <= storedServerTimeMs)) {
    return { applied: false, stale: true, reason: 'stale_request_seq' };
  }

  const effectiveServerTimeMs = Math.max(storedServerTimeMs, incomingServerTimeMs);
  const effectiveSeq = Math.max(storedSeq, incomingSeq);
  lastAppliedServerTimeMs = effectiveServerTimeMs;
  lastAppliedLocationSeq = effectiveSeq;

  const prevProv = existing?.provinceCode || '';
  const prevCity = existing?.cityCode || '';
  const changed = prevProv !== normalized.provinceCode || prevCity !== normalized.cityCode;

  const record = {
    ...normalized,
    serverTimeMs: effectiveServerTimeMs,
    requestSeq: effectiveSeq,
    syncedAt: new Date().toISOString()
  };

  try {
    localStorage.setItem(STORAGE_KEYS.OFFICIAL_LOCATION, JSON.stringify(record));

    // Reconciliar commerce_profile y business_config locales con la ubicación oficial del servidor
    const rawProfile = localStorage.getItem(STORAGE_KEYS.COMMERCE_PROFILE);
    if (rawProfile) {
      const p = JSON.parse(rawProfile);
      p.provinceCode = normalized.provinceCode;
      p.provinceName = normalized.provinceName;
      p.cityCode = normalized.cityCode;
      p.cityName = normalized.cityName;
      localStorage.setItem(STORAGE_KEYS.COMMERCE_PROFILE, JSON.stringify(p));
    }

    const rawBiz = localStorage.getItem(STORAGE_KEYS.BUSINESS_CONFIG);
    if (rawBiz) {
      const b = JSON.parse(rawBiz);
      b.provinceCode = normalized.provinceCode;
      b.provinceName = normalized.provinceName;
      b.cityCode = normalized.cityCode;
      b.cityName = normalized.cityName;
      localStorage.setItem(STORAGE_KEYS.BUSINESS_CONFIG, JSON.stringify(b));
    }

    if (changed && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
      window.dispatchEvent(new CustomEvent(OFFICIAL_LOCATION_UPDATED_EVENT, { detail: record }));
    }
  } catch (e) {
    console.warn('[InstallationService] Error aplicando ubicación oficial del servidor:', e);
  }

  return { applied: true, changed, location: record };
}

export function __resetOfficialLocationCursorForTests() {
  lastAppliedLocationSeq = 0;
  lastAppliedServerTimeMs = 0;
}

const CURRENT_APP_VERSION = APP_VERSION;

/**
 * Valida de forma local y offline si un certificado Pro es válido para el installationId indicado.
 * Requiere exclusivamente un certificado digital Ed25519 firmado por el administrador.
 * 
 * @param {string} installationId - installationId de la terminal
 * @param {string} licenseKeyOrToken - Certificado Ed25519 Pro
 * @returns {Promise<boolean>}
 */
export async function isValidProLicense(installationId, licenseKeyOrToken) {
  if (!installationId || !licenseKeyOrToken) return false;

  const str = String(licenseKeyOrToken).trim();

  // En entorno de desarrollo (exclusivo import.meta.env.DEV, eliminado por dead-code en build de producción)
  if (import.meta.env.DEV && str === 'DEV_SIMULATED_PRO_LICENSE') {
    return true;
  }

  // Las licencias Pro legítimas son certificados digitales Ed25519 (Base64.Base64)
  if (str.includes('.')) {
    try {
      const { verifyProLicenseCertificate } = await import('../utils/licenseCrypto.js');
      const res = await verifyProLicenseCertificate(str, installationId);
      return res.valid === true;
    } catch (e) {
      console.error('[InstallationService] Error verificando certificado Pro Ed25519:', e);
      return false;
    }
  }

  // Cualquier formato sin firma digital asimétrica (incluyendo claves legadas) es rechazado
  return false;
}

/**
 * Genera un identificador universal seguro (UUID v4) con fallback
 */
function generateSecureUUID() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

/**
 * Obtiene el installationId único y persistente.
 * CRÍTICO: Si ya existe un ID previo (ej: LTMEI6YT, WG6KX8UI), SE PRESERVA INTACTO.
 */
export function getInstallationId() {
  // 1. Verificar si ya fue formalizado en STORAGE_KEYS.INSTALLATION_ID
  let id = localStorage.getItem(STORAGE_KEYS.INSTALLATION_ID);
  if (id && id.trim()) return id.trim();

  // 2. Verificar si existe en la configuración de negocio preexistente (MIGRACIÓN RETROCOMPATIBLE)
  try {
    const rawBiz = localStorage.getItem(STORAGE_KEYS.BUSINESS_CONFIG);
    if (rawBiz) {
      const biz = JSON.parse(rawBiz);
      if (biz.installationId && biz.installationId.trim()) {
        id = biz.installationId.trim();
        localStorage.setItem(STORAGE_KEYS.INSTALLATION_ID, id);
        return id;
      }
    }
  } catch (e) {
    console.warn('[InstallationService] Error leyendo businessConfig para installationId:', e);
  }

  // 3. Verificar si existe en el registro previo de merchants
  try {
    const rawReg = localStorage.getItem(STORAGE_KEYS.MERCHANT_REGISTRATION);
    if (rawReg) {
      const reg = JSON.parse(rawReg);
      if (reg.installationId && reg.installationId.trim() && reg.installationId !== 'PC-ANONIMO') {
        id = reg.installationId.trim();
        localStorage.setItem(STORAGE_KEYS.INSTALLATION_ID, id);
        return id;
      }
    }
  } catch (e) {}

  // 4. Si es una instalación 100% nueva desde cero, generar un UUID seguro
  id = generateSecureUUID();
  localStorage.setItem(STORAGE_KEYS.INSTALLATION_ID, id);

  // Asegurar que también esté reflejado en businessConfig para que useKiosco y generador coincidan
  try {
    const rawBiz = localStorage.getItem(STORAGE_KEYS.BUSINESS_CONFIG);
    const biz = rawBiz ? JSON.parse(rawBiz) : {};
    biz.installationId = id;
    localStorage.setItem(STORAGE_KEYS.BUSINESS_CONFIG, JSON.stringify(biz));
  } catch (e) {}

  return id;
}

/**
 * Obtiene o crea el commerceId (identificador único del comercio en la nube)
 * Permite que en el futuro un comercio asocie múltiples terminales (installationId) al mismo commerceId.
 */
export function getCommerceId() {
  try {
    const rawProfile = localStorage.getItem(STORAGE_KEYS.COMMERCE_PROFILE);
    if (rawProfile) {
      const profile = JSON.parse(rawProfile);
      if (profile.commerceId) return profile.commerceId;
    }
  } catch (e) {}

  // Generar un ID de comercio persistente
  const newCommerceId = 'COMM-' + generateSecureUUID().substring(0, 8).toUpperCase();
  return newCommerceId;
}

/**
 * Obtiene el perfil completo y normalizado del comercio (CommerceProfile)
 */
export function getCommerceProfile(options = {}) {
  const installationId = getInstallationId();
  let storedProfile = null;

  try {
    const raw = localStorage.getItem(STORAGE_KEYS.COMMERCE_PROFILE);
    if (raw) storedProfile = JSON.parse(raw);
  } catch (e) {}

  // Extraer datos preexistentes para migración limpia
  let bizConfig = {};
  try {
    const rawBiz = localStorage.getItem(STORAGE_KEYS.BUSINESS_CONFIG);
    if (rawBiz) bizConfig = JSON.parse(rawBiz);
  } catch (e) {}

  let regData = {};
  try {
    const rawReg = localStorage.getItem(STORAGE_KEYS.MERCHANT_REGISTRATION);
    if (rawReg) regData = JSON.parse(rawReg);
  } catch (e) {}

  const activation = bizConfig.activationData || {};

  const storeName = storedProfile?.storeName 
    || bizConfig.storeName 
    || bizConfig.name 
    || regData.storeName 
    || activation.negocio 
    || '';

  const address = storedProfile?.address 
    || bizConfig.address 
    || regData.address 
    || activation.direccion 
    || '';

  const phone = storedProfile?.phone 
    || bizConfig.phone 
    || regData.phone 
    || activation.telefono 
    || '';

  const businessType = storedProfile?.businessType 
    || bizConfig.businessType 
    || 'kiosco';

  // Normalizar ubicación (priorizando siempre la última ubicación oficial sincronizada del servidor)
  const officialLoc = getOfficialLocation();
  let geo = officialLoc
    ? {
        provinceCode: officialLoc.provinceCode,
        provinceName: officialLoc.provinceName,
        cityCode: officialLoc.cityCode,
        cityName: officialLoc.cityName
      }
    : {
        provinceCode: storedProfile?.provinceCode || 'AR-D',
        provinceName: storedProfile?.provinceName || 'San Luis',
        cityCode: storedProfile?.cityCode || 'SL-CAPITAL',
        cityName: storedProfile?.cityName || 'San Luis Capital'
      };

  if (!officialLoc && !storedProfile?.provinceCode) {
    const rawCity = regData.city || activation.ciudad || bizConfig.city || '';
    const inferred = matchProvinceAndCity('', rawCity);
    geo = inferred;
  }

  const profile = {
    installationId,
    commerceId: storedProfile?.commerceId || getCommerceId(),
    storeName,
    businessType,
    provinceCode: geo.provinceCode,
    provinceName: geo.provinceName,
    cityCode: geo.cityCode,
    cityName: geo.cityName,
    postalCode: storedProfile?.postalCode || '',
    address,
    phone,
    installer: storedProfile?.installer || activation.instalador || regData.installer || '',
    appVersion: CURRENT_APP_VERSION,
    plan: bizConfig.plan || 'Básico',
    status: storedProfile?.status || 'active',
    registeredAt: storedProfile?.registeredAt || new Date().toISOString(),
    lastSeenAt: new Date().toISOString(),
    configVersion: storedProfile?.configVersion || '1.0.0'
  };

  // Persistir en caché local si no estaba guardado
  if (!storedProfile && options?.persist !== false) {
    saveCommerceProfile(profile);
  }

  return profile;
}

/**
 * Guarda y actualiza el CommerceProfile tanto en su clave dedicada como en la configuración local
 */
export function saveCommerceProfile(updates = {}, options = {}) {
  try {
    const current = getCommerceProfile({ persist: false });
    const officialLoc = !options?.fromServer ? getOfficialLocation() : null;
    const updated = {
      ...current,
      ...updates,
      installationId: current.installationId, // INMUTABLE
      commerceId: current.commerceId,         // INMUTABLE
      ...(officialLoc ? {
        provinceCode: officialLoc.provinceCode,
        provinceName: officialLoc.provinceName,
        cityCode: officialLoc.cityCode,
        cityName: officialLoc.cityName
      } : {}),
      lastSeenAt: new Date().toISOString()
    };

    localStorage.setItem(STORAGE_KEYS.COMMERCE_PROFILE, JSON.stringify(updated));

    // Mantener sincronizado kioscoprox_business_config para que useKiosco no tenga discrepancias
    const rawBiz = localStorage.getItem(STORAGE_KEYS.BUSINESS_CONFIG);
    const biz = rawBiz ? JSON.parse(rawBiz) : {};
    biz.installationId = updated.installationId;
    biz.storeName = updated.storeName;
    biz.name = updated.storeName;
    biz.address = updated.address;
    biz.phone = updated.phone;
    biz.businessType = updated.businessType;
    biz.provinceCode = updated.provinceCode;
    biz.provinceName = updated.provinceName;
    biz.cityCode = updated.cityCode;
    biz.cityName = updated.cityName;
    localStorage.setItem(STORAGE_KEYS.BUSINESS_CONFIG, JSON.stringify(biz));

    return updated;
  } catch (e) {
    console.error('[InstallationService] Error al guardar perfil de comercio:', e);
    return null;
  }
}
