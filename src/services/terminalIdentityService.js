// Servicio de Identidad de Terminal y Comunicación Segura con Supabase Edge Function
// Gestiona el ciclo de vida del token de terminal, almacenamiento seguro (DPAPI/Electron)
// y envío autenticado de telemetría, perfil del comercio y eventos de campañas.

import { getInstallationId, getCommerceProfile, applyOfficialLocationFromServer } from './installationService.js';
import { getAdConfig } from './adSyncEngine.js';
import {
  getConnectivityEpoch,
  isSystemSuspended,
  nextBackendOpSeq,
  parseRetryAfterMs,
  reportBackendServiceDegraded,
  reportBackendServiceHealthy,
  reportTerminalAuthFailure,
  clearTerminalAuthFailure
} from './connectivityService.js';

const REQUEST_TIMEOUT_MS = 10000;

/**
 * Ejecuta fetch con timeout estricto (AbortController) y validación de powerEpoch
 * para cancelar solicitudes obsoletas y descartar respuestas tardías tras suspensión.
 */
async function fetchWithTimeout(url, options = {}, timeoutMs = REQUEST_TIMEOUT_MS) {
  const startEpoch = getConnectivityEpoch();
  if (isSystemSuspended()) {
    return {
      abortedByPower: true,
      timedOut: false,
      networkError: true,
      response: null,
      error: 'Sistema en suspensión'
    };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timerId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal
    });
    clearTimeout(timerId);

    // Proteger contra respuestas HTTP tardías anteriores a una nueva suspensión/reanudación
    if (isSystemSuspended() || getConnectivityEpoch() !== startEpoch) {
      return {
        abortedByPower: true,
        timedOut: false,
        networkError: true,
        response: null,
        error: 'Respuesta tardía descartada tras cambio de energía del sistema'
      };
    }

    return {
      abortedByPower: false,
      timedOut: false,
      networkError: false,
      response,
      error: null
    };
  } catch (err) {
    clearTimeout(timerId);
    const stalePower = isSystemSuspended() || getConnectivityEpoch() !== startEpoch;
    return {
      abortedByPower: stalePower,
      timedOut,
      networkError: true,
      response: null,
      error: timedOut ? 'Timeout de solicitud de red' : (err?.message || 'Error de conexión de red')
    };
  }
}

let locationRequestSeqCounter = 0;
export function nextLocationRequestSeq() {
  locationRequestSeqCounter += 1;
  return locationRequestSeqCounter;
}

const STORAGE_KEYS = {
  TOKEN_ENC: 'kioscoprox_terminal_cred_enc',
  TOKEN_RAW: 'kioscoprox_terminal_cred_token',
  ENROLLMENT_TICKET: 'kioscoprox_enrollment_ticket'
};

const DEFAULT_SUPABASE_URL = 'https://qtixbiikhvhzwshfgyeo.supabase.co';

export function getTerminalSyncUrl() {
  const config = getAdConfig();
  const baseUrl = (config.supabaseUrl || DEFAULT_SUPABASE_URL).replace(/\/+$/, '');
  return `${baseUrl}/functions/v1/terminal-sync`;
}

/**
 * Recuperar el token de terminal desde el almacenamiento seguro (Electron DPAPI o fallback)
 */
export async function getStoredTerminalToken() {
  try {
    // 1. Intentar descifrar mediante Electron safeStorage (Windows DPAPI)
    const encHex = localStorage.getItem(STORAGE_KEYS.TOKEN_ENC);
    if (encHex && typeof window !== 'undefined' && window.api?.secureStoreDecrypt) {
      const res = await window.api.secureStoreDecrypt(encHex);
      if (res && res.success && res.decrypted) {
        return res.decrypted;
      }
    }

    // 2. Fallback local si safeStorage no está disponible (modo navegador / dev)
    const raw = localStorage.getItem(STORAGE_KEYS.TOKEN_RAW);
    if (raw && raw.trim()) {
      return raw.trim();
    }
  } catch (e) {
    console.warn('[TerminalIdentity] Error leyendo token:', e);
  }
  return null;
}

