import { generateWhatsAppMessage, calculateDiscount, extractB2BMetadata, getCampaignStatus, generateCampaignCode } from '../utils/b2bUtils.js';
import { enqueueOutbox, flushOutbox, getOutbox } from './syncService.js';
import { sendTerminalRegister, getStoredTerminalToken, getTerminalSyncUrl } from './terminalIdentityService.js';
import { getInstallationId } from './installationService.js';
import { APP_VERSION } from '../constants/version.js';
import { getRemoteBusinessType } from '../utils/businessTypes.js';

const CACHE_KEYS = {
  CAMPAIGNS: 'kioscoprox_offers_cache',
  PENDING_EVENTS: 'kioscoprox_pending_events',
  AD_CONFIG: 'kioscoprox_ad_config',
  IMPRESSIONS_COUNT: 'kioscoprox_daily_impressions',
  MERCHANT_REGISTRATION: 'kioscoprox_merchant_registration',
  PENDING_MERCHANT_SYNC: 'kioscoprox_pending_merchant_sync'
};

const DEFAULT_SUPABASE_URL = 'https://qtixbiikhvhzwshfgyeo.supabase.co';

// Obtener configuración remota de publicidad
export function getAdConfig() {
  try {
    const raw = localStorage.getItem(CACHE_KEYS.AD_CONFIG);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        supabaseUrl: parsed.supabaseUrl || parsed.apiUrl || DEFAULT_SUPABASE_URL,
        supabaseKey: parsed.supabaseKey || parsed.apiKey || '',
        apiUrl: parsed.apiUrl || parsed.supabaseUrl || DEFAULT_SUPABASE_URL,
        apiKey: parsed.apiKey || parsed.supabaseKey || '',
        enabled: parsed.enabled !== false,
        syncIntervalMinutes: parsed.syncIntervalMinutes || 15,
        useTerminalSyncCampaigns: parsed.useTerminalSyncCampaigns === true
      };
    }
  } catch (e) {}

  return { 
    supabaseUrl: DEFAULT_SUPABASE_URL, 
    supabaseKey: '', 
    apiUrl: DEFAULT_SUPABASE_URL, 
    apiKey: '', 
    enabled: true, 
    syncIntervalMinutes: 15,
    useTerminalSyncCampaigns: false
  };
}

// Guardar configuración de publicidad
export function setAdConfig(config) {
  try {
    localStorage.setItem(CACHE_KEYS.AD_CONFIG, JSON.stringify(config));
    // Limpiar caché viejo para forzar descarga limpia de Supabase
    localStorage.removeItem(CACHE_KEYS.CAMPAIGNS);
  } catch (e) {
    console.error('[AdSyncEngine] Error al guardar config:', e);
  }
}

// Obtener campañas almacenadas en caché
export function getCachedCampaigns() {
  try {
    const raw = localStorage.getItem(CACHE_KEYS.CAMPAIGNS);
    if (raw !== null) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed;
      }
    }
  } catch (e) {
    console.warn('[AdSyncEngine] Error al leer caché de ofertas:', e);
  }
  return [];
}

// Guardar campañas en caché
export function setCachedCampaigns(campaigns) {
  try {
    localStorage.setItem(CACHE_KEYS.CAMPAIGNS, JSON.stringify(campaigns));
  } catch (e) {
    console.error('[AdSyncEngine] Error al guardar en caché:', e);
  }
}

