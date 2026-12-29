// Helper puro y reutilizable para generación local de códigos QR de contacto B2B por WhatsApp.
// Reutiliza directamente buildWhatsAppUrl() y formatB2BOrderMessage() sin duplicar ni alterar su lógica.
// No invoca métricas, no realiza llamadas de red y no incorpora credenciales ni datos internos sensibles.

import { buildWhatsAppUrl } from '../services/adSyncEngine.js';
import { formatB2BOrderMessage } from './b2bOrderFormatter.js';
import { getCampaignStatus } from './b2bUtils.js';

// Umbrales calibrados de longitud en bytes UTF-8 del enlace URL para mantener legibilidad real en celulares:
// - Hasta 900 bytes: corrección de error 'M' (15%), matriz moderada (<= v21), escaneo instantáneo (ofertas individuales).
// - Entre 901 y 2100 bytes: corrección de error 'L' (7%), matriz densa (v22..v33, cubre pedidos consolidados de 1-4 productos
//   generados por formatB2BOrderMessage sin modificarlo), renderizado a mayor tamaño (hasta 320px).
// - Mayor a 2100 bytes: no se genera QR para evitar matrices v34..v40 difíciles de enfocar ni truncar pedidos.
export const QR_MAX_BYTES_LEVEL_M = 900;
export const QR_MAX_BYTES_LEVEL_L = 2100;

export const QR_MIN_PHONE_DIGITS = 10;
export const QR_MAX_PHONE_DIGITS = 15;

const ALLOWED_WHATSAPP_HOST = 'api.whatsapp.com';
const ALLOWED_WHATSAPP_PATH = '/send';

// Patrones de datos internos sensibles que jamás deben aparecer dentro de un QR de contacto B2B.
const SENSITIVE_CONTENT_PATTERNS = [
  /terminal[_-]?token/i,
  /installation[_-]?id/i,
  /merchant[_-]?id/i,
  /service[_-]?role/i,
  /\bbearer\s+[a-z0-9._-]+/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/
];

/**
 * Calcula la longitud exacta en bytes UTF-8 de una cadena.
 */
export function getUtf8ByteLength(str) {
  if (typeof str !== 'string' || !str) return 0;
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return unescape(encodeURIComponent(str)).length;
}

/**
 * Evalúa si una oferta/campaña B2B está vigente y elegible según las reglas actuales del sistema.
 * No depende únicamente de un snapshot antiguo: recalcula el estado respecto de la fecha actual.
 */
export function isCampaignEligibleForQr(campaign) {
  if (!campaign || typeof campaign !== 'object') return false;
  if (campaign.deleted === true) return false;

  const rawStatus = String(campaign.status || 'active').toLowerCase();
  if (rawStatus === 'deleted' || rawStatus === 'paused' || rawStatus === 'draft') {
    return false;
  }

  return getCampaignStatus(campaign) === 'active';
}

/**
 * Valida estrictamente el enlace de WhatsApp antes de codificarlo en un QR:
 * - Protocolo HTTPS
 * - Dominio api.whatsapp.com y ruta /send
 * - Únicamente parámetros esperados (phone y text)
 * - Teléfono normalizado de longitud admisible (10-15 dígitos).
 *   NOTA: validar formato y longitud E.164 NO garantiza que el número exista ni que tenga WhatsApp activo.
 * - Mensaje presente y sin credenciales ni identificadores internos sensibles.
 */