/**
 * Almacenar el token de terminal de forma segura
 */
export async function storeTerminalToken(token) {
  if (!token || typeof token !== 'string') return;
  try {
    // 1. Intentar cifrar mediante Electron safeStorage (Windows DPAPI)
    if (typeof window !== 'undefined' && window.api?.secureStoreEncrypt) {
      const res = await window.api.secureStoreEncrypt(token);
      if (res && res.success && res.encrypted) {
        localStorage.setItem(STORAGE_KEYS.TOKEN_ENC, res.encrypted);
        localStorage.removeItem(STORAGE_KEYS.TOKEN_RAW); // Eliminar texto plano
        clearTerminalAuthFailure();
        return;
      }
    }

    // 2. Fallback de persistencia local
    localStorage.setItem(STORAGE_KEYS.TOKEN_RAW, token);
    clearTerminalAuthFailure();
  } catch (e) {
    console.error('[TerminalIdentity] Error guardando token:', e);
  }
}

/**
 * Obtener el token existente o enrolar la terminal en el backend seguro si posee un ticket autorizado
 */
export async function getOrEnrollTerminalToken() {
  let token = await getStoredTerminalToken();
  if (token) return token;

  const installationId = getInstallationId();
  if (!installationId) return null;

  const enrollmentTicket = (typeof localStorage !== 'undefined')
    ? localStorage.getItem(STORAGE_KEYS.ENROLLMENT_TICKET)
    : null;

  // 1. Intentar enrolamiento mediante ticket administrativo si estuviera presente (NO idempotente: no se reintenta en bucle)
  if (enrollmentTicket) {
    const syncUrl = getTerminalSyncUrl();
    try {
      const net = await fetchWithTimeout(`${syncUrl}/enroll`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          installationId,
          enrollmentTicket
        })
      });
      const res = net.response;

      if (res && res.ok) {
        const data = await res.json();
        if (data.success && data.terminalToken) {
          clearTerminalAuthFailure();
          await storeTerminalToken(data.terminalToken);
          if (typeof localStorage !== 'undefined') {
            localStorage.removeItem(STORAGE_KEYS.ENROLLMENT_TICKET);
          }
          try {
            const { replayDeadLetterEvents } = await import('./syncService.js');
            replayDeadLetterEvents();
          } catch (e) {}
          return data.terminalToken;
        }
      }
    } catch (e) {
      console.warn('[TerminalIdentity] Error durante enrolamiento de terminal con ticket:', e);
    }
  }

  // 2. Intentar enrolamiento seguro mediante certificado digital de Licencia Básica legítima (NO idempotente)
  const licenseToken = (typeof localStorage !== 'undefined')
    ? localStorage.getItem('kioscoprox_license_token')
    : null;

  if (licenseToken) {
    const syncUrl = getTerminalSyncUrl();
    try {
      const merchantData = getCommerceProfile();
      const net = await fetchWithTimeout(`${syncUrl}/enroll-license`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          installationId,
          licenseToken,
          merchantData
        })
      });
      const res = net.response;

      if (res && res.ok) {
        const data = await res.json();
        if (data.success && data.terminalToken) {
          clearTerminalAuthFailure();
          await storeTerminalToken(data.terminalToken);
          if (data.officialLocation) {
            applyOfficialLocationFromServer(data.officialLocation, {
              serverTimeMs: data.serverTimeMs,
              requestSeq: nextLocationRequestSeq()
            });
          }
          try {
            const { replayDeadLetterEvents } = await import('./syncService.js');
            replayDeadLetterEvents();
          } catch (e) {}
          return data.terminalToken;
        }
      } else if (res) {
        const errData = await res.json().catch(() => ({}));
        console.warn('[TerminalIdentity] Enrolamiento por licencia rechazado:', res.status, errData);
      }
    } catch (e) {
      console.warn('[TerminalIdentity] Error de red durante enrolamiento por licencia:', e);
    }
  }

  return null;
}