// Sincronizar campañas desde Supabase (Online Espejo 1 a 1)
export async function syncCampaignsRemotely(merchantInfo = {}) {
  let config = getAdConfig();
  
  if (!config.enabled) {
    return getCachedCampaigns();
  }

  // 1. Cargar desde ad_config.json estático si existe
  let supabaseUrl = config.supabaseUrl || DEFAULT_SUPABASE_URL;
  let supabaseKey = config.supabaseKey;

  if (!supabaseKey) {
    try {
      const resp = await fetch('/ad_config.json');
      if (resp.ok) {
        const staticCfg = await resp.json();
        if (staticCfg.supabaseUrl) supabaseUrl = staticCfg.supabaseUrl;
        if (staticCfg.supabaseKey) supabaseKey = staticCfg.supabaseKey;
      }
    } catch (e) {
      try {
        const staticCfg = await import('../../public/ad_config.json', { with: { type: 'json' } }).then(m => m.default || m);
        if (staticCfg.supabaseUrl) supabaseUrl = staticCfg.supabaseUrl;
        if (staticCfg.supabaseKey) supabaseKey = staticCfg.supabaseKey;
      } catch (err) {
        console.warn('No se pudo cargar ad_config.json local', err);
      }
    }
  }

  const isValidKey = supabaseKey && !supabaseKey.includes('...') && supabaseKey.length > 15;

  if (supabaseUrl && isValidKey && navigator.onLine) {
    try {
      const useTerminalSync = config.useTerminalSyncCampaigns === true;
      let endpoint;
      const reqHeaders = {
        'Accept': 'application/json'
      };

      if (useTerminalSync) {
        const terminalSyncUrl = getTerminalSyncUrl();
        endpoint = `${terminalSyncUrl}/campaigns`;
        const installationId = merchantInfo?.installationId || getInstallationId();
        const terminalToken = await getStoredTerminalToken();

        if (!installationId || !terminalToken) {
          console.warn('[AdSyncEngine] Sin credencial de terminal activa para terminal-sync/campaigns. Preservando caché local.');
          return getCachedCampaigns();
        }

        reqHeaders['Content-Type'] = 'application/json';
        reqHeaders['x-terminal-id'] = installationId;
        reqHeaders['x-terminal-token'] = terminalToken;
        if (supabaseKey) {
          reqHeaders['apikey'] = supabaseKey;
          reqHeaders['Authorization'] = `Bearer ${supabaseKey}`;
        }
      } else {
        const baseUrl = supabaseUrl.replace(/\/$/, '');
        endpoint = baseUrl.includes('/rest/v1') 
          ? `${baseUrl}/campaigns?select=*`
          : `${baseUrl}/rest/v1/campaigns?select=*`;

        reqHeaders['apikey'] = supabaseKey;
        reqHeaders['Authorization'] = `Bearer ${supabaseKey}`;
      }

      const response = await fetch(endpoint, {
        headers: reqHeaders,
        cache: 'no-store'
      });

      if (response.ok) {
        const rawData = await response.json();
        if (Array.isArray(rawData)) {
          // Filtrar estrictamente solo las activas (usando cálculo unificado de estado)
          const activeOnly = rawData.filter(c => {
            if (c.deleted === true || c.status === 'deleted') return false;
            const st = (c.status || 'active').toLowerCase();
            if (st === 'paused' || st === 'draft') return false;

            const { meta } = extractB2BMetadata(c.description);
            const start = (meta && meta.startDate) ? meta.startDate : (c.start_date || c.startDate || null);
            const end = (meta && meta.endDate) ? meta.endDate : (c.end_date || c.endDate || null);

            const computedStatus = getCampaignStatus({
              ...c,
              startDate: start,
              endDate: end
            });

            return computedStatus === 'active';
          });

          // Mapeo directo de Supabase PostgreSQL a React UI
          const mappedCampaigns = activeOnly.map(c => {
            const { cleanDescription, meta } = extractB2BMetadata(c.description);
            const disc = calculateDiscount(c.price, c.regular_price || c.regularPrice);
            return {
              id: c.id,
              advertiserId: c.advertiser_id || c.advertiserId,
              title: c.title,
              description: cleanDescription,
              category: c.category || 'General',
              type: c.type || 'oferta',
              supplierId: c.supplier_id || c.supplierId || '',
              supplierName: c.supplier_name || c.supplierName || 'Mayorista B2B',
              price: c.price,
              regularPrice: c.regular_price || c.regularPrice,
              unitPrice: c.unit_price || c.unitPrice,
              badgeText: disc.isValid ? disc.badgeText : (c.badge_text || c.badgeText || null),
              savings: disc.savings,
              formattedSavings: disc.formattedSavings,
              imageUrl: c.image_url || c.imageUrl,
              logoUrl: c.logo_url || c.logoUrl,
              campaignCode: c.campaign_code || c.campaignCode || generateCampaignCode(c.id),
              ctaText: c.cta_text || c.ctaText || 'Pedir por WhatsApp',
              whatsappNumber: c.whatsapp_number || c.whatsappNumber,
              whatsappMessage: c.whatsapp_message || c.whatsappMessage || generateWhatsAppMessage(c.title, null, c.campaign_code || c.campaignCode || generateCampaignCode(c.id)),
              minPurchase: c.min_purchase || c.minPurchase || meta.minPurchase || null,
              minPurchaseType: meta.minPurchaseType || '$',
              conditions: c.conditions || meta.conditions || null,
              targetProvinces: meta.targetProvinces || c.target_provinces || c.targetProvinces || null,
              targetCities: meta.targetCities || c.target_cities || c.targetCities || null,
              rawDescription: c.description || '',
              startDate: meta.startDate !== undefined ? meta.startDate : (c.start_date || c.startDate || null),
              endDate: meta.endDate !== undefined ? meta.endDate : (c.end_date || c.endDate || null),
              status: c.status || 'active',
              priority: c.priority || 10,
              isSmartAdvertising: Boolean(c.is_smart_advertising_enabled || c.isSmartAdvertising || meta.isSmartAdvertising)
            };
          });

          // NOTA DE OPTIMIZACIÓN (Fase 1): Desacoplado el registro remoto del ciclo periódico de campañas.
          // El registro se gestiona exclusivamente al iniciar el POS, ante cambios de configuración o al recuperar conexión.

          setCachedCampaigns(mappedCampaigns);
          return mappedCampaigns;
        }
      }
    } catch (err) {
      console.warn('[AdSyncEngine] Error conectando a Supabase REST API:', err);
    }
  }

  return getCachedCampaigns();
}

