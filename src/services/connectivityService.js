// Servicio de Conectividad Real y Disponibilidad Efectiva del Backend para Simple ProX
// Diferencia explícitamente:
//   1. Conectividad de red / alcanzabilidad del gateway (OPTIONS liviano sin SQL)
//   2. Disponibilidad efectiva del backend operativo (terminal-sync / PostgreSQL, confirmada por operaciones reales)
//   3. Autenticación de terminal (401/403 revocación o credencial inválida)

export const CONNECTIVITY_STATUS = {
  ONLINE: 'ONLINE',
  OFFLINE: 'OFFLINE',
  CHECKING: 'CHECKING'
};

export const RETRY_DELAYS_MS = [2000, 6000, 15000];
export const OFFLINE_POLL_INTERVAL_MS = 60000;
export const DEGRADED_BACKOFF_STEPS_MS = [15000, 30000, 60000, 120000, 300000];
const MAX_RETRY_AFTER_MS = 30 * 60 * 1000; // Cota superior segura de 30 min para Retry-After
const CHECK_CACHE_MS = 15000;
const CHECK_TIMEOUT_MS = 3000;
const EVENT_DEDUP_WINDOW_MS = 1200;
const DEFAULT_SUPABASE_URL = 'https://qtixbiikhvhzwshfgyeo.supabase.co';
const AD_CONFIG_STORAGE_KEY = 'kioscoprox_ad_config';
const BACKEND_DEGRADED_STORAGE_KEY = 'kioscoprox_backend_degraded_state';

function getConfiguredSupabaseUrl() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(AD_CONFIG_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.supabaseUrl || parsed?.apiUrl) {
          return String(parsed.supabaseUrl || parsed.apiUrl).replace(/\/+$/, '');
        }
      }
    }
  } catch (e) {}
  return DEFAULT_SUPABASE_URL;
}

/**
 * Parsea la cabecera HTTP Retry-After (segundos enteros o fecha HTTP) a milisegundos acotados.
 */
export function parseRetryAfterMs(retryAfterHeader) {
  if (retryAfterHeader === null || retryAfterHeader === undefined) return 0;
  const raw = String(retryAfterHeader).trim();
  if (!raw) return 0;

  if (/^\d+(\.\d+)?$/.test(raw)) {
    const secs = Number(raw);
    if (Number.isFinite(secs) && secs > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(1000, Math.round(secs * 1000)));
    }
    return 0;
  }

  const parsedDate = Date.parse(raw);
  if (Number.isFinite(parsedDate)) {
    const delta = parsedDate - Date.now();
    if (delta > 0) {
      return Math.min(MAX_RETRY_AFTER_MS, Math.max(1000, delta));
    }
  }
  return 0;
}

let currentStatus =
  typeof navigator !== 'undefined' && navigator.onLine
    ? CONNECTIVITY_STATUS.CHECKING
    : CONNECTIVITY_STATUS.OFFLINE;

let isChecking = false;
let isSuspended = false;
let lastCheckTime = 0;
let lastRecoveryTriggerAt = 0;
let powerEpoch = 0;
let activeCheckController = null;
let activeCheckPromise = null;
let retryTimerId = null;
let retryStepIndex = 0;
let offlinePollTimerId = null;
let initialCheckTimerId = null;
let degradedCooldownTimerId = null;
let listenersInitialized = false;
let cleanupBindings = [];

// Eje 2: Disponibilidad efectiva del backend (independiente del ping OPTIONS)
let backendOpSeqCounter = 0;
let backendHealth = 'HEALTHY'; // 'HEALTHY' | 'DEGRADED'
let degradedServiceName = null;
let degradedSinceOpSeq = 0;
let degradedConsecutiveFailures = 0;
let degradedCooldownUntil = 0;
let degradedProbeInFlight = false;

let lastMeta = {
  reachable: false,
  backendAvailable: false,
  statusCode: 0,
  reason: 'INIT',
  checkedAt: 0,
  degradedCooldownUntil: 0,
  terminalAuthStatus: 'OK',
  terminalAuthStatusCode: null,
  terminalAuthDetail: ''
};

const listeners = new Set();
const recoveryListeners = new Set();
const probeDueListeners = new Set();