/**
 * Enviar Heartbeat autenticado a la Edge Function
 */
export async function sendTerminalHeartbeat(payload = {}) {
  const token = await getOrEnrollTerminalToken();
  const installationId = getInstallationId();
  if (!token || !installationId) {
    return { success: false, retryable: true, error: 'Sin credencial de terminal' };
  }

  const reqSeq = nextLocationRequestSeq();
  const opSeq = nextBackendOpSeq();
  const syncUrl = getTerminalSyncUrl();
  const net = await fetchWithTimeout(`${syncUrl}/heartbeat`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-terminal-id': installationId,
      'x-terminal-token': token
    },
    body: JSON.stringify(payload)
  });

  if (net.networkError || !net.response) {
    return {
      success: false,
      retryable: true,
      isConnectivityError: true,
      isTimeout: net.timedOut,
      stalePowerEpoch: net.abortedByPower,
      status: 0,
      error: net.error || 'Error temporal de conexión'
    };
  }

  const res = net.response;
  if (res.ok) {
    clearTerminalAuthFailure();
    reportBackendServiceHealthy({ opSeq, service: 'terminal-sync' });
    const data = await res.json().catch(() => ({}));
    if (data && data.officialLocation) {
      applyOfficialLocationFromServer(data.officialLocation, {
        serverTimeMs: data.serverTimeMs,
        requestSeq: reqSeq
      });
    }
    return {
      success: true,
      officialLocation: data?.officialLocation || null,
      serverTimeMs: data?.serverTimeMs || null
    };
  }

  if (res.status === 401 || res.status === 403) {
    // Seguridad: NO borrar el token local automáticamente ante 401/403 ni confundir con pérdida de Internet
    reportTerminalAuthFailure(res.status, 'Credencial no autorizada o revocada en heartbeat');
    console.warn(`[TerminalIdentity] HTTP ${res.status}: Credencial no autorizada o terminal revocada.`);
    return { success: false, retryable: false, authError: true, status: res.status, error: 'Credencial no autorizada o revocada' };
  }

  const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
  const errData = await res.json().catch(() => ({}));
  if (res.status >= 500 || res.status === 429) {
    reportBackendServiceDegraded({
      statusCode: res.status,
      retryAfterMs,
      service: 'terminal-sync',
      detail: errData.error || errData.code || `HTTP ${res.status} en heartbeat`,
      opSeq
    });
  }
  return {
    success: false,
    retryable: res.status >= 500 || res.status === 429,
    rateLimited: res.status === 429,
    serverError: res.status >= 500,
    retryAfterMs,
    status: res.status,
    error: errData.error || errData.code || `Error HTTP ${res.status}`
  };
}

/**
 * Enviar Registro o Actualización de Comercio autenticado a la Edge Function
 */
