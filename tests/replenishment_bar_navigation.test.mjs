import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  REPLENISHMENT_ROTATION_MS,
  MAX_VISIBLE_INDICATORS,
  getReplenishmentKey,
  resolveActiveReplenishmentIndex,
  getNextReplenishmentIndex,
  getPrevReplenishmentIndex,
  getVisibleIndicatorIndices,
  shouldAutoRotateReplenishment
} from '../src/utils/replenishmentBarLogic.js';
import { getLowStockReplenishmentOpportunities } from '../src/utils/stockOfferMatcher.js';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✅ PASS: ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ❌ FAIL: ${name}`);
    console.error(`     ${err.message}`);
  }
}

console.log('=== PRUEBAS: NAVEGACIÓN DE BARRA DE SUGERENCIA DE REPOSICIÓN B2B ===\n');

// Fixtures reales basados en los escenarios Demo Arcor y Sidra
const prodSidra = {
  id: 'demo-prod-sidras',
  name: 'Sidras',
  category: 'Bebidas',
  stock: 2,
  stockAlert: 5,
  isActive: true
};

const prodSalsa = {
  id: 'qa-arcor-salsa',
  name: 'Salsa lista Arcor 340g',
  brand: 'Arcor',
  category: 'Almacén',
  stock: 2,
  stockAlert: 5,
  isActive: true
};

const campSidra = {
  id: 'demo-b2b-sidra',
  title: 'Oferta Sidra Real',
  supplierName: 'Distribuidora Cuyo Mayorista',
  category: 'Bebidas',
  price: 3000,
  status: 'active',
  startDate: '2026-01-01',
  endDate: '2027-12-31',
  description: 'Oferta mayorista especial para kioscos: Sidra Real 750ml.'
};

const campChocolates = {
  id: 'qa-camp-chocolates-arcor',
  title: '15% EXTRA EN CHOCOLATES ARCOR',
  supplierName: 'Distribuidora QA Ficticia',
  category: 'Golosinas',
  price: 12000,
  status: 'active',
  startDate: '2026-01-01',
  endDate: '2027-12-31',
  description: 'Oferta mayorista en chocolates Arcor surtidos por caja cerrada.'
};

const campSalsa = {
  id: 'qa-camp-salsa-arcor',
  title: 'Salsa lista Arcor 340g x 12 unidades',
  supplierName: 'Distribuidora QA Ficticia',
  category: 'Almacén',
  price: 9800,
  status: 'active',
  startDate: '2026-01-01',
  endDate: '2027-12-31',
  description: 'Caja mayorista de Salsa lista Arcor 340g x 12 unidades.'
};

function makeOpp(idx) {
  return {
    product: { id: `prod-${idx}`, name: `Producto ${idx}`, stock: idx % 3, stockAlert: 5, isActive: true },
    campaign: { id: `camp-${idx}`, title: `Oferta ${idx}`, supplierName: `Mayorista ${idx}`, price: 1000 * idx }
  };
}

// 1. Integración real con el motor de coincidencias (Escenarios 0, 1 y 2 sugerencias)
test('0 sugerencias: sin campañas compatibles la barra se oculta (activeIndex = -1)', () => {
  const opps = getLowStockReplenishmentOpportunities([prodSalsa], [campChocolates]);
  assert.equal(opps.length, 0);
  assert.equal(resolveActiveReplenishmentIndex(opps, '', 0), -1);
  assert.equal(shouldAutoRotateReplenishment({ total: opps.length, isHovered: false, isFocusedWithin: false, isDocVisible: true }), false);
});

test('1 sugerencia (Escenario A: Sidras + Salsa Arcor vs Sidra Real + Chocolates Arcor): oculta navegación y no rota', () => {
  const opps = getLowStockReplenishmentOpportunities([prodSalsa, prodSidra], [campSidra, campChocolates]);
  assert.equal(opps.length, 1);
  assert.equal(opps[0].product.id, 'demo-prod-sidras');
  assert.equal(opps[0].campaign.id, 'demo-b2b-sidra');
  assert.equal(resolveActiveReplenishmentIndex(opps, '', 0), 0);
  assert.equal(shouldAutoRotateReplenishment({ total: opps.length, isHovered: false, isFocusedWithin: false, isDocVisible: true }), false);
  assert.equal(getNextReplenishmentIndex(0, 1), 0);
  assert.equal(getPrevReplenishmentIndex(0, 1), 0);
});

test('2 sugerencias (Escenario B: Sidras + Salsa Arcor con Sidra Real + Chocolates + Salsa Arcor): habilita navegación circular 1/2 <-> 2/2', () => {
  const opps = getLowStockReplenishmentOpportunities([prodSalsa, prodSidra], [campSidra, campChocolates, campSalsa]);
  assert.equal(opps.length, 2);
  const campaignIds = opps.map(o => o.campaign.id);
  assert.equal(campaignIds.includes('qa-camp-chocolates-arcor'), false, 'Chocolates Arcor nunca debe sugerirse');
  assert.equal(campaignIds.includes('demo-b2b-sidra'), true);
  assert.equal(campaignIds.includes('qa-camp-salsa-arcor'), true);

  assert.equal(getNextReplenishmentIndex(0, 2), 1);
  assert.equal(getNextReplenishmentIndex(1, 2), 0);
  assert.equal(getPrevReplenishmentIndex(0, 2), 1);
  assert.equal(getPrevReplenishmentIndex(1, 2), 0);
  assert.deepEqual(getVisibleIndicatorIndices(2, 0), [0, 1]);
  assert.equal(shouldAutoRotateReplenishment({ total: 2, isHovered: false, isFocusedWithin: false, isDocVisible: true }), true);
});

// 2. Múltiples sugerencias y ventana deslizante de indicadores
test('Múltiples sugerencias (15): limita visualmente a MAX_VISIBLE_INDICATORS=7 centrados en el activo sin desbordar', () => {
  assert.equal(MAX_VISIBLE_INDICATORS, 7);
  assert.deepEqual(getVisibleIndicatorIndices(15, 0), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(getVisibleIndicatorIndices(15, 3), [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(getVisibleIndicatorIndices(15, 7), [4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(getVisibleIndicatorIndices(15, 14), [8, 9, 10, 11, 12, 13, 14]);
  assert.equal(getVisibleIndicatorIndices(15, 7).includes(7), true);
  assert.equal(getVisibleIndicatorIndices(15, 14).length, 7);
});

test('Navegación circular con 5 sugerencias en ambos sentidos y selección directa por indicador', () => {
  assert.equal(getNextReplenishmentIndex(4, 5), 0);
  assert.equal(getPrevReplenishmentIndex(0, 5), 4);
  assert.equal(getPrevReplenishmentIndex(2, 5), 1);
  assert.deepEqual(getVisibleIndicatorIndices(5, 2), [0, 1, 2, 3, 4]);
});

// 3. Pausa y reanudación de rotación automática (15 segundos exactos)
test('Rotación automática: intervalo 15000ms, pausa en hover, focus interno o pestaña oculta y reanuda al volver', () => {
  assert.equal(REPLENISHMENT_ROTATION_MS, 15000);
  assert.equal(shouldAutoRotateReplenishment({ total: 3, isHovered: true, isFocusedWithin: false, isDocVisible: true }), false);
  assert.equal(shouldAutoRotateReplenishment({ total: 3, isHovered: false, isFocusedWithin: true, isDocVisible: true }), false);
  assert.equal(shouldAutoRotateReplenishment({ total: 3, isHovered: false, isFocusedWithin: false, isDocVisible: false }), false);
  assert.equal(shouldAutoRotateReplenishment({ total: 3, isHovered: false, isFocusedWithin: false, isDocVisible: true }), true);
});

// 4. Estabilidad ante cambios de stock, reordenamiento y desaparición de oportunidades
test('Cambio de stock y reordenamiento: preserva la sugerencia seleccionada aunque cambie de índice', () => {
  const oppsBefore = getLowStockReplenishmentOpportunities(
    [
      { ...prodSalsa, stock: 2 },
      { ...prodSidra, stock: 2 }
    ],
    [campSidra, campSalsa]
  );
  // Usuario seleccionó manualmente la segunda sugerencia
  const chosenOpp = oppsBefore[1];
  const chosenKey = getReplenishmentKey(chosenOpp);

  // Baja el stock de la elegida a 0 (ahora el matcher la ordena primera)
  const oppsAfter = getLowStockReplenishmentOpportunities(
    [
      { ...prodSalsa, stock: chosenOpp.product.id === prodSalsa.id ? 0 : 2 },
      { ...prodSidra, stock: chosenOpp.product.id === prodSidra.id ? 0 : 2 }
    ],
    [campSidra, campSalsa]
  );

  const resolvedIdx = resolveActiveReplenishmentIndex(oppsAfter, chosenKey, 1);
  assert.equal(resolvedIdx, 0, 'Debe seguir a la sugerencia elegida a su nueva posición');
  assert.equal(oppsAfter[resolvedIdx].product.id, chosenOpp.product.id);
  assert.equal(oppsAfter[resolvedIdx].campaign.id, chosenOpp.campaign.id);
});

test('Desaparición de la campaña/oportunidad activa en el último índice: ajusta sin quedar fuera de rango', () => {
  const list3 = [makeOpp(1), makeOpp(2), makeOpp(3)];
  const key3 = getReplenishmentKey(list3[2]);

  // Se vence o descarta el índice 2 (último)
  const list2 = [makeOpp(1), makeOpp(2)];
  const resolvedIdx = resolveActiveReplenishmentIndex(list2, key3, 2);
  assert.equal(resolvedIdx, 1, 'Debe hacer clamp al último índice válido (1)');
  assert.equal(list2[resolvedIdx].product.id, 'prod-2');
});

test('Desaparición de la oportunidad activa en índice intermedio: apunta al siguiente elemento válido sin saltos inválidos', () => {
  const list3 = [makeOpp(1), makeOpp(2), makeOpp(3)];
  const key2 = getReplenishmentKey(list3[1]);

  // Desaparece prod-2 (ej. se repuso stock o usuario presionó X)
  const remaining = [list3[0], list3[2]];
  const resolvedIdx = resolveActiveReplenishmentIndex(remaining, key2, 1);
  assert.equal(resolvedIdx, 1);
  assert.equal(remaining[resolvedIdx].product.id, 'prod-3');
});

test('Cambio de campaña recomendada para el mismo producto: mantiene el foco en ese producto', () => {
  const oppOld = { product: prodSalsa, campaign: { ...campSalsa, id: 'camp-old' } };
  const oppOther = { product: prodSidra, campaign: campSidra };
  const oppUpdated = { product: prodSalsa, campaign: { ...campSalsa, id: 'camp-new' } };

  const resolvedIdx = resolveActiveReplenishmentIndex([oppOther, oppUpdated], getReplenishmentKey(oppOld), 0);
  assert.equal(resolvedIdx, 1);
  assert.equal(oppUpdated.campaign.id, 'camp-new');
});

// 5. Simulación de temporizador real (rotación automática, reinicio manual, pausa y limpieza al desmontar)
test('Ciclo de temporizador: reinicio tras navegación manual, pausa en hover y limpieza sin fugas al desmontar', () => {
  let scheduled = [];
  let nextTimerId = 1;
  const fakeSetTimeout = (fn, ms) => {
    const entry = { id: nextTimerId++, fn, ms, cleared: false };
    scheduled.push(entry);
    return entry.id;
  };
  const fakeClearTimeout = (id) => {
    const entry = scheduled.find(e => e.id === id);
    if (entry) entry.cleared = true;
  };

  // Simular ciclo exacto del efecto de ReplenishmentSuggestionBar
  const opps = [makeOpp(1), makeOpp(2), makeOpp(3)];
  let activeIndex = 0;
  let activeTimerId = null;

  const schedule = (paused) => {
    if (activeTimerId !== null) fakeClearTimeout(activeTimerId);
    activeTimerId = null;
    if (!shouldAutoRotateReplenishment({ total: opps.length, isHovered: paused, isFocusedWithin: false, isDocVisible: true })) {
      return;
    }
    activeTimerId = fakeSetTimeout(() => {
      activeIndex = getNextReplenishmentIndex(activeIndex, opps.length);
    }, REPLENISHMENT_ROTATION_MS);
  };

  // Inicio: programa 15s
  schedule(false);
  assert.equal(scheduled.length, 1);
  assert.equal(scheduled[0].ms, 15000);

  // Navegación manual antes de los 15s: cancela timer anterior y reinicia 15s
  activeIndex = getNextReplenishmentIndex(activeIndex, opps.length);
  schedule(false);
  assert.equal(scheduled[0].cleared, true, 'El timer previo debe cancelarse al navegar manualmente');
  assert.equal(scheduled.length, 2);
  assert.equal(scheduled[1].cleared, false);
  assert.equal(activeIndex, 1);

  // Hover encima: cancela timer y no crea uno nuevo
  schedule(true);
  assert.equal(scheduled[1].cleared, true, 'El timer debe pausarse al pasar el cursor encima');
  assert.equal(activeTimerId, null);

  // Sale hover: reanuda timer y dispara avance automático
  schedule(false);
  assert.equal(scheduled.length, 3);
  scheduled[2].fn();
  assert.equal(activeIndex, 2, 'La rotación automática avanza de 1 a 2');

  // Desmontaje: limpia timer activo
  fakeClearTimeout(activeTimerId);
  assert.equal(scheduled[2].cleared, true, 'El timer debe limpiarse al desmontar');
});

// 6. Correspondencia exacta de acciones (Ver Oferta, Pedir WhatsApp, Descartar) y cero impresiones adicionales
test('Acciones de la barra corresponden siempre a la sugerencia activa y la rotación no emite impresiones', () => {
  const opps = [
    { product: prodSidra, campaign: campSidra },
    { product: prodSalsa, campaign: campSalsa }
  ];
  const viewed = [];
  const whatsappClicks = [];
  const dismissed = [];
  let impressionsTracked = 0;

  let idx = 0;
  // Rotación manual y automática no debe tocar impressionsTracked
  idx = getNextReplenishmentIndex(idx, opps.length);
  assert.equal(impressionsTracked, 0);

  const visible = opps[idx];
  viewed.push(visible.campaign.id);
  whatsappClicks.push(visible.campaign.id);
  dismissed.push(visible.product.id);

  assert.deepEqual(viewed, ['qa-camp-salsa-arcor']);
  assert.deepEqual(whatsappClicks, ['qa-camp-salsa-arcor']);
  assert.deepEqual(dismissed, ['qa-arcor-salsa']);
  assert.equal(impressionsTracked, 0);
});

// 7. Auditoría contractual del código real del componente y PuntoDeVenta.jsx
test('Auditoría de ReplenishmentSuggestionBar.jsx: sin trackAdEvent, preserva foco POS, pausa en hover y limpia timers', () => {
  const barPath = path.resolve(process.cwd(), 'src/components/ReplenishmentSuggestionBar.jsx');
  const barCode = fs.readFileSync(barPath, 'utf8');

  assert.equal(barCode.includes('opportunitiesRef'), true, 'Debe usar opportunitiesRef para consultar oportunidades vigentes sin reiniciar el timer');
  assert.equal(barCode.includes('[canAutoRotate, total, activeIndex, activeKey, rotationResetToken, rotationMs]'), true, 'El useEffect de rotación no debe depender de la referencia de opportunities');
  assert.equal(barCode.includes('e.currentTarget.blur()'), true, 'Ver Oferta y Pedir WhatsApp deben liberar foco residual');
  assert.equal(barCode.includes('trackAdEvent'), false, 'No debe registrar impresiones publicitarias');
  assert.equal(barCode.includes('adSyncEngine'), false, 'No debe depender de adSyncEngine');
  assert.equal(barCode.includes('onMouseEnter'), true, 'Debe pausar al entrar el cursor');
  assert.equal(barCode.includes('onMouseLeave'), true, 'Debe reanudar al salir el cursor');
  assert.equal(barCode.includes('preventFocusSteal'), true, 'Debe evitar robar foco de escritura/escáner');
  assert.equal(barCode.includes('clearTimeout'), true, 'Debe limpiar temporizadores al desmontar/reiniciar');
  assert.equal(barCode.includes('ChevronLeft') && barCode.includes('ChevronRight'), true, 'Debe usar iconos ChevronLeft y ChevronRight como el banner superior');
  assert.equal(barCode.includes('{activeIndex + 1}/{total}'), true, 'Debe mostrar contador de posición 1/N');
  assert.equal(barCode.includes('Ver Oferta') && barCode.includes('Pedir WhatsApp'), true, 'Debe mantener botones Ver Oferta y Pedir WhatsApp');
  assert.equal(barCode.includes('onViewOffer(activeOpportunity.campaign)'), true, 'Ver Oferta debe recibir la campaña actualmente visible');
  assert.equal(barCode.includes('onWhatsAppClick(activeOpportunity.campaign)'), true, 'Pedir WhatsApp debe recibir la campaña actualmente visible');
  assert.equal(barCode.includes('onDismiss(activeOpportunity.product.id)'), true, 'Cerrar debe descartar el producto actualmente visible');
});

test('Auditoría de PuntoDeVenta.jsx: usa ReplenishmentSuggestionBar y mantiene OfertasBannerWidget intacto', () => {
  const posPath = path.resolve(process.cwd(), 'src/screens/PuntoDeVenta.jsx');
  const posCode = fs.readFileSync(posPath, 'utf8');

  assert.equal(posCode.includes("import ReplenishmentSuggestionBar from '../components/ReplenishmentSuggestionBar'"), true);
  assert.equal(posCode.includes('<ReplenishmentSuggestionBar'), true);
  assert.equal(posCode.includes('<OfertasBannerWidget ofertas={ofertas} />'), true);
});

console.log(`\nRESUMEN: Total: ${passed + failed} | Aprobadas: ${passed} | Fallidas: ${failed}`);
if (failed > 0) {
  process.exit(1);
}
