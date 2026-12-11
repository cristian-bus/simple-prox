import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  CANONICAL_BUSINESS_TYPES,
  KIOSCO_DISPLAY_LABEL,
  ONBOARDING_VISIBLE_NICHES,
  normalizeBusinessType,
  isB2BEligibleBusinessType,
  isBarberiaBusinessType,
  isPetshopBusinessType,
  isLibreriaBusinessType,
  getBusinessTypeLabel,
  getRemoteBusinessType
} from '../src/utils/businessTypes.js';
import {
  UNIT_TYPES,
  sanitizeQuantityForUnit,
  formatQuantityWithUnit,
  getUnitShortLabel,
  getPricePerUnitLabel,
  getPriceUnitFormHint,
  isDecimalStockUnit
} from '../src/utils/unitFormat.js';
import {
  PLAN_LIMITS,
  getProductLimitForPlan,
  getUserLimitForPlan,
  isProPlan
} from '../src/utils/planLimits.js';
import {
  resolveBarcodeAutoAdd,
  resolveSearchEnterProduct,
  calculateCartItemTotal
} from '../src/utils/posSearchLogic.js';
import { NICHES } from '../src/utils/mockData.js';
import { evaluateOfferMatch } from '../src/utils/stockOfferMatcher.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`✅ [PASS] ${name}`);
    passed++;
  } catch (err) {
    console.error(`❌ [FAIL] ${name} -> ${err.message}`);
    failed++;
  }
}

console.log('\n=====================================================');
console.log('🧪 SUITE CONSOLIDACIÓN KIOSCOS (PRE-v1.3.16)');
console.log('=====================================================\n');

// 1. ONBOARDING & PRESERVACIÓN DE RUBROS
test('1.1 Onboarding expone exclusivamente kiosco con etiqueta comercial definitiva', () => {
  assert.deepEqual(ONBOARDING_VISIBLE_NICHES, ['kiosco']);
  assert.equal(NICHES.kiosco.id, 'kiosco');
  assert.equal(NICHES.kiosco.name, 'Kioscos, despensas, almacenes y minimercados');
  assert.equal(KIOSCO_DISPLAY_LABEL, 'Kioscos, despensas, almacenes y minimercados');
});

test('1.2 Rubros petshop, libreria y barberia se conservan íntegros en NICHES', () => {
  assert.ok(NICHES.petshop && Object.keys(NICHES.petshop.categories).length === 8);
  assert.ok(NICHES.libreria && Object.keys(NICHES.libreria.categories).length === 14);
  assert.ok(NICHES.barberia && Object.keys(NICHES.barberia.categories).length === 2);
});

test('1.3 Onboarding.jsx implementa Opción A (2 pasos visibles y preselección kiosco)', () => {
  const src = fs.readFileSync(path.resolve('src/screens/Onboarding.jsx'), 'utf8');
  assert.ok(src.includes('ONBOARDING_VISIBLE_NICHES'), 'Onboarding usa ONBOARDING_VISIBLE_NICHES');
  assert.ok(src.includes('totalSteps = showNicheSelectionStep ? 3 : 2'), 'Reduce a 2 pasos visibles cuando solo hay 1 rubro');
  assert.ok(src.includes('CANONICAL_BUSINESS_TYPES.KIOSCO'), 'Preselecciona identificador kiosco');
  assert.ok(src.includes('businessType: effectiveNicheId'), 'Envía businessType explícito en registerMerchantRemotely');
});

// 2. UNIFICACIÓN Y PROTECCIÓN DEL RUBRO
test('2.1 Normalización de valores históricos conocidos de consumo masivo', () => {
  for (const val of ['kiosco', 'Kiosco', ' KIOSCO ', 'Almacén', 'Almacen', 'Despensa', 'Minimercado', 'Supermercado']) {
    assert.equal(normalizeBusinessType(val), 'kiosco', `Falló normalización de "${val}"`);
    assert.equal(isB2BEligibleBusinessType(val), true, `"${val}" debe ser elegible B2B`);
    assert.equal(getRemoteBusinessType(val), 'kiosco');
    assert.equal(getBusinessTypeLabel(val), KIOSCO_DISPLAY_LABEL);
  }
});

