// Lógica pura de navegación, estabilidad de selección y ventana de indicadores
// para la barra de Sugerencia de Reposición B2B en Ventas.

export const REPLENISHMENT_ROTATION_MS = 15000;
export const MAX_VISIBLE_INDICATORS = 7;

/**
 * Genera una clave estable que identifica una oportunidad (producto + campaña).
 */
export function getReplenishmentKey(opportunity) {
  if (!opportunity || !opportunity.product || !opportunity.campaign) return '';
  return `${String(opportunity.product.id)}::${String(opportunity.campaign.id)}`;
}

/**
 * Resuelve de forma segura el índice activo dentro de las oportunidades vigentes.
 * - Preserva la sugerencia seleccionada si sigue siendo válida (incluso si cambió de posición).
 * - Si cambió la campaña recomendada para el mismo producto, mantiene el foco en ese producto.
 * - Si desapareció, ajusta al índice válido más cercano sin quedar nunca fuera de rango.
 */
export function resolveActiveReplenishmentIndex(opportunities, selectedKey, fallbackIndex = 0) {
  if (!Array.isArray(opportunities) || opportunities.length === 0) {
    return -1;
  }

  if (selectedKey) {
    const exactIdx = opportunities.findIndex((opp) => getReplenishmentKey(opp) === selectedKey);
    if (exactIdx >= 0) {
      return exactIdx;
    }

    const separatorIdx = selectedKey.indexOf('::');
    const selectedProductId = separatorIdx >= 0 ? selectedKey.slice(0, separatorIdx) : '';
    if (selectedProductId) {
      const sameProductIdx = opportunities.findIndex(
        (opp) => opp?.product && String(opp.product.id) === selectedProductId
      );
      if (sameProductIdx >= 0) {
        return sameProductIdx;
      }
    }
  }

  const numericFallback = Number.isInteger(fallbackIndex) ? fallbackIndex : 0;
  return Math.min(Math.max(0, numericFallback), opportunities.length - 1);
}

/**
 * Navegación circular hacia adelante.
 */
export function getNextReplenishmentIndex(currentIndex, total) {
  if (!Number.isInteger(total) || total <= 0) return -1;
  if (total === 1) return 0;
  const safeCurrent = Number.isInteger(currentIndex) && currentIndex >= 0 ? currentIndex % total : 0;
  return (safeCurrent + 1) % total;
}

/**
 * Navegación circular hacia atrás.
 */
export function getPrevReplenishmentIndex(currentIndex, total) {
  if (!Number.isInteger(total) || total <= 0) return -1;
  if (total === 1) return 0;
  const safeCurrent = Number.isInteger(currentIndex) && currentIndex >= 0 ? currentIndex % total : 0;
  return (safeCurrent - 1 + total) % total;
}

/**
 * Calcula la ventana visible de puntos indicadores para evitar desbordamientos
 * cuando existen muchas oportunidades simultáneas.
 */
export function getVisibleIndicatorIndices(total, activeIndex, maxVisible = MAX_VISIBLE_INDICATORS) {
  if (!Number.isInteger(total) || total <= 0) return [];
  const safeMax = Math.max(3, Number.isInteger(maxVisible) ? maxVisible : MAX_VISIBLE_INDICATORS);
  if (total <= safeMax) {
    return Array.from({ length: total }, (_, idx) => idx);
  }

  const safeActive = Math.min(Math.max(0, Number.isInteger(activeIndex) ? activeIndex : 0), total - 1);
  const half = Math.floor(safeMax / 2);
  let start = safeActive - half;
  let end = start + safeMax - 1;

  if (start < 0) {
    start = 0;
    end = safeMax - 1;
  } else if (end >= total) {
    end = total - 1;
    start = Math.max(0, end - safeMax + 1);
  }

  const indices = [];
  for (let i = start; i <= end; i += 1) {
    indices.push(i);
  }
  return indices;
}

/**
 * Evalúa si la rotación automática debe estar activa.
 */
export function shouldAutoRotateReplenishment({ total, isHovered, isFocusedWithin, isDocVisible }) {
  return Number.isInteger(total) && total > 1 && !isHovered && !isFocusedWithin && isDocVisible !== false;
}
