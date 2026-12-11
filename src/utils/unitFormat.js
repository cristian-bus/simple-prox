// Utilidades centralizadas de formato y precisión de cantidades por unidad de medida.
// No modifica importes monetarios ni precios; solo formatea y sanea residuos IEEE-754 en cantidades.

export const UNIT_TYPES = {
  UNITARIO: 'Unitario',
  PESO_KG: 'Peso (Kg)',
  GRAMOS: 'Gramos (g)',
  LITRO: 'Litro (L)'
};

const LEGACY_PACK_UNITS = new Set(['Caja', 'Pack', 'Bolsa']);

export function isKgUnit(unitType) {
  return unitType === UNIT_TYPES.PESO_KG;
}

export function isGramUnit(unitType) {
  return unitType === UNIT_TYPES.GRAMOS;
}

export function isLiterUnit(unitType) {
  return unitType === UNIT_TYPES.LITRO;
}

export function isMeasureUnit(unitType) {
  return isKgUnit(unitType) || isGramUnit(unitType) || isLiterUnit(unitType);
}

export function isDecimalStockUnit(unitType) {
  return isKgUnit(unitType) || isLiterUnit(unitType) || isGramUnit(unitType);
}

/**
 * Redondea únicamente cantidades de unidades con precisión decimal verificada
 * para eliminar residuos binarios IEEE-754 (ej. 0.1 + 0.2 = 0.30000000000000004).
 * No altera productos unitarios ni valores no numéricos.
 */
export function sanitizeQuantityForUnit(value, unitType) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;

  if (isKgUnit(unitType) || isLiterUnit(unitType)) {
    return Math.round(num * 1000) / 1000;
  }
  if (isGramUnit(unitType)) {
    return Math.round(num * 100) / 100;
  }
  return num;
}

export function getUnitShortLabel(unitType) {
  if (isKgUnit(unitType)) return 'Kg';
  if (isGramUnit(unitType)) return 'g';
  if (isLiterUnit(unitType)) return 'L';
  if (LEGACY_PACK_UNITS.has(unitType)) return unitType;
  return 'u';
}

export function getPricePerUnitLabel(unitType) {
  if (isKgUnit(unitType)) return 'c/Kg';
  if (isGramUnit(unitType)) return 'c/g';
  if (isLiterUnit(unitType)) return 'c/L';
  if (LEGACY_PACK_UNITS.has(unitType)) return `c/${unitType}`;
  return 'c/u';
}

export function getPriceUnitFormHint(unitType) {
  if (isKgUnit(unitType)) return 'por Kg';
  if (isGramUnit(unitType)) return 'por Gramo';
  if (isLiterUnit(unitType)) return 'por Litro';
  return 'por Unidad';
}

/**
 * Formatea una cantidad/stock junto a su unidad de medida de forma consistente.
 * @param {number|string} value
 * @param {string} unitType
 * @param {{ unitSuffix?: string, bareUnit?: boolean }} [options]
 */
export function formatQuantityWithUnit(value, unitType, options = {}) {
  const num = Number(value);
  const safeNum = Number.isFinite(num) ? num : 0;

  if (isKgUnit(unitType)) {
    return `${sanitizeQuantityForUnit(safeNum, unitType).toFixed(3)} Kg`;
  }
  if (isLiterUnit(unitType)) {
    const clean = sanitizeQuantityForUnit(safeNum, unitType);
    return `${clean} L`;
  }
  if (isGramUnit(unitType)) {
    const clean = sanitizeQuantityForUnit(safeNum, unitType);
    return `${clean} g`;
  }
  if (LEGACY_PACK_UNITS.has(unitType)) {
    return `${safeNum} ${unitType}`;
  }

  if (options.bareUnit) {
    return `${safeNum}`;
  }
  if (options.unitSuffix === 'x') {
    return `${safeNum}x`;
  }
  return `${safeNum} u`;
}