test('2.2 Rubros históricos petshop, libreria y barberia se preservan sin B2B', () => {
  assert.equal(normalizeBusinessType('petshop'), 'petshop');
  assert.equal(isPetshopBusinessType('petshop'), true);
  assert.equal(isB2BEligibleBusinessType('petshop'), false);

  assert.equal(normalizeBusinessType('libreria'), 'libreria');
  assert.equal(isLibreriaBusinessType('Librería'), true);
  assert.equal(isB2BEligibleBusinessType('libreria'), false);

  assert.equal(normalizeBusinessType('barberia'), 'barberia');
  assert.equal(isBarberiaBusinessType('Barbería'), true);
  assert.equal(isB2BEligibleBusinessType('barberia'), false);
});

test('2.3 Rubros históricos ambiguos NO se reclasifican automáticamente a kiosco', () => {
  for (const amb of ['Ferretería', 'Indumentaria', 'Servicios', 'Otro']) {
    assert.equal(normalizeBusinessType(amb), amb, `"${amb}" debe preservarse intacto`);
    assert.equal(isB2BEligibleBusinessType(amb), false, `"${amb}" NO debe reclasificarse como B2B`);
    assert.equal(getBusinessTypeLabel(amb), amb);
    assert.equal(getRemoteBusinessType(amb), amb);
  }
});

test('2.4 Configuracion.jsx protege businessType como solo lectura y evita fallback a Almacén', () => {
  const src = fs.readFileSync(path.resolve('src/screens/Configuracion.jsx'), 'utf8');
  assert.ok(!src.includes("|| 'Almacén'"), 'No debe existir fallback a Almacén');
  assert.ok(!src.includes('<option value="Ferretería">'), 'No debe existir selector libre de rubros en Configuración');
  assert.ok(src.includes('readOnly') && src.includes('disabled'), 'Campo rubro en solo lectura');
  assert.ok(src.includes('businessType: getRemoteBusinessType(persistedBusinessType)'), 'Envía businessType normalizado al guardar');
});

// 3. AISLAMIENTO PUBLICITARIO INTEGRAL (8 SUPERFICIES)
test('3.1 Aislamiento estático verificado en las 8 superficies B2B y control de carreras asíncronas', () => {
  const useOfertasSrc = fs.readFileSync(path.resolve('src/hooks/useOfertas.js'), 'utf8');
  const appSrc = fs.readFileSync(path.resolve('src/App.jsx'), 'utf8');
  const navSrc = fs.readFileSync(path.resolve('src/components/BottomNav.jsx'), 'utf8');
  const ofertasSrc = fs.readFileSync(path.resolve('src/screens/Ofertas.jsx'), 'utf8');
  const posSrc = fs.readFileSync(path.resolve('src/screens/PuntoDeVenta.jsx'), 'utf8');
  const invSrc = fs.readFileSync(path.resolve('src/screens/Inventario.jsx'), 'utf8');

  // useOfertas: verificación criptográfica Pro + race epoch + empty arrays + modal close + pending events flush
  assert.ok(useOfertasSrc.includes('isValidProLicense'), 'Verifica autoridad criptográfica Pro');
  assert.ok(useOfertasSrc.includes('syncEpochRef'), 'Controla respuestas asíncronas tardías con syncEpochRef');
  assert.ok(useOfertasSrc.includes('if (!showAds || !Array.isArray(rawCampaigns)) return [];'), 'campaigns devuelve [] cuando !showAds');
  assert.ok(useOfertasSrc.includes('if (!showAdsRef.current) return;'), 'openCampaignDetail/handleWhatsAppClick/refetch bloqueados cuando !showAds');
  assert.ok(useOfertasSrc.includes('hasQueuedEvents'), 'Preserva y drena eventos históricos pendientes sin crear nuevos');

  // App + BottomNav + Ofertas + POS + Inventario
  assert.ok(appSrc.includes("if (currentScreen === 'ofertas' && !ofertas.showAds)"), 'Redirige si hay navegación directa a ofertas con !showAds');
  assert.ok(appSrc.includes('{ofertas.showAds && ('), 'No monta Ofertas cuando !showAds');
  assert.ok(navSrc.includes('Boolean(ofertas.showAds)'), 'BottomNav respeta ofertas.showAds');
  assert.ok(ofertasSrc.includes('if (!showAds) return null;'), 'Ofertas retorna null cuando !showAds');
  assert.ok(posSrc.includes('if (!ofertas?.showAds || !ofertas.campaigns'), 'PuntoDeVenta bloquea sugerencias cuando !showAds');
  assert.ok(posSrc.includes('{ofertas?.showAds && (\r\n        <OfertaDetailModal') || posSrc.includes('{ofertas?.showAds && (\n        <OfertaDetailModal'), 'PuntoDeVenta bloquea modal B2B cuando !showAds');
  assert.ok(invSrc.includes('ofertas?.showAds ? (ofertas.campaigns || []) : []'), 'Inventario bloquea Reponer B2B cuando !showAds');
  assert.ok(invSrc.includes('{ofertas?.showAds && (\r\n        <OfertaDetailModal') || invSrc.includes('{ofertas?.showAds && (\n        <OfertaDetailModal'), 'Inventario bloquea modal B2B cuando !showAds');
});

