// Validador centralizado de saldo de efectivo en caja para Simple ProX
// Garantiza integridad contable offline-first sin generar saldos negativos ni alteraciones parciales.

export const CASH_INSUFFICIENT_TITLE = 'Efectivo insuficiente en caja';
export const CASH_INSUFFICIENT_MESSAGE =
  'No disponés del efectivo necesario para realizar esta operación. Registrá un ingreso de efectivo o seleccioná otro medio de pago.';

export const CAJA_CLOSED_TITLE = 'Caja Cerrada';
export const CAJA_CLOSED_MESSAGE =
  'Para registrar esta operación en efectivo primero debés abrir la caja. La compra no fue guardada.';

export const CLOSED_SHIFT_CASH_TITLE = 'Compra de caja cerrada';
export const CLOSED_SHIFT_CASH_MESSAGE =
  'Esta compra en efectivo pertenece a una caja ya cerrada. No se puede modificar su importe ni su medio de pago para evitar alterar el saldo de la caja actual.';

/**
 * Redondea un valor monetario a 2 decimales evitando imprecisiones IEEE 754 y -0.
 */
export function roundMoney(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  const rounded = Math.round((num + (num >= 0 ? 1e-9 : -1e-9)) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Convierte un importe monetario a centavos enteros para comparaciones exactas.
 */
export function toCents(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return 0;
  return Math.round((num + (num >= 0 ? 1e-9 : -1e-9)) * 100);
}

/**
 * Formatea un importe monetario en ARS con soporte de decimales cuando existen.
 */
export function formatCashAmountAR(value) {
  const rounded = roundMoney(value);
  const hasDecimals = toCents(rounded) % 100 !== 0;
  return `$ ${rounded.toLocaleString('es-AR', {
    minimumFractionDigits: hasDecimals ? 2 : 0,
    maximumFractionDigits: 2
  })}`;
}

/**
 * Extrae exclusivamente el componente en efectivo de una operación (compra o pago).
 * - Soporta método estándar 'Efectivo' -> total.
 * - Soporta pagos mixtos mediante paymentBreakdown.efectivo, cashAmount o payments[].
 * - Devuelve 0 para Transferencia, Tarjeta, Cuenta Corriente, Cheque, QR o Fiado.
 */
export function extractCashComponent(operation) {
  if (!operation || typeof operation !== 'object') return 0;

  if (operation.paymentBreakdown && typeof operation.paymentBreakdown === 'object') {
    const raw =
      operation.paymentBreakdown.efectivo ??
      operation.paymentBreakdown.Efectivo ??
      operation.paymentBreakdown.cash;
    if (raw !== undefined && raw !== null && raw !== '') {
      const n = Number(raw);
      return Number.isFinite(n) && n > 0 ? roundMoney(n) : 0;
    }
  }

  if (operation.cashAmount !== undefined && operation.cashAmount !== null && operation.cashAmount !== '') {
    const n = Number(operation.cashAmount);
    return Number.isFinite(n) && n > 0 ? roundMoney(n) : 0;
  }

  if (Array.isArray(operation.payments)) {
    let sumCents = 0;
    for (const p of operation.payments) {
      const m = String(p?.method || '').trim().toLowerCase();
      if (m === 'efectivo') {
        const n = Number(p?.amount);
        if (Number.isFinite(n) && n > 0) {
          sumCents += toCents(n);
        }
      }
    }
    return roundMoney(sumCents / 100);
  }

  const method = String(operation.method || '').trim().toLowerCase();
  if (method === 'efectivo') {
    const total = Number(operation.total);
    return Number.isFinite(total) && total > 0 ? roundMoney(total) : 0;
  }

  return 0;
}

/**
 * Determina si una compra pertenece al turno de caja abierto actualmente.
 * Prioriza cajaOpenedTimestamp guardado en la compra y usa fallback por fecha para compras históricas.
 */
export function isPurchaseFromCurrentShift(purchase, caja) {
  if (!purchase || !caja || !caja.isOpen) return false;

  const currentOpenedTs =
    caja.openedTimestamp !== undefined && caja.openedTimestamp !== null
      ? Number(caja.openedTimestamp)
      : null;

  if (
    purchase.cajaOpenedTimestamp !== undefined &&
    purchase.cajaOpenedTimestamp !== null &&
    currentOpenedTs !== null &&
    Number.isFinite(currentOpenedTs)
  ) {
    return Number(purchase.cajaOpenedTimestamp) === currentOpenedTs;
  }

  if (currentOpenedTs !== null && Number.isFinite(currentOpenedTs)) {
    const rawDate = purchase.createdAt || purchase.date;
    if (rawDate) {
      const purchaseTs = new Date(rawDate).getTime();
      if (Number.isFinite(purchaseTs)) {
        return purchaseTs >= currentOpenedTs;
      }
    }
  }

  return true;
}

/**
 * Valida un egreso directo de efectivo contra el saldo real disponible en caja.
 * - Permite egresos <= saldo disponible (incluido quedar exactamente en $0).
 * - Rechaza egresos que generen saldo negativo o agraven un saldo negativo histórico.
 * - Respeta el estado de caja abierta/cerrada.
 */
export function validateCashOutflow({ caja, requiredCash, closedMessage = CAJA_CLOSED_MESSAGE }) {
  const required = roundMoney(Math.max(0, Number(requiredCash) || 0));
  const requiredCents = toCents(required);
  const available = roundMoney(Number(caja?.efectivo) || 0);
  const availableCents = toCents(available);

  if (requiredCents === 0) {
    return {
      allowed: true,
      reason: null,
      title: null,
      message: null,
      availableCash: available,
      requiredCash: 0,
      missingCash: 0,
      nextBalance: available
    };
  }

  if (!caja || !caja.isOpen) {
    return {
      allowed: false,
      reason: 'CAJA_CLOSED',
      title: CAJA_CLOSED_TITLE,
      message: closedMessage,
      availableCash: available,
      requiredCash: required,
      missingCash: required,
      nextBalance: available
    };
  }

  if (requiredCents > availableCents) {
    const missingCents = requiredCents - availableCents;
    return {
      allowed: false,
      reason: 'INSUFFICIENT_CASH',
      title: CASH_INSUFFICIENT_TITLE,
      message: CASH_INSUFFICIENT_MESSAGE,
      availableCash: available,
      requiredCash: required,
      missingCash: roundMoney(missingCents / 100),
      nextBalance: available
    };
  }

  return {
    allowed: true,
    reason: null,
    title: null,
    message: null,
    availableCash: available,
    requiredCash: required,
    missingCash: 0,
    nextBalance: roundMoney((availableCents - requiredCents) / 100)
  };
}

/**
 * Valida una operación de compra (alta o edición) respecto al saldo y turno de caja.
 *
 * Devuelve:
 * - allowed: boolean
 * - reason: null | 'CAJA_CLOSED' | 'INSUFFICIENT_CASH' | 'CLOSED_SHIFT_CASH_LOCKED'
 * - affectsCash: boolean (si debe modificar caja.efectivo)
 * - netCashDelta: number (positivo suma a caja, negativo resta de caja)
 * - availableCash, requiredCash, missingCash, nextBalance
 */
export function validatePurchaseCashOperation({ caja, purchaseData, oldPurchase = null }) {
  const available = roundMoney(Number(caja?.efectivo) || 0);
  const availableCents = toCents(available);
  const newCash = extractCashComponent(purchaseData);
  const newCashCents = toCents(newCash);

  // 1. Alta de nueva compra
  if (!oldPurchase) {
    if (newCashCents === 0) {
      return {
        allowed: true,
        reason: null,
        title: null,
        message: null,
        affectsCash: false,
        netCashDelta: 0,
        availableCash: available,
        requiredCash: 0,
        missingCash: 0,
        nextBalance: available
      };
    }

    const check = validateCashOutflow({ caja, requiredCash: newCash });
    return {
      ...check,
      affectsCash: check.allowed,
      netCashDelta: check.allowed ? roundMoney(-newCash) : 0
    };
  }

  // 2. Edición de compra existente
  const oldCash = extractCashComponent(oldPurchase);
  const oldCashCents = toCents(oldCash);
  const inCurrentShift = isPurchaseFromCurrentShift(oldPurchase, caja);

  // 2a. Compra histórica cuyo pago en efectivo perteneció a una caja cerrada
  if (oldCashCents > 0 && !inCurrentShift) {
    if (newCashCents === oldCashCents) {
      // Edición de metadatos (remito, proveedor, etc.) sin alterar importe ni medio en efectivo
      return {
        allowed: true,
        reason: null,
        title: null,
        message: null,
        affectsCash: false,
        belongsToClosedShift: true,
        netCashDelta: 0,
        availableCash: available,
        requiredCash: 0,
        missingCash: 0,
        nextBalance: available
      };
    }

    // Prohibido modificar efectivo de una caja cerrada o acreditar importes de otro turno a la caja actual
    return {
      allowed: false,
      reason: 'CLOSED_SHIFT_CASH_LOCKED',
      title: CLOSED_SHIFT_CASH_TITLE,
      message: CLOSED_SHIFT_CASH_MESSAGE,
      affectsCash: false,
      belongsToClosedShift: true,
      netCashDelta: 0,
      availableCash: available,
      requiredCash: newCash,
      missingCash: 0,
      nextBalance: available
    };
  }

  // 2b. Ninguna de las dos versiones involucra efectivo
  if (oldCashCents === 0 && newCashCents === 0) {
    return {
      allowed: true,
      reason: null,
      title: null,
      message: null,
      affectsCash: false,
      netCashDelta: 0,
      availableCash: available,
      requiredCash: 0,
      missingCash: 0,
      nextBalance: available
    };
  }

  // 2c. Pasa de medio no-efectivo a Efectivo (sin acreditar nada de otro turno)
  if (oldCashCents === 0 && newCashCents > 0) {
    const check = validateCashOutflow({ caja, requiredCash: newCash });
    return {
      ...check,
      affectsCash: check.allowed,
      netCashDelta: check.allowed ? roundMoney(-newCash) : 0
    };
  }

  // 2d. Compra en efectivo perteneciente a la caja abierta actual
  const netOutflowCents = newCashCents - oldCashCents;

  if (netOutflowCents === 0) {
    return {
      allowed: true,
      reason: null,
      title: null,
      message: null,
      affectsCash: false,
      netCashDelta: 0,
      availableCash: available,
      requiredCash: 0,
      missingCash: 0,
      nextBalance: available
    };
  }

  // Disminución de importe o cambio de Efectivo a otro medio dentro del MISMO turno abierto
  if (netOutflowCents < 0) {
    const refundCents = -netOutflowCents;
    return {
      allowed: true,
      reason: null,
      title: null,
      message: null,
      affectsCash: true,
      netCashDelta: roundMoney(refundCents / 100),
      availableCash: available,
      requiredCash: 0,
      missingCash: 0,
      nextBalance: roundMoney((availableCents + refundCents) / 100)
    };
  }

  // Aumento de importe en efectivo: validar el egreso adicional contra el saldo disponible
  const additionalRequired = roundMoney(netOutflowCents / 100);
  const check = validateCashOutflow({ caja, requiredCash: additionalRequired });
  return {
    ...check,
    affectsCash: check.allowed,
    netCashDelta: check.allowed ? roundMoney(-additionalRequired) : 0
  };
}