function persistDegradedState() {
  try {
    if (typeof localStorage === 'undefined') return;
    if (backendHealth === 'DEGRADED') {
      localStorage.setItem(BACKEND_DEGRADED_STORAGE_KEY, JSON.stringify({
        backendHealth,
        degradedServiceName,
        degradedConsecutiveFailures,
        degradedCooldownUntil,
        statusCode: lastMeta.statusCode,
        reason: lastMeta.reason
      }));
    } else {
      localStorage.removeItem(BACKEND_DEGRADED_STORAGE_KEY);
    }
  } catch (e) {}
}

function hydrateDegradedStateFromStorage() {
  try {
    if (typeof localStorage === 'undefined') return;
    const raw = localStorage.getItem(BACKEND_DEGRADED_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && parsed.backendHealth === 'DEGRADED') {
      backendHealth = 'DEGRADED';
      degradedServiceName = parsed.degradedServiceName || 'terminal-sync';
      degradedConsecutiveFailures = Number(parsed.degradedConsecutiveFailures) || 1;
      // Al reabrir la app tras un reinicio, respetar cooldown restante si todavía está vigente
      degradedCooldownUntil = Number(parsed.degradedCooldownUntil) || 0;
      degradedSinceOpSeq = backendOpSeqCounter;
      currentStatus = CONNECTIVITY_STATUS.OFFLINE;
      lastMeta = {
        ...lastMeta,
        backendAvailable: false,
        statusCode: Number(parsed.statusCode) || 503,
        reason: parsed.reason || 'BACKEND_DEGRADED',
        degradedCooldownUntil
      };
    }
  } catch (e) {}
}

function notifyListeners(status) {
  listeners.forEach(fn => {
    try {
      fn(status);
    } catch (e) {
      console.error('[ConnectivityService] Error en listener:', e);
    }
  });
}

function notifyRecovery(meta) {
  recoveryListeners.forEach(fn => {
    try {
      fn(meta);
    } catch (e) {
      console.error('[ConnectivityService] Error en recovery listener:', e);
    }
  });
}

function notifyProbeDue(meta) {
  probeDueListeners.forEach(fn => {
    try {
      fn(meta);
    } catch (e) {
      console.error('[ConnectivityService] Error en probeDue listener:', e);
    }
  });
}

function clearRetrySchedule() {
  if (retryTimerId !== null) {
    clearTimeout(retryTimerId);
    retryTimerId = null;
  }
  retryStepIndex = 0;
}

function clearOfflinePoll() {
  if (offlinePollTimerId !== null) {
    clearInterval(offlinePollTimerId);
    offlinePollTimerId = null;
  }
}

function clearDegradedCooldownTimer() {
  if (degradedCooldownTimerId !== null) {
    clearTimeout(degradedCooldownTimerId);
    degradedCooldownTimerId = null;
  }
}

function scheduleDegradedCooldownWakeup() {
  clearDegradedCooldownTimer();
  if (isSuspended || backendHealth !== 'DEGRADED') return;
  const remaining = Math.max(0, degradedCooldownUntil - Date.now());
  if (remaining === 0) return;

  degradedCooldownTimerId = setTimeout(() => {
    degradedCooldownTimerId = null;
    if (isSuspended || backendHealth !== 'DEGRADED') return;
    // La expiración del cooldown NO declara el backend recuperado: solo habilita una nueva comprobación operativa
    if (!degradedProbeInFlight && lastMeta.reachable) {
      notifyProbeDue({ reason: 'degraded_cooldown_expired', service: degradedServiceName || 'terminal-sync' });
    }
  }, remaining + 25);
}

function abortActiveCheck() {
  if (activeCheckController) {
    try {
      activeCheckController.abort();
    } catch (e) {}
    activeCheckController = null;
  }
}

function ensureOfflinePoll() {
  if (isSuspended || currentStatus === CONNECTIVITY_STATUS.ONLINE) {
    clearOfflinePoll();
    return;
  }
  if (offlinePollTimerId !== null) return;
  offlinePollTimerId = setInterval(() => {
    if (isSuspended || currentStatus === CONNECTIVITY_STATUS.ONLINE) {
      clearOfflinePoll();
      return;
    }
    checkRealConnectivity(true, { reason: 'offline_poll', bypassNavigatorHint: true });
  }, OFFLINE_POLL_INTERVAL_MS);
}