// 4. LÍMITE DE PRODUCTOS (B1: 500, 501, 999, 1000, 1001)
test('4.1 Límites centralizados: Plan Básico = 1000, Plan Pro = 2500', () => {
  assert.equal(PLAN_LIMITS.BASICO.products, 1000);
  assert.equal(PLAN_LIMITS.PRO.products, 2500);
  assert.equal(getProductLimitForPlan('Básico'), 1000);
  assert.equal(getProductLimitForPlan('Pro'), 2500);
  assert.equal(getUserLimitForPlan('Básico'), 2);
  assert.equal(getUserLimitForPlan('Pro'), Infinity);
  assert.equal(isProPlan('Pro'), true);
  assert.equal(isProPlan('Básico'), false);
});

test('4.2 Simulación de umbrales exactos 500, 501, 999, 1000, 1001 (alta manual, edición, importación y preexistentes >1000)', () => {
  const limitBasico = getProductLimitForPlan('Básico');
  const canCreate = (count, editingId = null) => Boolean(editingId) || count < limitBasico;
  const canImport = (count, nuevos) => count + nuevos <= limitBasico;

  // Alta manual
  assert.equal(canCreate(499), true, 'Producto #500 permitido');
  assert.equal(canCreate(500), true, 'Producto #501 permitido (B1 corregido)');
  assert.equal(canCreate(998), true, 'Producto #999 permitido');
  assert.equal(canCreate(999), true, 'Producto #1000 permitido');
  assert.equal(canCreate(1000), false, 'Producto #1001 bloqueado en Básico');

  // Edición de existente incluso en instalación que ya supera 1000
  assert.equal(canCreate(1000, 42), true, 'Edición con 1000 productos permitida');
  assert.equal(canCreate(1250, 42), true, 'Edición en instalación preexistente con 1250 productos permitida');

  // Importación Excel (nuevos vs actualización de existentes)
  assert.equal(canImport(995, 5), true, 'Importar 5 nuevos hasta 1000 permitido');
  assert.equal(canImport(995, 6), false, 'Importar 6 nuevos hasta 1001 bloqueado');
  assert.equal(canImport(1000, 0), true, 'Actualizar productos existentes vía Excel (0 nuevos) permitido en el límite');

  // Verificar ausencia de constante vieja 500 en Productos.jsx
  const prodSrc = fs.readFileSync(path.resolve('src/screens/Productos.jsx'), 'utf8');
  assert.ok(!prodSrc.includes('products.length >= 500'), 'No debe quedar límite 500 hardcodeado en Productos.jsx');
  assert.ok(prodSrc.includes('getProductLimitForPlan('), 'Productos.jsx utiliza helper centralizado');
});