// Registrar o actualizar información completa del comercio en Supabase
export async function registerMerchantRemotely(merchantInfo = {}) {
  if (import.meta.env?.DEV && typeof window !== 'undefined' && sessionStorage.getItem('kioscoprox_demo_active') === 'true') {
    return false;
  }
  // 1. Obtener respaldo de datos del comercio desde localStorage para complementar cualquier campo
  let localBiz = {};
  try {
    const rawBiz = localStorage.getItem('kioscoprox_business_config');
    if (rawBiz) localBiz = JSON.parse(rawBiz);
  } catch (e) {}

  let savedRegistration = {};
  try {
    const rawReg = localStorage.getItem(CACHE_KEYS.MERCHANT_REGISTRATION);
    if (rawReg) savedRegistration = JSON.parse(rawReg);
  } catch (e) {}

  const localActivation = localBiz.activationData || {};

  // Resolver campos priorizando datos reales no vacíos
  const mId = merchantInfo?.installationId 
    || savedRegistration?.installationId 
    || localBiz?.installationId 
    || 'PC-ANONIMO';

  const mName = merchantInfo?.storeName 
    || merchantInfo?.name 
    || savedRegistration?.storeName 
    || savedRegistration?.name 
    || localBiz?.storeName 
    || localBiz?.name 
    || localActivation?.negocio 
    || (mId !== 'PC-ANONIMO' ? `Kiosco ${mId}` : 'Kiosco Local');

  const mPlan = merchantInfo?.plan 
    || savedRegistration?.plan 
    || localBiz?.plan 
    || 'Básico';

  const mAddress = merchantInfo?.address 
    || savedRegistration?.address 
    || localBiz?.address 
    || localActivation?.direccion 
    || '';

  const mPhone = merchantInfo?.phone 
    || savedRegistration?.phone 
    || localBiz?.phone 
    || localActivation?.telefono 
    || '';

  const mInstaller = merchantInfo?.installer 
    || savedRegistration?.installer 
    || localActivation?.instalador 
    || '';

  const mCity = merchantInfo?.city 
    || savedRegistration?.city 
    || localBiz?.city 
    || localActivation?.ciudad 
    || '';

  const mIp = merchantInfo?.ip 
    || savedRegistration?.ip 
    || localActivation?.ip 
    || '';

  const mAppVersion = APP_VERSION;

  // Guardar en caché local persistente para que nunca se pierda
  const completeMerchantInfo = {
    installationId: mId,
    commerceId: merchantInfo?.commerceId || savedRegistration?.commerceId || localBiz?.commerceId || ('COMM-' + mId),
    storeName: mName,
    plan: mPlan,
    address: mAddress,
    phone: mPhone,
    installer: mInstaller,
    city: mCity,
    cityName: merchantInfo?.cityName || mCity,
    provinceCode: merchantInfo?.provinceCode || savedRegistration?.provinceCode || localBiz?.provinceCode || 'AR-D',
    provinceName: merchantInfo?.provinceName || savedRegistration?.provinceName || localBiz?.provinceName || 'San Luis',
    cityCode: merchantInfo?.cityCode || savedRegistration?.cityCode || localBiz?.cityCode || 'SL-CAPITAL',
    businessType: getRemoteBusinessType(merchantInfo?.businessType || localBiz?.businessType || 'kiosco'),
    ip: mIp,
    appVersion: mAppVersion,
    lastActive: new Date().toISOString()
  };

  try {
    localStorage.setItem(CACHE_KEYS.MERCHANT_REGISTRATION, JSON.stringify(completeMerchantInfo));
  } catch (e) {}

  // Encolar en Outbox centralizado para garantía de entrega con reintentos
  enqueueOutbox('MERCHANT_REGISTER', completeMerchantInfo);

  let config = getAdConfig();
  let supabaseUrl = config.supabaseUrl || DEFAULT_SUPABASE_URL;
  let supabaseKey = config.supabaseKey;

  if (!supabaseKey) {
    try {
      const staticCfg = await import('../../public/ad_config.json', { with: { type: 'json' } }).then(m => m.default || m);
      if (staticCfg.supabaseUrl) supabaseUrl = staticCfg.supabaseUrl;
      if (staticCfg.supabaseKey) supabaseKey = staticCfg.supabaseKey;
    } catch (e) {}
  }

  const isValidKey = supabaseKey && !supabaseKey.includes('...') && supabaseKey.length > 15;
  if (!supabaseUrl || !isValidKey || !navigator.onLine) {
    try {
      localStorage.setItem(CACHE_KEYS.PENDING_MERCHANT_SYNC, 'true');
    } catch(e) {}
    return false;
  }

  try {
    const res = await sendTerminalRegister(completeMerchantInfo);
    if (res.success) {
      try {
        localStorage.removeItem(CACHE_KEYS.PENDING_MERCHANT_SYNC);
      } catch(e) {}
      return true;
    } else {
      try {
        localStorage.setItem(CACHE_KEYS.PENDING_MERCHANT_SYNC, 'true');
      } catch(e) {}
      return false;
    }
  } catch (e) {
    console.warn('[AdSyncEngine] Error registrando comercio:', e);
    try {
      localStorage.setItem(CACHE_KEYS.PENDING_MERCHANT_SYNC, 'true');
    } catch(e2) {}
    return false;
  }
}