function scheduleNextRetry(triggerReason, expectedEpoch) {
  if (isSuspended || currentStatus === CONNECTIVITY_STATUS.ONLINE) {
    clearRetrySchedule();
    return;
  }
  if (backendHealth === 'DEGRADED') {
    // En degradación de backend manda el backoff de degradación, no la ráfaga rápida de 2s/6s/15s
    clearRetrySchedule();
    scheduleDegradedCooldownWakeup();
    ensureOfflinePoll();
    return;
  }
  if (retryTimerId !== null) return;
  if (retryStepIndex >= RETRY_DELAYS_MS.length) {
    ensureOfflinePoll();
    return;
  }

  const delay = RETRY_DELAYS_MS[retryStepIndex];
  retryStepIndex += 1;

  retryTimerId = setTimeout(async () => {
    retryTimerId = null;
    if (isSuspended || expectedEpoch !== powerEpoch || currentStatus === CONNECTIVITY_STATUS.ONLINE) {
      return;
    }
    const ok = await checkRealConnectivity(true, {
      reason: `${triggerReason}_retry_${retryStepIndex}`,
      bypassNavigatorHint: true
    });
    if (!ok && !isSuspended && expectedEpoch === powerEpoch) {
      scheduleNextRetry(triggerReason, expectedEpoch);
    }
  }, delay);
}

function classifyGatewayPingResponse(statusCode) {
  if (statusCode >= 200 && statusCode < 300) {
    return { isOk: true, reachable: true, reason: 'OK' };
  }
  if (statusCode === 429) {
    return { isOk: false, reachable: true, reason: 'RATE_LIMITED' };
  }
  if (statusCode === 401 || statusCode === 403) {
    return { isOk: false, reachable: true, reason: 'AUTH_ERROR' };
  }
  return {
    isOk: false,
    reachable: true,
    reason: statusCode >= 500 ? 'BACKEND_ERROR' : 'BACKEND_UNAVAILABLE'
  };
}

/**
 * Obtiene una secuencia monotónica para identificar el instante de inicio de una operación real.
 */
export function nextBackendOpSeq() {
  backendOpSeqCounter += 1;
  return backendOpSeqCounter;
}

/**
 * Registra degradación real del backend (ej. HTTP 503/500/502/504 o 429 en operaciones reales).
 * Un OPTIONS 200 posterior NO podrá limpiar este estado hasta que una operación real confirme 2xx.
 */
export function reportBackendServiceDegraded({
  statusCode = 503,
  retryAfterMs = 0,
  detail = '',
  service = 'terminal-sync',
  opSeq = null
} = {}) {
  const effectiveSeq = typeof opSeq === 'number' && opSeq > 0 ? opSeq : nextBackendOpSeq();
  degradedProbeInFlight = false;
  backendHealth = 'DEGRADED';
  degradedServiceName = service;
  degradedSinceOpSeq = Math.max(degradedSinceOpSeq, effectiveSeq);
  degradedConsecutiveFailures += 1;

  const stepIdx = Math.min(degradedConsecutiveFailures - 1, DEGRADED_BACKOFF_STEPS_MS.length - 1);
  const backoffMs = DEGRADED_BACKOFF_STEPS_MS[stepIdx];
  const waitMs = Math.max(backoffMs, Number(retryAfterMs) || 0);
  degradedCooldownUntil = Date.now() + waitMs;

  const prevStatus = currentStatus;
  currentStatus = CONNECTIVITY_STATUS.OFFLINE;
  lastMeta = {
    ...lastMeta,
    reachable: true,
    backendAvailable: false,
    statusCode: Number(statusCode) || 503,
    reason: Number(statusCode) === 429 ? 'RATE_LIMITED' : 'BACKEND_DEGRADED',
    detail: detail || '',
    degradedCooldownUntil,
    checkedAt: Date.now()
  };

  persistDegradedState();
  clearRetrySchedule();
  scheduleDegradedCooldownWakeup();
  ensureOfflinePoll();

  if (prevStatus !== CONNECTIVITY_STATUS.OFFLINE) {
    notifyListeners(CONNECTIVITY_STATUS.OFFLINE);
  }
}

/**
 * Confirma recuperación operativa efectiva del backend mediante una operación real 2xx.
 * Descarta respuestas tardías (opSeq < degradedSinceOpSeq) o de otro servicio no afectado.
 */
