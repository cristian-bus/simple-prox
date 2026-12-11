// Límites centralizados por plan comercial en Simple ProX.

export const PLAN_LIMITS = {
  BASICO: {
    products: 1000,
    users: 2
  },
  PRO: {
    products: 2500,
    users: Infinity
  }
};

export function isProPlan(plan) {
  return String(plan || '').trim().toLowerCase() === 'pro';
}

export function getProductLimitForPlan(plan) {
  return isProPlan(plan) ? PLAN_LIMITS.PRO.products : PLAN_LIMITS.BASICO.products;
}

export function getUserLimitForPlan(plan) {
  return isProPlan(plan) ? PLAN_LIMITS.PRO.users : PLAN_LIMITS.BASICO.users;
}