// Migración segura e idempotente de la cola legacy kioscoprox_pending_events al outbox unificado
export function migrateLegacyPendingEvents() {
  if (typeof window === 'undefined' || !window.localStorage) return 0;
  try {
    const rawEvents = localStorage.getItem(CACHE_KEYS.PENDING_EVENTS);
    if (!rawEvents) return 0;
    const legacyEvents = JSON.parse(rawEvents);
    if (!Array.isArray(legacyEvents) || legacyEvents.length === 0) {
      localStorage.removeItem(CACHE_KEYS.PENDING_EVENTS);
      return 0;
    }

    const currentOutbox = getOutbox();
    const existingOutboxEventIds = new Set(
      currentOutbox
        .filter(item => item.type === 'CAMPAIGN_EVENT' && item.payload && item.payload.eventId)
        .map(item => item.payload.eventId)
    );

    let migratedCount = 0;
    for (const evt of legacyEvents) {
      const eventId = evt.eventId || evt.id;
      if (eventId && !existingOutboxEventIds.has(eventId)) {
        enqueueOutbox('CAMPAIGN_EVENT', {
          eventId,
          campaignId: evt.campaignId,
          merchantId: evt.merchantId || 'PC-ANONIMO',
          eventType: evt.eventType,
          timestamp: evt.timestamp || new Date().toISOString()
        });
        existingOutboxEventIds.add(eventId);
        migratedCount++;
      }
    }

    // Limpiar cola legacy únicamente tras completar la incorporación exitosa
    localStorage.removeItem(CACHE_KEYS.PENDING_EVENTS);
    return migratedCount;
  } catch (err) {
    console.warn('[AdSyncEngine] Error durante migración de cola legacy:', err);
    return 0;
  }
}

