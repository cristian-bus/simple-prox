// Lógica pura para búsqueda y escaneo de códigos de barras en Punto de Venta (M2).
// Preserva el agregado instantáneo para códigos de barras estándar (>= 8 caracteres sin prefijo ambiguo)
// y evita disparos prematuros al escribir códigos internos cortos (ej. '10' cuando existe '105').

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
 * Resuelve qué producto agregar al presionar Enter en el buscador del POS.
 * Prioriza coincidencia exacta de código/SKU cuando el usuario no movió manualmente la selección
 * con las flechas, y preserva la navegación por dropdown para búsquedas por nombre.
 */
export function resolveSearchEnterProduct(rawValue, products = [], filteredProducts = [], selectedSearchIndex = 0) {
  const val = String(rawValue || '').trim();
  if (!val) return null;

  // 1. Si no se movió la selección con flechas, priorizar coincidencia exacta de código/SKU
  if (selectedSearchIndex === 0 && Array.isArray(products)) {
    const exactCodeMatch = products.find(p => {
      if (!p || !p.isActive) return false;
      const code = p.code !== undefined && p.code !== null ? String(p.code).trim() : '';
      const sku = p.sku !== undefined && p.sku !== null ? String(p.sku).trim() : '';
      return code === val || sku === val;
    });
    if (exactCodeMatch) return exactCodeMatch;
  }

  // 2. Si hay resultados visibles en el dropdown filtrado, usar la fila resaltada
  if (Array.isArray(filteredProducts) && filteredProducts.length > 0) {
    const targetIndex = (selectedSearchIndex >= 0 && selectedSearchIndex < filteredProducts.length)
      ? selectedSearchIndex
      : 0;
    return filteredProducts[targetIndex];
  }

  // 3. Fallback: coincidencia exacta o parcial sobre productos activos
  if (Array.isArray(products)) {
    const lowerVal = val.toLowerCase();
    return products.find(p =>
      p && p.isActive && (
        String(p.code || '').trim() === val ||
        String(p.sku || '').trim() === val ||
        String(p.name || '').toLowerCase() === lowerVal ||
        String(p.name || '').toLowerCase().includes(lowerVal)
      )
    ) || null;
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