export function validateWhatsAppQrUrl(url) {
  if (!url || typeof url !== 'string' || url === '#') {
    return {
      valid: false,
      reason: 'MISSING_OR_INVALID_PHONE',
      message: 'El distribuidor de esta oferta no tiene configurado un número de WhatsApp válido.'
    };
  }

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return {
      valid: false,
      reason: 'INVALID_URL',
      message: 'El enlace de contacto generado no es válido.'
    };
  }

  if (parsed.protocol !== 'https:') {
    return {
      valid: false,
      reason: 'INVALID_PROTOCOL',
      message: 'El enlace de contacto debe utilizar protocolo seguro HTTPS.'
    };
  }

  if (parsed.hostname !== ALLOWED_WHATSAPP_HOST || parsed.pathname !== ALLOWED_WHATSAPP_PATH) {
    return {
      valid: false,
      reason: 'INVALID_DOMAIN_OR_PATH',
      message: 'El enlace de contacto no corresponde al dominio oficial de WhatsApp.'
    };
  }

  const allowedKeys = new Set(['phone', 'text']);
  for (const key of parsed.searchParams.keys()) {
    if (!allowedKeys.has(key)) {
      return {
        valid: false,
        reason: 'UNEXPECTED_QUERY_PARAM',
        message: 'El enlace contiene parámetros no autorizados.'
      };
    }
  }

  const phone = parsed.searchParams.get('phone') || '';
  if (!/^\d+$/.test(phone) || phone.length < QR_MIN_PHONE_DIGITS || phone.length > QR_MAX_PHONE_DIGITS) {
    return {
      valid: false,
      reason: 'INVALID_PHONE_LENGTH',
      message: 'El número de WhatsApp del distribuidor no tiene un formato telefónico válido para generar el código QR.'
    };
  }

  const text = parsed.searchParams.get('text') || '';
  if (!text.trim()) {
    return {
      valid: false,
      reason: 'EMPTY_MESSAGE',
      message: 'No se pudo preparar el mensaje de contacto.'
    };
  }

  for (const pattern of SENSITIVE_CONTENT_PATTERNS) {
    if (pattern.test(url) || pattern.test(text)) {
      return {
        valid: false,
        reason: 'SENSITIVE_DATA_DETECTED',
        message: 'Se bloqueó la generación del código QR por seguridad de datos.'
      };
    }
  }

  const byteLength = getUtf8ByteLength(url);
  if (byteLength > QR_MAX_BYTES_LEVEL_L) {
    return {
      valid: false,
      reason: 'MESSAGE_TOO_LONG',
      byteLength,
      maxBytes: QR_MAX_BYTES_LEVEL_L,
      message: 'El mensaje del pedido es demasiado extenso para generar un código QR fácil de escanear desde el celular.'
    };
  }

  const isDense = byteLength > QR_MAX_BYTES_LEVEL_M;
  return {
    valid: true,
    reason: 'OK',
    url,
    normalizedPhone: phone,
    decodedText: text,
    byteLength,
    level: isDense ? 'L' : 'M',
    isDense,
    recommendedSize: isDense ? 300 : 260
  };
}

/**
 * Construye y valida los datos de QR para una oferta B2B individual (OfertaDetailModal).
 * Reutiliza exactamente buildWhatsAppUrl(whatsappNumber, whatsappMessage, title, campaignCode).
 */
export function buildOfferWhatsAppQrData(campaign) {
  if (!isCampaignEligibleForQr(campaign)) {
    return {
      valid: false,
      reason: 'CAMPAIGN_INELIGIBLE',
      mode: 'offer',
      supplierName: campaign?.supplierName || 'Mayorista B2B',
      title: campaign?.title || 'Oferta B2B',
      message: 'Esta oferta ya no se encuentra vigente o fue desactivada.'
    };
  }

  const url = buildWhatsAppUrl(
    campaign.whatsappNumber,
    campaign.whatsappMessage,
    campaign.title,
    campaign.campaignCode
  );

  const check = validateWhatsAppQrUrl(url);
  if (!check.valid) {
    return {
      ...check,
      mode: 'offer',
      supplierName: campaign.supplierName || 'Mayorista B2B',
      title: campaign.title || 'Oferta B2B',
      campaignCode: campaign.campaignCode || null
    };
  }

  return {
    ...check,
    mode: 'offer',
    supplierName: campaign.supplierName || 'Mayorista B2B',
    title: campaign.title || 'Oferta B2B',
    campaignCode: campaign.campaignCode || null
  };
}

/**
 * Construye y valida los datos de QR para un pedido consolidado de un distribuidor (B2BCartModal).
 * Reutiliza exactamente formatB2BOrderMessage(supplierGroup, storeData) y buildWhatsAppUrl().
 */