export function reportBackendServiceHealthy({ opSeq = null, service = 'terminal-sync' } = {}) {
  if (isSuspended) return false;

  if (backendHealth === 'DEGRADED') {
    // No permitir que otro servicio distinto oculte una degradación vigente
    if (degradedServiceName && service && service !== degradedServiceName) {
      return false;
    }
    // No permitir que una respuesta tardía iniciada ANTES de la degradación limpie el estado degradado
    if (typeof opSeq === 'number' && opSeq < degradedSinceOpSeq) {
      return false;
    }
  }

  const wasDegraded = backendHealth === 'DEGRADED';
  const prevStatus = currentStatus;

  degradedProbeInFlight = false;
  backendHealth = 'HEALTHY';
  degradedServiceName = null;
  degradedConsecutiveFailures = 0;
  degradedCooldownUntil = 0;
  clearDegradedCooldownTimer();
  clearRetrySchedule();
  clearOfflinePoll();
  persistDegradedState();

  currentStatus = CONNECTIVITY_STATUS.ONLINE;
  lastMeta = {
    ...lastMeta,
    reachable: true,
    backendAvailable: true,
    statusCode: 200,
    reason: 'OK',
    degradedCooldownUntil: 0,
    checkedAt: Date.now()
  };
  lastCheckTime = Date.now();

  if (prevStatus !== CONNECTIVITY_STATUS.ONLINE) {
    notifyListeners(CONNECTIVITY_STATUS.ONLINE);
    notifyRecovery({
      reason: wasDegraded ? 'backend_recovered' : 'operation_success',
      status: CONNECTIVITY_STATUS.ONLINE,
      transitionedFrom: prevStatus,
      epoch: powerEpoch
    });
  }
  return true;
}

export function isBackendDegraded() {
  return backendHealth === 'DEGRADED';
}

export function getBackendCooldownRemainingMs() {
  if (backendHealth !== 'DEGRADED') return 0;
  return Math.max(0, degradedCooldownUntil - Date.now());
}

/**
 * Indica si se permite ejecutar una operación operativa real contra el backend.
 * - En HEALTHY: permitido (si no está suspendido ni bloqueado por 401/403).
 * - En DEGRADED: bloqueado mientras dure el cooldown; al expirar permite exactamente 1 probe deduplicado.
 */
export function canAttemptBackendRequest() {
  if (isSuspended) return false;
  if (lastMeta.terminalAuthStatus === 'REVOKED_OR_INVALID') return false;
  if (backendHealth !== 'DEGRADED') return true;
  if (Date.now() < degradedCooldownUntil) return false;
  return !degradedProbeInFlight;
}

export function acquireBackendProbeSlot() {
  if (backendHealth !== 'DEGRADED') return true;
  if (Date.now() < degradedCooldownUntil) return false;
  if (degradedProbeInFlight) return false;
  degradedProbeInFlight = true;
  return true;
}

export function releaseBackendProbeSlot() {
  degradedProbeInFlight = false;
}

/**
 * Comprobación liviana de alcanzabilidad de red/gateway mediante OPTIONS (sin consultas SQL).
 * REGLA CRÍTICA: un OPTIONS 200 jamás borra una degradación operativa vigente del backend.
 */