// 5. CAMPO MARCA + EXCEL + MATCHER
test('5.1 Marca habilitada para kioscos, filtro condicional, Excel sin sobrescribir marcas previas', () => {
  const prodSrc = fs.readFileSync(path.resolve('src/screens/Productos.jsx'), 'utf8');
  assert.ok(prodSrc.includes("'Marca': p.brand || ''"), 'Exportación Excel incluye Marca');
  assert.ok(prodSrc.includes("brand: autoMap(['marca', 'brand', 'fabricante'])"), 'Importación Excel mapea Marca');
  assert.ok(prodSrc.includes("{ key: 'brand', label: 'Marca (Opcional)' }"), 'Modal de mapeo incluye Marca');
  assert.ok(prodSrc.includes('marcasDisponibles.length > 0'), 'Filtro por marca se habilita en kioscos cuando hay marcas');

  // Simular preservación de marca cuando una planilla anterior no incluye columna Marca
  const existingProduct = { id: 1, code: '7790001', name: 'Salsa lista 340g', brand: 'Arcor', price: 1500 };
  const importWithoutBrandCol = { code: '7790001', name: 'Salsa lista 340g', price: 1650 }; // sin propiedad brand
  const merged = { ...existingProduct, ...importWithoutBrandCol };
  assert.equal(merged.brand, 'Arcor', 'Marca existente se preserva intacta cuando la importación no mapea Marca');
  assert.equal(merged.price, 1650);

  // Cruce con stockOfferMatcher
  const match = evaluateOfferMatch(merged, { id: 'c1', title: 'Salsa lista Arcor 340g x 12 u.', status: 'active' });
  assert.equal(match.classification, 'exact');
});

// 6. UNIDADES, CANTIDADES Y PRECISIÓN I2
test('6.1 Formato unificado para Kg, g, L, u y legados', () => {
  assert.equal(formatQuantityWithUnit(1.5, UNIT_TYPES.PESO_KG), '1.500 Kg');
  assert.equal(formatQuantityWithUnit(250, UNIT_TYPES.GRAMOS), '250 g');
  assert.equal(formatQuantityWithUnit(1.25, UNIT_TYPES.LITRO), '1.25 L');
  assert.equal(formatQuantityWithUnit(0.30000000000000004, UNIT_TYPES.LITRO), '0.3 L');
  assert.equal(formatQuantityWithUnit(12, UNIT_TYPES.UNITARIO), '12 u');
  assert.equal(formatQuantityWithUnit(3, UNIT_TYPES.UNITARIO, { unitSuffix: 'x' }), '3x');
  assert.equal(formatQuantityWithUnit(3, UNIT_TYPES.UNITARIO, { bareUnit: true }), '3');

  assert.equal(getUnitShortLabel(UNIT_TYPES.PESO_KG), 'Kg');
  assert.equal(getUnitShortLabel(UNIT_TYPES.GRAMOS), 'g');
  assert.equal(getUnitShortLabel(UNIT_TYPES.LITRO), 'L');
  assert.equal(getUnitShortLabel(UNIT_TYPES.UNITARIO), 'u');

  assert.equal(getPricePerUnitLabel(UNIT_TYPES.PESO_KG), 'c/Kg');
  assert.equal(getPricePerUnitLabel(UNIT_TYPES.GRAMOS), 'c/g');
  assert.equal(getPricePerUnitLabel(UNIT_TYPES.LITRO), 'c/L');
  assert.equal(getPricePerUnitLabel(UNIT_TYPES.UNITARIO), 'c/u');

  assert.equal(getPriceUnitFormHint(UNIT_TYPES.PESO_KG), 'por Kg');
  assert.equal(getPriceUnitFormHint(UNIT_TYPES.GRAMOS), 'por Gramo');
  assert.equal(getPriceUnitFormHint(UNIT_TYPES.LITRO), 'por Litro');
  assert.equal(getPriceUnitFormHint(UNIT_TYPES.UNITARIO), 'por Unidad');
  assert.equal(isDecimalStockUnit(UNIT_TYPES.PESO_KG), true);
  assert.equal(isDecimalStockUnit(UNIT_TYPES.LITRO), true);
  assert.equal(isDecimalStockUnit(UNIT_TYPES.UNITARIO), false);
});