export function buildCartGroupWhatsAppQrData(supplierGroup, storeData = {}) {
  if (!supplierGroup || !Array.isArray(supplierGroup.items) || supplierGroup.items.length === 0) {
    return {
      valid: false,
      reason: 'EMPTY_ORDER',
      mode: 'cart',
      supplierName: supplierGroup?.supplierName || 'Mayorista B2B',
      title: 'Pedido mayorista',
      message: 'No hay productos en el pedido de este distribuidor.'
    };
  }

  // Verificar que todas las ofertas incluidas en el pedido del distribuidor sigan vigentes/elegibles
  const hasIneligibleItem = supplierGroup.items.some(
    (it) => it?.campaign && !isCampaignEligibleForQr(it.campaign)
  );
  if (hasIneligibleItem) {
    return {
      valid: false,
      reason: 'CAMPAIGN_INELIGIBLE',
      mode: 'cart',
      supplierName: supplierGroup.supplierName || 'Mayorista B2B',
      title: `Pedido mayorista (${supplierGroup.items.length} ${supplierGroup.items.length === 1 ? 'producto' : 'productos'})`,
      message: 'Una o más ofertas incluidas en este pedido ya no se encuentran vigentes.'
    };
  }

  const orderMessage = formatB2BOrderMessage(supplierGroup, storeData);
  const url = buildWhatsAppUrl(supplierGroup.whatsappNumber, orderMessage, null, null);

  const itemCount = supplierGroup.items.length;
  const totalUnits = Number(supplierGroup.totalUnits) || 0;
  const subtotal = Number(supplierGroup.subtotal) || 0;
  const orderSummary = `Pedido consolidado: ${itemCount} ${itemCount === 1 ? 'producto' : 'productos'} (${totalUnits} u.) — Total estimado $${subtotal.toLocaleString('es-AR')}`;

  const check = validateWhatsAppQrUrl(url);
  if (!check.valid) {
    return {
      ...check,
      mode: 'cart',
      supplierName: supplierGroup.supplierName || 'Mayorista B2B',
      title: orderSummary,
      itemCount,
      totalUnits,
      subtotal
    };
  }

  return {
    ...check,
    mode: 'cart',
    supplierName: supplierGroup.supplierName || 'Mayorista B2B',
    title: orderSummary,
    itemCount,
    totalUnits,
    subtotal
  };
}

/**
 * Firma determinista de una oferta para invalidar/cerrar el QR si cambia cualquier dato relevante.
 */
export function getOfferQrSignature(campaign) {
  if (!campaign) return '';
  return JSON.stringify([
    campaign.id ?? '',
    campaign.title ?? '',
    campaign.supplierName ?? '',
    campaign.whatsappNumber ?? '',
    campaign.whatsappMessage ?? '',
    campaign.campaignCode ?? '',
    campaign.status ?? '',
    campaign.startDate ?? '',
    campaign.endDate ?? '',
    Boolean(campaign.deleted)
  ]);
}

/**
 * Firma determinista del pedido de un distribuidor para invalidar/cerrar el QR si cambia cualquier dato relevante.
 */
export function getCartGroupQrSignature(supplierGroup, storeData = {}) {
  if (!supplierGroup) return '';
  const itemsSig = (supplierGroup.items || []).map((it) => [
    it?.campaign?.id ?? '',
    it?.campaign?.title ?? '',
    it?.campaign?.price ?? 0,
    it?.campaign?.whatsappNumber ?? '',
    it?.campaign?.status ?? '',
    it?.campaign?.startDate ?? '',
    it?.campaign?.endDate ?? '',
    it?.qty ?? 0
  ]);
  return JSON.stringify([
    supplierGroup.supplierName ?? '',
    supplierGroup.whatsappNumber ?? '',
    supplierGroup.subtotal ?? 0,
    supplierGroup.totalUnits ?? 0,
    itemsSig,
    storeData?.storeName || storeData?.name || '',
    storeData?.city || '',
    storeData?.address || '',
    storeData?.phone || ''
  ]);
}