export async function checkRealConnectivity(force = false, options = {}) {
  const {
    reason = 'manual',
    bypassNavigatorHint = force,
    notifyRecoveryOnOnline = false
  } = options;

  if (isSuspended) {
    return false;
  }

  const now = Date.now();
  if (!force && (now - lastCheckTime < CHECK_CACHE_MS) && currentStatus !== CONNECTIVITY_STATUS.CHECKING) {
    return currentStatus === CONNECTIVITY_STATUS.ONLINE;
  }

  if (!bypassNavigatorHint && typeof navigator !== 'undefined' && !navigator.onLine) {
    const prev = currentStatus;
    currentStatus = CONNECTIVITY_STATUS.OFFLINE;
    lastMeta = {
      ...lastMeta,
      reachable: false,
      backendAvailable: false,
      statusCode: 0,
      reason: 'NAVIGATOR_OFFLINE',
      checkedAt: now
    };
    if (prev !== currentStatus) {
      notifyListeners(currentStatus);
    }
    ensureOfflinePoll();
    return false;
  }

  if (isChecking && activeCheckPromise) {
    if (!force) {
      return activeCheckPromise;
    }
    abortActiveCheck();
  }

  const myEpoch = powerEpoch;
  const controller = new AbortController();
  activeCheckController = controller;
  isChecking = true;

  const checkPromise = (async () => {
    let timeoutId = null;
    let timedOut = false;
    try {
      const baseUrl = getConfiguredSupabaseUrl();
      const pingUrl = `${baseUrl}/functions/v1/terminal-sync/campaigns`;

      timeoutId = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, CHECK_TIMEOUT_MS);

      const response = await fetch(pingUrl, {
        method: 'OPTIONS',
        cache: 'no-store',
        signal: controller.signal
      });

      clearTimeout(timeoutId);
      timeoutId = null;

      if (isSuspended || myEpoch !== powerEpoch) {
        return false;
      }

      const classified = classifyGatewayPingResponse(response.status);
      const prevStatus = currentStatus;
      lastCheckTime = Date.now();

      // REGLA CRÍTICA: Si el backend fue marcado DEGRADED por una operación real fallida (ej. DB 503),
      // un OPTIONS 200 confirma alcanzabilidad de red, pero NO declara el servicio recuperado ni ONLINE.
      if (classified.isOk && backendHealth === 'DEGRADED') {
        lastMeta = {
          ...lastMeta,
          reachable: true,
          backendAvailable: false,
          checkedAt: Date.now()
        };
        currentStatus = CONNECTIVITY_STATUS.OFFLINE;
        if (prevStatus !== CONNECTIVITY_STATUS.OFFLINE) {
          notifyListeners(CONNECTIVITY_STATUS.OFFLINE);
        }
        ensureOfflinePoll();
        // Si ya expiró el cooldown de degradación, permitir 1 comprobación operativa real (no declarar ONLINE aún)
        if (Date.now() >= degradedCooldownUntil && !degradedProbeInFlight && lastMeta.terminalAuthStatus !== 'REVOKED_OR_INVALID') {
          notifyProbeDue({ reason: `${reason}_probe_due`, service: degradedServiceName || 'terminal-sync' });
        } else {
          scheduleDegradedCooldownWakeup();
        }
        return false;
      }

      const newStatus = classified.isOk ? CONNECTIVITY_STATUS.ONLINE : CONNECTIVITY_STATUS.OFFLINE;

      lastMeta = {
        ...lastMeta,
        reachable: classified.reachable,
        backendAvailable: classified.isOk,
        statusCode: response.status,
        reason: classified.reason,
        checkedAt: Date.now()
      };
      currentStatus = newStatus;

      if (classified.isOk) {
        clearRetrySchedule();
        clearOfflinePoll();
        if (prevStatus !== CONNECTIVITY_STATUS.ONLINE) {
          notifyListeners(CONNECTIVITY_STATUS.ONLINE);
          notifyRecovery({ reason, status: CONNECTIVITY_STATUS.ONLINE, transitionedFrom: prevStatus, epoch: myEpoch });
        } else if (notifyRecoveryOnOnline) {
          notifyRecovery({ reason, status: CONNECTIVITY_STATUS.ONLINE, transitionedFrom: prevStatus, epoch: myEpoch });
        }
      } else {
        if (prevStatus !== CONNECTIVITY_STATUS.OFFLINE) {
          notifyListeners(CONNECTIVITY_STATUS.OFFLINE);
        }
        ensureOfflinePoll();
      }

      return classified.isOk;
    } catch (err) {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
        timeoutId = null;
      }

      if (isSuspended || myEpoch !== powerEpoch) {
        return false;
      }

      const prevStatus = currentStatus;
      currentStatus = CONNECTIVITY_STATUS.OFFLINE;
      lastMeta = {
        ...lastMeta,
        reachable: false,
        backendAvailable: false,
        statusCode: 0,
        reason: timedOut ? 'TIMEOUT' : 'NETWORK_ERROR',
        checkedAt: Date.now()
      };
      lastCheckTime = Date.now();

      if (prevStatus !== CONNECTIVITY_STATUS.OFFLINE) {
        notifyListeners(CONNECTIVITY_STATUS.OFFLINE);
      }
      ensureOfflinePoll();
      return false;
    } finally {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      if (activeCheckController === controller) {
        activeCheckController = null;
        isChecking = false;
        activeCheckPromise = null;
      }
    }
  })();

  activeCheckPromise = checkPromise;
  return checkPromise;
}

/**
 * Orquesta una comprobación de recuperación deduplicada con backoff controlado (2s, 6s, 15s)
 */
