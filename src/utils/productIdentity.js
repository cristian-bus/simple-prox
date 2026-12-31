/**
 * Helper puro y sin dependencias externas para identificación, unicidad,
 * búsqueda y presentación visual de productos y marcas (Fase 2A).
 *
 * Reglas de diseño:
 * - No altera los valores almacenados por el comerciante (ni concatena marca al nombre).
 * - Preserva ceros iniciales en códigos de barras / SKU (comparación como string).
 * - No sustituye la normalización interna del motor B2B (stockOfferMatcher.js).
 */

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Normaliza un nombre para comparaciones de unicidad.
 */
export function normalizeProductName(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Normaliza una marca para comparaciones de unicidad.
 */
export function normalizeProductBrand(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim().toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Normaliza un código de barras / SKU preservando ceros iniciales como string.
 */
export function normalizeProductCode(value) {
  if (value === null || value === undefined) return '';
  return String(value).trim();
}

/**
 * Normaliza texto para búsqueda flexible (sin tildes/diacríticos, minúsculas, espacios colapsados).
 */
export function normalizeSearchText(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Compara identificadores de producto de forma segura (soporta string y number).
 */
export function isSameProductId(idA, idB) {
  if (idA === null || idA === undefined || idA === '') return false;
  if (idB === null || idB === undefined || idB === '') return false;
  return String(idA) === String(idB);
}

/**
 * Detecta si un código de barras / SKU ya existe en otro producto (code o sku).
 * Preserva ceros iniciales y no convierte códigos a número.
 */
export function findDuplicateProductCode(products, rawCode, excludeId = null) {
  if (!Array.isArray(products)) return null;
  const target = normalizeProductCode(rawCode).toLowerCase();
  if (!target) return null;

  return products.find((p) => {
    if (!p || isSameProductId(p.id, excludeId)) return false;
    const pCode = normalizeProductCode(p.code).toLowerCase();
    const pSku = normalizeProductCode(p.sku).toLowerCase();
    return (pCode && pCode === target) || (pSku && pSku === target);
  }) || null;
}

/**
 * Valida la identidad de un producto o combo antes de guardar.
 *
 * Retorna:
 * - { status: 'ok', reason, conflictingProduct: null, message: null }
 * - { status: 'warn', reason, conflictingProduct, message }  (permite confirmación expresa)
 * - { status: 'block', reason, conflictingProduct, message } (impide guardar)
 */
export function validateProductIdentity(products, candidate, options = {}) {
  const {
    excludeId = null,
    originalProduct = null,
    isCombo = false
  } = options;

  const safeProducts = Array.isArray(products) ? products : [];
  const rawCode = candidate?.sku !== undefined && candidate?.sku !== ''
    ? candidate.sku
    : candidate?.code;

  // 1. Código de barras / SKU duplicado entre distintos productos -> BLOQUEAR SIEMPRE
  const dupCode = findDuplicateProductCode(safeProducts, rawCode, excludeId);
  if (dupCode) {
    return {
      status: 'block',
      reason: 'DUPLICATE_CODE',
      conflictingProduct: dupCode,
      message: isCombo
        ? 'Ese código/SKU ya está en uso. Por favor ingresa uno nuevo para evitar repetidos.'
        : 'Ese código/SKU ya está en uso por otro producto. Por favor genera o ingresa uno único.'
    };
  }

  const normName = normalizeProductName(candidate?.name);
  const normBrand = normalizeProductBrand(candidate?.brand);

  // 2. Combos: preservar regla estricta actual de unicidad de nombre
  if (isCombo) {
    const dupComboName = safeProducts.find((p) =>
      p &&
      !isSameProductId(p.id, excludeId) &&
      normalizeProductName(p.name) === normName
    );
    if (dupComboName) {
      return {
        status: 'block',
        reason: 'DUPLICATE_COMBO_NAME',
        conflictingProduct: dupComboName,
        message: 'Ya existe un producto o combo con ese mismo nombre. Por favor elige otro para evitar duplicados.'
      };
    }
    return { status: 'ok', reason: null, conflictingProduct: null, message: null };
  }

  // 3. Edición sin cambios de identidad (nombre y marca intactos):
  //    preservar compatibilidad con duplicados históricos importados por Excel.
  if (originalProduct) {
    const origName = normalizeProductName(originalProduct.name);
    const origBrand = normalizeProductBrand(originalProduct.brand);
    if (origName === normName && origBrand === normBrand) {
      return {
        status: 'ok',
        reason: 'HISTORICAL_IDENTITY_PRESERVED',
        conflictingProduct: null,
        message: null
      };
    }
  }

  // 4. Evaluar coincidencias por nombre con otros registros
  const sameNameOthers = safeProducts.filter((p) =>
    p &&
    !isSameProductId(p.id, excludeId) &&
    normalizeProductName(p.name) === normName
  );

  if (sameNameOthers.length === 0) {
    return { status: 'ok', reason: null, conflictingProduct: null, message: null };
  }

  // 4a. Protección de combos existentes con el mismo nombre
  const conflictingCombo = sameNameOthers.find((p) => Boolean(p.isCombo));
  if (conflictingCombo) {
    if (!normBrand) {
      return {
        status: 'block',
        reason: 'DUPLICATE_COMBO_CONFLICT',
        conflictingProduct: conflictingCombo,
        message: 'Ya existe un combo con ese mismo nombre. Indica una marca distinta o elige otro nombre.'
      };
    }
  }

  // 4b. Regla D: mismo nombre y ambas marcas vacías -> mantener protección contra duplicado accidental
  if (!normBrand) {
    const dupWithoutBrand = sameNameOthers.find((p) => normalizeProductBrand(p.brand) === '');
    if (dupWithoutBrand) {
      return {
        status: 'block',
        reason: 'DUPLICATE_NAME_NO_BRAND',
        conflictingProduct: dupWithoutBrand,
        message: 'Ya existe un producto con ese mismo nombre sin marca. Indica una marca distinta o cambia el nombre para evitar duplicados.'
      };
    }
    // Regla B: el existente tiene marca y el nuevo no -> PERMITIR
    return { status: 'ok', reason: null, conflictingProduct: null, message: null };
  }

  // 4c. Regla C: mismo nombre y misma marca no vacía (con distinto código) -> ADVERTIR con confirmación expresa
  const dupSameBrand = sameNameOthers.find((p) =>
    !p.isCombo && normalizeProductBrand(p.brand) === normBrand
  );
  if (dupSameBrand) {
    const existingCode = normalizeProductCode(dupSameBrand.code || dupSameBrand.sku);
    const displayBrand = String(candidate?.brand || '').trim();
    return {
      status: 'warn',
      reason: 'DUPLICATE_NAME_AND_BRAND',
      conflictingProduct: dupSameBrand,
      message: `Ya existe un producto con el nombre "${String(candidate?.name || '').trim()}" y marca "${displayBrand}"${existingCode ? ` (Cód: ${existingCode})` : ''}. ¿Confirmas que se trata de una variante legítima y deseas guardarlo igualmente?`
    };
  }

  // 4d. Regla A / B: mismo nombre + marca distinta (o existente sin marca) -> PERMITIR
  return { status: 'ok', reason: null, conflictingProduct: null, message: null };
}

/**
 * Devuelve la marca lista para presentación visual.
 * - Si está vacía, retorna ''.
 * - Si la marca ya está contenida como palabra completa dentro del nombre
 *   (ej. productos antiguos "Jugo de limón 250ml (Menoyo)" con brand "Menoyo"),
 *   evita duplicación visual retornando '' sin modificar los datos almacenados.
 */
export function getDisplayBrand(item) {
  if (!item || typeof item !== 'object') return '';
  const rawBrand = item.brand !== undefined && item.brand !== null ? String(item.brand).trim() : '';
  if (!rawBrand) return '';

  const normBrand = normalizeSearchText(rawBrand);
  const normName = normalizeSearchText(item.name);
  if (normBrand && normName) {
    const brandPattern = new RegExp(`(?:^|[\\s(\\-·/.,\\[\\]])${escapeRegExp(normBrand)}(?:$|[\\s)\\-·/.,\\[\\]])`);
    if (brandPattern.test(normName)) {
      return '';
    }
  }

  return rawBrand;
}

/**
 * Formatea "Nombre · Marca" solo cuando corresponde mostrar marca; nunca deja separadores colgantes.
 */
export function formatProductWithBrand(item) {
  if (!item || typeof item !== 'object') return '';
  const name = item.name !== undefined && item.name !== null ? String(item.name) : '';
  const brand = getDisplayBrand(item);
  return brand ? `${name} · ${brand}` : name;
}

/**
 * Formatea la segunda línea compacta "Marca · Código" (o solo el elemento presente).
 */
export function formatBrandAndCode(item) {
  if (!item || typeof item !== 'object') return '';
  const brand = getDisplayBrand(item);
  const code = normalizeProductCode(item.code || item.sku);
  if (brand && code) return `${brand} · ${code}`;
  return brand || code || '';
}

/**
 * Indica si la consulta coincide exactamente con el código o SKU del producto.
 */
export function isExactCodeMatch(product, rawQuery) {
  if (!product || typeof product !== 'object') return false;
  const q = normalizeProductCode(rawQuery).toLowerCase();
  if (!q) return false;
  const code = normalizeProductCode(product.code).toLowerCase();
  const sku = normalizeProductCode(product.sku).toLowerCase();
  return (Boolean(code) && code === q) || (Boolean(sku) && sku === q);
}

/**
 * Evalúa si un producto coincide con una consulta por nombre, marca, código/SKU
 * o combinación de nombre y marca (ej. "jugo menoyo", "limon minerva").
 *
 * mode:
 * - 'contains' (por defecto): coincidencia por subcadena o todos los tokens en (nombre + marca + código).
 * - 'prefix': para selectores rápidos; 1 token exige prefijo de nombre, marca o código;
 *   múltiples tokens exigen que todos los tokens estén presentes en (nombre + marca + código).
 */
export function matchesProductSearch(product, rawQuery, options = {}) {
  if (!product || typeof product !== 'object') return false;
  const { mode = 'contains' } = options;

  const rawTrimmed = normalizeProductCode(rawQuery);
  if (!rawTrimmed) return true;

  const qCode = rawTrimmed.toLowerCase();
  const code = normalizeProductCode(product.code).toLowerCase();
  const sku = normalizeProductCode(product.sku).toLowerCase();

  if (mode === 'prefix') {
    if ((code && code.startsWith(qCode)) || (sku && sku.startsWith(qCode))) {
      return true;
    }
  } else {
    if ((code && code.includes(qCode)) || (sku && sku.includes(qCode))) {
      return true;
    }
  }

  const qNorm = normalizeSearchText(rawTrimmed);
  if (!qNorm) return false;

  const nameNorm = normalizeSearchText(product.name);
  const brandNorm = normalizeSearchText(product.brand);
  const tokens = qNorm.split(' ').filter(Boolean);

  if (mode === 'prefix' && tokens.length === 1) {
    const tok = tokens[0];
    if (nameNorm.startsWith(tok)) return true;
    if (brandNorm && brandNorm.startsWith(tok)) return true;
    return false;
  }

  if (nameNorm.includes(qNorm) || (brandNorm && brandNorm.includes(qNorm))) {
    return true;
  }

  const combined = `${nameNorm} ${brandNorm} ${code} ${sku}`.trim();
  return tokens.every((tok) => combined.includes(tok));
}

/**
 * Indica si un producto inicia con la consulta (para priorizar orden en POS).
 */
export function startsWithProductSearch(product, rawQuery) {
  if (!product || typeof product !== 'object') return false;
  const rawTrimmed = normalizeProductCode(rawQuery);
  if (!rawTrimmed) return false;

  const qCode = rawTrimmed.toLowerCase();
  const code = normalizeProductCode(product.code).toLowerCase();
  const sku = normalizeProductCode(product.sku).toLowerCase();
  if ((code && code.startsWith(qCode)) || (sku && sku.startsWith(qCode))) {
    return true;
  }

  const qNorm = normalizeSearchText(rawTrimmed);
  if (!qNorm) return false;
  const nameNorm = normalizeSearchText(product.name);
  const brandNorm = normalizeSearchText(product.brand);
  return nameNorm.startsWith(qNorm) || (Boolean(brandNorm) && brandNorm.startsWith(qNorm));
}
