// Fuente única de verdad para identificadores de rubro en Simple ProX.
// Mantiene retrocompatibilidad estricta con instalaciones existentes y backups .spx.

export const CANONICAL_BUSINESS_TYPES = {
  KIOSCO: 'kiosco',
  PETSHOP: 'petshop',
  LIBRERIA: 'libreria',
  BARBERIA: 'barberia'
};

export const KIOSCO_DISPLAY_LABEL = 'Kioscos, despensas, almacenes y minimercados';

export const ONBOARDING_VISIBLE_NICHES = [CANONICAL_BUSINESS_TYPES.KIOSCO];

const BUSINESS_TYPE_LABELS = {
  [CANONICAL_BUSINESS_TYPES.KIOSCO]: KIOSCO_DISPLAY_LABEL,
  [CANONICAL_BUSINESS_TYPES.PETSHOP]: 'Pet Shop / Forrajería',
  [CANONICAL_BUSINESS_TYPES.LIBRERIA]: 'Librería / Papelería',
  [CANONICAL_BUSINESS_TYPES.BARBERIA]: 'Barbería / Salón'
};

// Valores históricos inequívocamente pertenecientes a consumo masivo.
// Rubros ambiguos heredados (Ferretería, Indumentaria, Servicios, Otro) NO se reclasifican.
const KNOWN_MASS_RETAIL_KEYS = new Set([
  'kiosco',
  'almacen',
  'despensa',
  'minimercado',
  'supermercado'
]);

function normalizeLookupKey(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

/**
 * Normaliza un valor almacenado de businessType hacia su identificador canónico
 * únicamente cuando es un rubro conocido. Nunca reclasifica valores ambiguos.
 */
export function normalizeBusinessType(raw, fallback = CANONICAL_BUSINESS_TYPES.KIOSCO) {
  if (raw === null || raw === undefined) return fallback;
  const trimmed = String(raw).trim();
  if (!trimmed) return fallback;

  const key = normalizeLookupKey(trimmed);

  if (KNOWN_MASS_RETAIL_KEYS.has(key)) {
    return CANONICAL_BUSINESS_TYPES.KIOSCO;
  }
  if (key === 'petshop' || key === 'pet shop' || key === 'forrajeria') {
    return CANONICAL_BUSINESS_TYPES.PETSHOP;
  }
  if (key === 'libreria' || key === 'papeleria') {
    return CANONICAL_BUSINESS_TYPES.LIBRERIA;
  }
  if (key === 'barberia' || key === 'salon' || key === 'peluqueria') {
    return CANONICAL_BUSINESS_TYPES.BARBERIA;
  }

  // Preservar valores históricos ambiguos intactos (ej. 'Ferretería', 'Indumentaria', 'Servicios', 'Otro')
  return trimmed;
}

export function isB2BEligibleBusinessType(raw) {
  return normalizeBusinessType(raw, '') === CANONICAL_BUSINESS_TYPES.KIOSCO;
}

export function isBarberiaBusinessType(raw) {
  return normalizeBusinessType(raw, '') === CANONICAL_BUSINESS_TYPES.BARBERIA;
}

export function isPetshopBusinessType(raw) {
  return normalizeBusinessType(raw, '') === CANONICAL_BUSINESS_TYPES.PETSHOP;
}

export function isLibreriaBusinessType(raw) {
  return normalizeBusinessType(raw, '') === CANONICAL_BUSINESS_TYPES.LIBRERIA;
}

export function getBusinessTypeLabel(raw) {
  const normalized = normalizeBusinessType(raw, CANONICAL_BUSINESS_TYPES.KIOSCO);
  return BUSINESS_TYPE_LABELS[normalized] || normalized;
}

/**
 * Devuelve el valor seguro para enviar a Supabase (merchants.business_type, máx. 50 chars).
 */
export function getRemoteBusinessType(raw) {
  const normalized = normalizeBusinessType(raw, CANONICAL_BUSINESS_TYPES.KIOSCO);
  return String(normalized).trim().slice(0, 50);
}