// Migración automática al cargar el módulo
if (typeof window !== 'undefined') {
  try {
    migrateLegacyPendingEvents();
  } catch (e) {}
}

// Registrar métrica (Impresión, Clic, WhatsApp, Abrir Oferta)
export function trackAdEvent({ campaignId, merchantId, eventType }) {
  const eventObj = {
    eventId: 'evt-' + Date.now() + '-' + Math.random().toString(36).substring(2, 8),
    campaignId,
    merchantId: merchantId || 'PC-ANONIMO',
    eventType, // 'impression' | 'click' | 'whatsapp_click' | 'offer_open'
    timestamp: new Date().toISOString()
  };

  // Encolar exclusivamente en Outbox centralizado (eliminada la escritura redundante en PENDING_EVENTS)
  if (import.meta.env?.DEV && typeof window !== 'undefined' && sessionStorage.getItem('kioscoprox_demo_active') === 'true') {
    return eventObj;
  }
  enqueueOutbox('CAMPAIGN_EVENT', eventObj);

  // NOTA FASE 2: Eliminado el flushOutbox() inmediato en cada evento individual.
  // El Outbox se gestiona en lotes periódicamente cada 10 min o anticipadamente por umbral (>= 40 eventos).

  return eventObj;
}

// Compatibilidad con invocaciones legacy: migra pendientes si hubiese y delega a flushOutbox
export async function flushPendingEvents(merchantId) {
  if (!navigator.onLine) return;

  // Si hay una sincronización pendiente de datos del comercio, reintentarla ahora que hay red
  try {
    if (localStorage.getItem(CACHE_KEYS.PENDING_MERCHANT_SYNC) === 'true') {
      registerMerchantRemotely().catch(() => {});
    }
  } catch(e) {}

  migrateLegacyPendingEvents();
  return flushOutbox();
}

// Generar enlace WhatsApp con mensaje dinámico
export function buildWhatsAppUrl(phoneNumber, customMessage, campaignTitle, campaignCode) {
  if (!phoneNumber) return '#';
  let cleanNumber = String(phoneNumber).replace(/\D/g, '');
  if (!cleanNumber) return '#';

  // Normalizar números argentinos (si tiene 10 dígitos ej: 2664805745 le agregamos 549)
  if (cleanNumber.length === 10 && !cleanNumber.startsWith('54')) {
    cleanNumber = `549${cleanNumber}`;
  } else if (cleanNumber.length === 11 && cleanNumber.startsWith('0')) {
    cleanNumber = `549${cleanNumber.slice(1)}`;
  } else if (cleanNumber.length === 12 && cleanNumber.startsWith('54') && !cleanNumber.startsWith('549')) {
    cleanNumber = `549${cleanNumber.slice(2)}`;
  }

  const msg = generateWhatsAppMessage(campaignTitle, customMessage, campaignCode);
  return `https://api.whatsapp.com/send?phone=${cleanNumber}&text=${encodeURIComponent(msg)}`;
}