const ALLOWED_SHIFT_WHATSAPP_HOST = 'wa.me';
const ALLOWED_SHIFT_WHATSAPP_PATH = '/';
const SHIFT_SUMMARY_QR_HELPER_TEXT = 'Escaneá este código con la cámara de tu celular para abrir WhatsApp con el resumen del turno y elegir el destinatario';
const SHIFT_SUMMARY_TOO_LONG_TITLE = 'Resumen demasiado extenso para código QR';
const SHIFT_SUMMARY_TOO_LONG_DETAIL = 'El resumen del turno permanece disponible. Podés usar Copiar o el botón habitual de WhatsApp.';

/**
 * Construye y valida los datos de QR para el resumen del cierre de turno (sin destinatario fijo).
 * Reutiliza exactamente summaryText sin modificarlo, sin llamadas de red y sin persistencia.
 */
export function buildShiftSummaryWhatsAppQrData(summaryText) {
  const baseMeta = {
    mode: 'shift_summary',
    subtitle: 'Resumen del Turno',
    title: 'Enviar cierre por WhatsApp',
    helperText: SHIFT_SUMMARY_QR_HELPER_TEXT,
    qrTitle: 'Código QR de WhatsApp para enviar el resumen del turno',
    tooLongTitle: SHIFT_SUMMARY_TOO_LONG_TITLE,
    tooLongDetail: SHIFT_SUMMARY_TOO_LONG_DETAIL
  };

  if (typeof summaryText !== 'string' || !summaryText.trim()) {
    return {
      valid: false,
      reason: 'EMPTY_MESSAGE',
      message: 'No hay un resumen del turno disponible para generar el código QR.',
      ...baseMeta
    };
  }

  const url = `https://wa.me/?text=${encodeURIComponent(summaryText)}`;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return {
      valid: false,
      reason: 'INVALID_URL',
      message: 'No se pudo preparar un enlace válido de WhatsApp.',
      ...baseMeta
    };
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== ALLOWED_SHIFT_WHATSAPP_HOST || parsed.pathname !== ALLOWED_SHIFT_WHATSAPP_PATH) {
    return {
      valid: false,
      reason: 'INVALID_DOMAIN_OR_PATH',
      message: 'El enlace generado no corresponde al dominio oficial de WhatsApp.',
      ...baseMeta
    };
  }

  for (const key of parsed.searchParams.keys()) {
    if (key !== 'text') {
      return {
        valid: false,
        reason: 'UNEXPECTED_QUERY_PARAM',
        message: 'El enlace contiene parámetros no autorizados.',
        ...baseMeta
      };
    }
  }

  const decodedText = parsed.searchParams.get('text') || '';
  if (!decodedText.trim()) {
    return {
      valid: false,
      reason: 'EMPTY_MESSAGE',
      message: 'No se pudo preparar el mensaje del resumen.',
      ...baseMeta
    };
  }

  for (const pattern of SENSITIVE_CONTENT_PATTERNS) {
    if (pattern.test(url) || pattern.test(decodedText)) {
      return {
        valid: false,
        reason: 'SENSITIVE_DATA_DETECTED',
        message: 'Se bloqueó la generación del código QR por seguridad de datos.',
        ...baseMeta
      };
    }
  }

  const byteLength = getUtf8ByteLength(url);
  if (byteLength > QR_MAX_BYTES_LEVEL_L) {
    return {
      valid: false,
      reason: 'MESSAGE_TOO_LONG',
      byteLength,
      maxBytes: QR_MAX_BYTES_LEVEL_L,
      message: 'El mensaje del resumen es demasiado extenso para generar un código QR fácil de escanear desde el celular.',
      ...baseMeta
    };
  }

  const isDense = byteLength > QR_MAX_BYTES_LEVEL_M;
  return {
    valid: true,
    reason: 'OK',
    url,
    decodedText,
    byteLength,
    level: isDense ? 'L' : 'M',
    isDense,
    recommendedSize: isDense ? 300 : 260,
    ...baseMeta
  };
}