export async function triggerConnectivityRecovery(reason = 'recovery', { checkEvenIfOnline = false } = {}) {
  if (isSuspended) return false;

  if (!checkEvenIfOnline && currentStatus === CONNECTIVITY_STATUS.ONLINE && backendHealth === 'HEALTHY') {
    return true;
  }

  const now = Date.now();
  if (!checkEvenIfOnline && (now - lastRecoveryTriggerAt < EVENT_DEDUP_WINDOW_MS)) {
    return currentStatus === CONNECTIVITY_STATUS.ONLINE;
  }
  if (checkEvenIfOnline && (now - lastRecoveryTriggerAt < EVENT_DEDUP_WINDOW_MS) && isChecking) {
    return activeCheckPromise || (currentStatus === CONNECTIVITY_STATUS.ONLINE);
  }

  lastRecoveryTriggerAt = now;
  clearRetrySchedule();
  const expectedEpoch = powerEpoch;

  const ok = await checkRealConnectivity(true, {
    reason,
    bypassNavigatorHint: true,
    notifyRecoveryOnOnline: checkEvenIfOnline
  });

  if (!ok && !isSuspended && expectedEpoch === powerEpoch) {
    scheduleNextRetry(reason, expectedEpoch);
  }

  return ok;
}

/**
 * Manejador centralizado de eventos de energía del SO (suspend / resume / unlock-screen)
 */
export function handleSystemPowerEvent(eventPayload) {
  const type = typeof eventPayload === 'string' ? eventPayload : eventPayload?.type;
  if (!type) return;

  if (type === 'suspend') {
    isSuspended = true;
    powerEpoch += 1;
    degradedProbeInFlight = false;
    abortActiveCheck();
    clearRetrySchedule();
    clearOfflinePoll();
    clearDegradedCooldownTimer();
    isChecking = false;
    activeCheckPromise = null;
    return;
  }

  if (type === 'resume' || type === 'unlock-screen') {
    const wasSuspended = isSuspended;
    isSuspended = false;
    if (wasSuspended) {
      powerEpoch += 1;
    }
    triggerConnectivityRecovery(type, { checkEvenIfOnline: true });
  }
}

/**
 * Registra un fallo de autenticación/revocación de terminal (401/403)
 * SIN confundirlo con pérdida de Internet ni con degradación 5xx.
 */
export function reportTerminalAuthFailure(statusCode, detail = '') {
  lastMeta = {
    ...lastMeta,
    terminalAuthStatus: 'REVOKED_OR_INVALID',
    terminalAuthStatusCode: statusCode || 401,
    terminalAuthDetail: detail || ''
  };
}

export function clearTerminalAuthFailure() {
  if (lastMeta.terminalAuthStatus !== 'OK') {
    lastMeta = {
      ...lastMeta,
      terminalAuthStatus: 'OK',
      terminalAuthStatusCode: null,
      terminalAuthDetail: ''
    };
  }
}

export function isTerminalAuthBlocked() {
  return lastMeta.terminalAuthStatus === 'REVOKED_OR_INVALID';
}

export function getConnectivityEpoch() {
  return powerEpoch;
}

export function isSystemSuspended() {
  return isSuspended;
}

export function getLastConnectivityMeta() {
  return { ...lastMeta, backendHealth, degradedCooldownUntil };
}

export function getConnectivityStatus() {
  return currentStatus;
}

export function isOnline() {
  return currentStatus === CONNECTIVITY_STATUS.ONLINE && backendHealth === 'HEALTHY';
}

export function subscribeConnectivity(listener) {
  listeners.add(listener);
  listener(currentStatus);
  return () => listeners.delete(listener);
}

export function subscribeConnectivityRecovery(listener) {
  recoveryListeners.add(listener);
  return () => recoveryListeners.delete(listener);
}

export function subscribeBackendProbeDue(listener) {
  probeDueListeners.add(listener);
  return () => probeDueListeners.delete(listener);
}