export async function sendTerminalRegister(payload = {}) {
  const token = await getOrEnrollTerminalToken();
  const installationId = getInstallationId();
  if (!token || !installationId) {
    return { success: false, retryable: true, isConnectivityError: true, status: 0, error: 'Sin credencial de terminal' };
  }

  const reqSeq = nextLocationRequestSeq();
  const opSeq = nextBackendOpSeq();
  const syncUrl = getTerminalSyncUrl();
  const net = await fetchWithTimeout(`${syncUrl}/register`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-terminal-id': installationId,
      'x-terminal-token': token
    },
    body: JSON.stringify(payload)
  });

  if (net.networkError || !net.response) {
    return {
      success: false,
      retryable: true,
      isConnectivityError: true,
      isTimeout: net.timedOut,
      stalePowerEpoch: net.abortedByPower,
      status: 0,
      error: net.error || 'Error temporal de conexión'
    };
  }

  const res = net.response;
  if (res.ok) {
    clearTerminalAuthFailure();
    reportBackendServiceHealthy({ opSeq, service: 'terminal-sync' });
    const data = await res.json().catch(() => ({}));
    if (data && data.officialLocation) {
      applyOfficialLocationFromServer(data.officialLocation, {
        serverTimeMs: data.serverTimeMs,
        requestSeq: reqSeq
      });
    }
    return {
      success: true,
      officialLocation: data?.officialLocation || null,
      locationStatus: data?.locationStatus || null,
      serverTimeMs: data?.serverTimeMs || null
    };
  }

  if (res.status === 401 || res.status === 403) {
    reportTerminalAuthFailure(res.status, 'Credencial no autorizada o revocada en register');
    console.warn(`[TerminalIdentity] HTTP ${res.status}: Credencial no autorizada al registrar comercio.`);
    return { success: false, retryable: false, authError: true, status: res.status, error: 'Credencial no autorizada o revocada' };
  }

  const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
  const errData = await res.json().catch(() => ({}));
  if (res.status >= 500 || res.status === 429) {
    reportBackendServiceDegraded({
      statusCode: res.status,
      retryAfterMs,
      service: 'terminal-sync',
      detail: errData.error || errData.code || `HTTP ${res.status} en register`,
      opSeq
    });
  }
  return {
    success: false,
    retryable: res.status >= 500 || res.status === 429,
    rateLimited: res.status === 429,
    serverError: res.status >= 500,
    retryAfterMs,
    status: res.status,
    error: errData.error || errData.code || `Error HTTP ${res.status}`
  };
}

/**
 * Enviar Lote de Métricas de Campaña autenticado a la Edge Function (idempotente por eventId)
 */
export async function sendTerminalEvents(events = []) {
  if (!Array.isArray(events) || events.length === 0) {
    return { success: true, processedCount: 0 };
  }

  const token = await getOrEnrollTerminalToken();
  const installationId = getInstallationId();
  if (!token || !installationId) {
    return { success: false, retryable: true, isConnectivityError: true, status: 0, error: 'Sin credencial de terminal' };
  }

  const opSeq = nextBackendOpSeq();
  const syncUrl = getTerminalSyncUrl();
  const net = await fetchWithTimeout(`${syncUrl}/events`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-terminal-id': installationId,
      'x-terminal-token': token
    },
    body: JSON.stringify({ events })
  });

  if (net.networkError || !net.response) {
    return {
      success: false,
      retryable: true,
      isConnectivityError: true,
      isTimeout: net.timedOut,
      stalePowerEpoch: net.abortedByPower,
      status: 0,
      error: net.error || 'Error temporal de conexión'
    };
  }

  const res = net.response;
  if (res.ok) {
    clearTerminalAuthFailure();
    reportBackendServiceHealthy({ opSeq, service: 'terminal-sync' });
    const data = await res.json().catch(() => ({}));
    return { success: true, processedCount: data.processedCount || events.length };
  }

  if (res.status === 401 || res.status === 403) {
    reportTerminalAuthFailure(res.status, 'Credencial no autorizada o revocada en events');
    console.warn(`[TerminalIdentity] HTTP ${res.status}: Credencial no autorizada al enviar eventos.`);
    return { success: false, retryable: false, authError: true, status: res.status, error: 'Credencial no autorizada o revocada' };
  }

  const retryAfterMs = parseRetryAfterMs(res.headers?.get?.('retry-after'));
  const errData = await res.json().catch(() => ({}));
  if (res.status >= 500 || res.status === 429) {
    reportBackendServiceDegraded({
      statusCode: res.status,
      retryAfterMs,
      service: 'terminal-sync',
      detail: errData.error || errData.code || `HTTP ${res.status} en events`,
      opSeq
    });
  }
  return {
    success: false,
    retryable: res.status >= 500 || res.status === 429,
    rateLimited: res.status === 429,
    serverError: res.status >= 500,
    retryAfterMs,
    status: res.status,
    error: errData.error || errData.code || `Error HTTP ${res.status}`
  };
}