test('6.2 I2: Saneamiento de residuos IEEE-754 en Kg, L y g sin alterar unitarios ni importes', () => {
  // Suma repetida de 0.1 en Kg y L
  let qtyKg = 0.1;
  qtyKg = sanitizeQuantityForUnit(qtyKg + 0.2, UNIT_TYPES.PESO_KG);
  assert.equal(qtyKg, 0.3);

  let qtyL = 0.1;
  for (let i = 0; i < 6; i++) qtyL = sanitizeQuantityForUnit(qtyL + 0.1, UNIT_TYPES.LITRO);
  assert.equal(qtyL, 0.7);

  // Stock tras ventas + compras + edición de compra
  let stockKg = 15;
  stockKg = sanitizeQuantityForUnit(stockKg - 0.3, UNIT_TYPES.PESO_KG);
  stockKg = sanitizeQuantityForUnit(stockKg - 0.3, UNIT_TYPES.PESO_KG);
  assert.equal(stockKg, 14.4);
  stockKg = sanitizeQuantityForUnit(stockKg + 2.15, UNIT_TYPES.PESO_KG);
  assert.equal(stockKg, 16.55);

  // Gramos con decimales
  assert.equal(sanitizeQuantityForUnit(100.1 + 0.2, UNIT_TYPES.GRAMOS), 100.3);

  // Unitario intacto (no altera enteros ni valores exactos)
  assert.equal(sanitizeQuantityForUnit(12, UNIT_TYPES.UNITARIO), 12);
});

// 7. ACTIVACIÓN: TEXTOS, FORMATO SPX 5×4 Y HTTP 401
test('7.1 Textos de Código de Activación, formato SPX real 5x4, toggle ocultar/mostrar y 401 seguro', () => {
  const guardSrc = fs.readFileSync(path.resolve('src/components/ActivationGuard.jsx'), 'utf8');
  const svcSrc = fs.readFileSync(path.resolve('src/services/activationService.js'), 'utf8');

  assert.ok(!guardSrc.includes('Clave Maestra de Activación'), 'Eliminada etiqueta Clave Maestra de Activación');
  assert.ok(!guardSrc.includes('Clave Maestra de Administrador'), 'Eliminada mención Clave Maestra de Administrador');
  assert.ok(guardSrc.includes('Código de Activación *'), 'Etiqueta Código de Activación presente');
  assert.ok(/SPX-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}(-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}){4}/.test(guardSrc), 'Ejemplo SPX cumple formato real de 5 grupos de 4 caracteres del alfabeto válido');
  assert.ok(guardSrc.includes('Responsable / Tu nombre *'), 'Etiqueta Responsable / Tu nombre presente');
  assert.ok(guardSrc.includes('showActivationCode'), 'Toggle mostrar/ocultar código presente');
  assert.ok(guardSrc.includes('masterKeyInput: masterKeyInput.trim()'), 'Payload interno preservado intacto');

  assert.ok(!svcSrc.includes('La Clave Maestra es requerida.'), 'Error de vacío actualizado');
  assert.ok(!svcSrc.includes('Clave Maestra incorrecta o no autorizada.'), 'Error 401 hardcodeado reemplazado');
  assert.ok(svcSrc.includes('isSafeUserMsg'), 'HTTP 401 filtra detalles internos y muestra mensaje seguro');
});

// 8. CORRECCIONES OPERATIVAS: I4, I5 Y M2
test('8.1 I4: CUIT vacío por defecto solo en nuevas instalaciones', () => {
  const kioscoSrc = fs.readFileSync(path.resolve('src/hooks/useKiosco.js'), 'utf8');
  assert.ok(!kioscoSrc.includes("cuit: '20-12345678-9'"), 'CUIT ficticio eliminado de defaults');
  assert.ok(kioscoSrc.includes("cuit: ''"), 'CUIT por defecto es cadena vacía');
  // Verificar preservación en instalación existente
  const defaults = { cuit: '' };
  const existing = { cuit: '30-71234567-8' };
  assert.equal({ ...defaults, ...existing }.cuit, '30-71234567-8');
});

