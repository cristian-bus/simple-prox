// Lógica pura para búsqueda y escaneo de códigos de barras en Punto de Venta (M2).
// Preserva el agregado instantáneo para códigos de barras estándar (>= 8 caracteres sin prefijo ambiguo)
// y evita disparos prematuros al escribir códigos internos cortos (ej. '10' cuando existe '105').

import {
  normalizeProductName,
  matchesProductSearch,
  isExactCodeMatch
} from './productIdentity.js';

export const BARCODE_AUTO_ADD_MIN_LENGTH = 8;

/**
 * Determina si un valor tipeado/escaneado en onChange debe agregarse inmediatamente al carrito.
 * Retorna el producto coincidente o null si debe esperarse Enter / selección manual.
 */
export function resolveBarcodeAutoAdd(rawValue, products = []) {
  const trimmed = String(rawValue || '').trim();
  if (!trimmed || trimmed.length < BARCODE_AUTO_ADD_MIN_LENGTH || !Array.isArray(products)) {
    return null;
  }

  let exactMatch = null;
  let hasLongerPrefixCollision = false;

  for (const p of products) {
    if (!p || !p.isActive) continue;
    const code = p.code !== undefined && p.code !== null ? String(p.code).trim() : '';
    const sku = p.sku !== undefined && p.sku !== null ? String(p.sku).trim() : '';

    if (!exactMatch && (code === trimmed || sku === trimmed)) {
      exactMatch = p;
    }

    if (
      (code && code.length > trimmed.length && code.startsWith(trimmed)) ||
      (sku && sku.length > trimmed.length && sku.startsWith(trimmed))
    ) {
      hasLongerPrefixCollision = true;
    }
  }

  if (!exactMatch || hasLongerPrefixCollision) {
    return null;
  }

  return exactMatch;
}

/**
 * Indica si en la lista filtrada existen múltiples productos activos con el mismo nombre
 * que el primer resultado, haciendo ambigua una confirmación por Enter sin selección explícita.
 */
export function hasAmbiguousHomonymInResults(filteredProducts = []) {
  if (!Array.isArray(filteredProducts) || filteredProducts.length < 2) return false;
  const firstName = normalizeProductName(filteredProducts[0]?.name);
  if (!firstName) return false;
  return filteredProducts.slice(1).some((p) => normalizeProductName(p?.name) === firstName);
}

/**
 * Resuelve qué producto agregar al presionar Enter en el buscador del POS.
 * Prioriza coincidencia exacta de código/SKU cuando el usuario no movió manualmente la selección
 * con las flechas, evita agregar silenciosamente una marca equivocada cuando hay homónimos sin
 * selección explícita y preserva la navegación por dropdown para búsquedas por nombre o marca.
 */
export function resolveSearchEnterProduct(rawValue, products = [], filteredProducts = [], selectedSearchIndex = 0, options = {}) {
  const val = String(rawValue || '').trim();
  if (!val) return null;

  const hasExplicitSelection = Boolean(options?.hasExplicitSelection) || selectedSearchIndex > 0;

  // 1. Si no se movió la selección explícitamente, priorizar coincidencia exacta de código/SKU
  if (!hasExplicitSelection && Array.isArray(products)) {
    const exactCodeMatch = products.find((p) => p && p.isActive && isExactCodeMatch(p, val));
    if (exactCodeMatch) return exactCodeMatch;
  }

  // 2. Si hay resultados visibles en el dropdown filtrado
  if (Array.isArray(filteredProducts) && filteredProducts.length > 0) {
    // Protección contra búsqueda textual ambigua: si hay varios productos con el mismo nombre
    // y el usuario no eligió explícitamente con flechas ni clic, no agregar silenciosamente uno al azar.
    if (!hasExplicitSelection && hasAmbiguousHomonymInResults(filteredProducts)) {
      return null;
    }

    const targetIndex = (selectedSearchIndex >= 0 && selectedSearchIndex < filteredProducts.length)
      ? selectedSearchIndex
      : 0;
    return filteredProducts[targetIndex];
  }

  // 3. Fallback: coincidencia exacta por código o única coincidencia por nombre/marca
  if (Array.isArray(products)) {
    const exactCode = products.find((p) => p && p.isActive && isExactCodeMatch(p, val));
    if (exactCode) return exactCode;

    const matching = products.filter((p) => p && p.isActive && matchesProductSearch(p, val, { mode: 'contains' }));
    if (matching.length === 1) return matching[0];
    if (matching.length > 1 && !hasAmbiguousHomonymInResults(matching)) {
      return matching[0];
    }
  }

  return null;
}

/**
 * Cálculo de total de línea en carrito (I5).
 * Para servicios (isService), multiplica tanto la base del servicio como los insumos por la cantidad.
 */
export function calculateCartItemTotal(item, products = []) {
  if (!item) return 0;
  const qty = Number(item.qty) || 0;
  const price = Number(item.price) || 0;

  if (item.isService) {
    let insumosCostPerUnit = 0;
    if (Array.isArray(item.components) && item.components.length > 0) {
      item.components.forEach(comp => {
        const compProduct = products.find(p => p.id === comp.productId || p.id === Number(comp.productId));
        if (compProduct) {
          insumosCostPerUnit += ((Number(compProduct.price) || 0) * (Number(comp.qty) || 1));
        }
      });
    }
    return (price + insumosCostPerUnit) * qty;
  }

  return price * qty;
}