export function initConnectivityListeners() {
  if (listenersInitialized || typeof window === 'undefined') return;
  listenersInitialized = true;

  hydrateDegradedStateFromStorage();

  const onOnline = () => {
    isSuspended = false;
    triggerConnectivityRecovery('window_online', { checkEvenIfOnline: false });
  };

  const onOffline = () => {
    const prev = currentStatus;
    abortActiveCheck();
    clearRetrySchedule();
    clearDegradedCooldownTimer();
    currentStatus = CONNECTIVITY_STATUS.OFFLINE;
    lastMeta = {
      ...lastMeta,
      reachable: false,
      backendAvailable: false,
      statusCode: 0,
      reason: 'WINDOW_OFFLINE',
      checkedAt: Date.now()
    };
    if (prev !== CONNECTIVITY_STATUS.OFFLINE) {
      notifyListeners(CONNECTIVITY_STATUS.OFFLINE);
    }
    ensureOfflinePoll();
  };

  const onFocus = () => {
    if (!isSuspended && currentStatus !== CONNECTIVITY_STATUS.ONLINE) {
      triggerConnectivityRecovery('window_focus', { checkEvenIfOnline: false });
    }
  };

  const onVisibilityChange = () => {
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      !isSuspended &&
      currentStatus !== CONNECTIVITY_STATUS.ONLINE
    ) {
      triggerConnectivityRecovery('visibility_visible', { checkEvenIfOnline: false });
    }
  };

  window.addEventListener('online', onOnline);
  window.addEventListener('offline', onOffline);
  window.addEventListener('focus', onFocus);
  cleanupBindings.push(() => window.removeEventListener('online', onOnline));
  cleanupBindings.push(() => window.removeEventListener('offline', onOffline));
  cleanupBindings.push(() => window.removeEventListener('focus', onFocus));

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibilityChange);
    cleanupBindings.push(() => document.removeEventListener('visibilitychange', onVisibilityChange));
  }

  if (window.api && typeof window.api.onSystemPowerEvent === 'function') {
    const unsubPower = window.api.onSystemPowerEvent(handleSystemPowerEvent);
    if (typeof unsubPower === 'function') {
      cleanupBindings.push(unsubPower);
    }
  }

  initialCheckTimerId = setTimeout(() => {
    initialCheckTimerId = null;
    if (!isSuspended) {
      checkRealConnectivity(true, { reason: 'initial_boot', bypassNavigatorHint: false });
    }
  }, 800);
}

export function cleanupConnectivityListeners() {
  if (initialCheckTimerId !== null) {
    clearTimeout(initialCheckTimerId);
    initialCheckTimerId = null;
  }
  abortActiveCheck();
  clearRetrySchedule();
  clearOfflinePoll();
  clearDegradedCooldownTimer();
  while (cleanupBindings.length > 0) {
    const fn = cleanupBindings.pop();
    try {
      fn();
    } catch (e) {}
  }
  listenersInitialized = false;
}

export function __resetConnectivityForTests(initialStatus = CONNECTIVITY_STATUS.OFFLINE) {
  cleanupConnectivityListeners();
  listeners.clear();
  recoveryListeners.clear();
  probeDueListeners.clear();
  currentStatus = initialStatus;
  isChecking = false;
  isSuspended = false;
  lastCheckTime = 0;
  lastRecoveryTriggerAt = 0;
  powerEpoch = 0;
  backendOpSeqCounter = 0;
  backendHealth = 'HEALTHY';
  degradedServiceName = null;
  degradedSinceOpSeq = 0;
  degradedConsecutiveFailures = 0;
  degradedCooldownUntil = 0;
  degradedProbeInFlight = false;
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(BACKEND_DEGRADED_STORAGE_KEY);
  } catch (e) {}
  lastMeta = {
    reachable: initialStatus === CONNECTIVITY_STATUS.ONLINE,
    backendAvailable: initialStatus === CONNECTIVITY_STATUS.ONLINE,
    statusCode: initialStatus === CONNECTIVITY_STATUS.ONLINE ? 200 : 0,
    reason: 'TEST_RESET',
    checkedAt: 0,
    degradedCooldownUntil: 0,
    terminalAuthStatus: 'OK',
    terminalAuthStatusCode: null,
    terminalAuthDetail: ''
  };
}

export function __setDegradedCooldownForTests(cooldownUntilMs) {
  degradedCooldownUntil = cooldownUntilMs;
  lastMeta = { ...lastMeta, degradedCooldownUntil };
}

export function __getInternalTimersStateForTests() {
  return {
    listenersInitialized,
    bindingCount: cleanupBindings.length,
    hasRetryTimer: retryTimerId !== null,
    retryStepIndex,
    hasOfflinePoll: offlinePollTimerId !== null,
    hasDegradedTimer: degradedCooldownTimerId !== null,
    isChecking,
    isSuspended,
    powerEpoch,
    backendHealth,
    degradedConsecutiveFailures,
    degradedCooldownUntil,
    degradedProbeInFlight
  };
}

if (typeof window !== 'undefined') {
  initConnectivityListeners();
}