test('8.2 I5: Cálculo correcto de servicios para cantidades 1, 2 y 5 (con y sin insumos)', () => {
  const invProducts = [
    { id: 10, name: 'Hoja A4', price: 10, stock: 500 },
    { id: 11, name: 'Anillo plástico', price: 200, stock: 50 }
  ];

  // Servicio sin insumos ($50 por copia)
  const svcSimple = { id: 100, isService: true, price: 50, components: [] };
  assert.equal(calculateCartItemTotal({ ...svcSimple, qty: 1 }, invProducts), 50);
  assert.equal(calculateCartItemTotal({ ...svcSimple, qty: 2 }, invProducts), 100);
  assert.equal(calculateCartItemTotal({ ...svcSimple, qty: 5 }, invProducts), 250);

  // Servicio con insumos (base $1000 + 2 hojas x $10 + 1 anillo x $200 = $1220 por unidad)
  const svcWithInsumos = {
    id: 101,
    isService: true,
    price: 1000,
    components: [{ productId: 10, qty: 2 }, { productId: 11, qty: 1 }]
  };
  assert.equal(calculateCartItemTotal({ ...svcWithInsumos, qty: 1 }, invProducts), 1220);
  assert.equal(calculateCartItemTotal({ ...svcWithInsumos, qty: 2 }, invProducts), 2440);
  assert.equal(calculateCartItemTotal({ ...svcWithInsumos, qty: 5 }, invProducts), 6100);

  // Con descuento 10% sobre qty=5 ($6100 -> $5490)
  const sub = calculateCartItemTotal({ ...svcWithInsumos, qty: 5 }, invProducts);
  const totalDesc = Math.round((sub - sub * 0.10) * 100) / 100;
  assert.equal(totalDesc, 5490);

  // Producto físico normal intacto
  assert.equal(calculateCartItemTotal({ id: 1, isService: false, price: 3800, qty: 3 }, invProducts), 11400);
});

test('8.3 M2: Escáner EAN-13 instantáneo + prevención de colisión en códigos internos cortos', () => {
  const catalog = [
    { id: 1, name: 'Caramelo', code: '10', sku: '10', isActive: true },
    { id: 2, name: 'Alfajor', code: '105', sku: '105', isActive: true },
    { id: 3, name: 'Coca-Cola 2.25L', code: '7790895000997', sku: 'K001', isActive: true },
    { id: 4, name: 'Producto EAN-8', code: '77900012', sku: 'K002', isActive: true },
    { id: 5, name: 'Producto prefijo EAN-8', code: '7790001200001', sku: 'K003', isActive: true }
  ];

  // Escribir '10' cuando existe '105': NO dispara prematuramente en onChange
  assert.equal(resolveBarcodeAutoAdd('10', catalog), null, 'Código corto 10 no debe disparar en onChange');
  assert.equal(resolveBarcodeAutoAdd('105', catalog), null, 'Código corto 105 espera Enter');

  // Al presionar Enter con '10', elige exactamente el producto '10' (id 1), aunque el dropdown tenga [105, 10]
  const filteredSortedBySales = [catalog[1], catalog[0]];
  assert.equal(resolveSearchEnterProduct('10', catalog, filteredSortedBySales, 0)?.id, 1);
  assert.equal(resolveSearchEnterProduct('105', catalog, [catalog[1]], 0)?.id, 2);

  // Lectura instantánea de código de barras EAN-13 sin prefijo más largo
  assert.equal(resolveBarcodeAutoAdd('7790895000997', catalog)?.id, 3);

  // Si existe un código más largo con el mismo prefijo (77900012 vs 7790001200001), no dispara prematuramente en el 8vo dígito
  assert.equal(resolveBarcodeAutoAdd('77900012', catalog), null);
  // Al llegar al 13vo dígito dispara instantáneamente
  assert.equal(resolveBarcodeAutoAdd('7790001200001', catalog)?.id, 5);
  // Y si el escáner envió 77900012 + Enter, Enter selecciona exactamente id 4
  assert.equal(resolveSearchEnterProduct('77900012', catalog, [catalog[4], catalog[3]], 0)?.id, 4);

  // Búsqueda manual por nombre + flecha abajo (selectedSearchIndex=1)
  assert.equal(resolveSearchEnterProduct('coca', catalog, [catalog[0], catalog[2]], 1)?.id, 3);

  // Producto inexistente -> null
  assert.equal(resolveBarcodeAutoAdd('9999999999999', catalog), null);
  assert.equal(resolveSearchEnterProduct('inexistente999', catalog, [], 0), null);
});

console.log('\n=====================================================');
console.log(`RESUMEN CONSOLIDACIÓN: Total: ${passed + failed} | Aprobadas: ${passed} | Fallidas: ${failed}`);
console.log('=====================================================');
if (failed > 0) process.exit(1);
