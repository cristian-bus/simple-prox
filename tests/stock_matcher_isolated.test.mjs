import { performance } from 'node:perf_hooks';
import {
  MATCH_CLASS,
  evaluateOfferMatch,
  findMatchingOfferForProduct,
  findOfferCandidatesForProduct,
  getLowStockReplenishmentOpportunities,
  isValidBarcode,
  normalizeBarcode,
  parseItemDescriptorUncached
} from '../src/utils/stockOfferMatcher.js';
import { buildPriorityRotationSequence } from '../src/hooks/useOfertas.js';

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

function assert(condition, message, detail = '') {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  ✅ PASS: ${message}${detail ? ' — ' + detail : ''}`);
  } else {
    failedTests++;
    console.error(`  ❌ FAIL: ${message}${detail ? ' — ' + detail : ''}`);
  }
}

const makeProd = (name, extra = {}) => ({
  id: extra.id || `p-${totalTests + 1}`,
  name,
  stock: extra.stock ?? 2,
  stockAlert: extra.stockAlert ?? 5,
  isActive: extra.isActive ?? true,
  category: extra.category ?? '',
  subcategory: extra.subcategory ?? '',
  code: extra.code ?? '',
  price: extra.price ?? 1000,
  ...extra
});

const makeCamp = (title, extra = {}) => ({
  id: extra.id || `c-${totalTests + 1}`,
  title,
  description: extra.description ?? '',
  category: extra.category ?? 'General',
  price: extra.price ?? 1000,
  status: extra.status ?? 'active',
  supplierName: extra.supplierName ?? 'Mayorista Test',
  ...extra
});

console.log('====================================================');
console.log('SUITE DE PRUEBAS AISLADAS: STOCK OFFER MATCHER');
console.log('====================================================\n');

// ==============================================================================
// BLOQUE LEGACY PRESERVADO (20 pruebas originales 100% válidas)
// ==============================================================================

// 1. CASOS OBLIGATORIOS DE SINGULAR / PLURAL (INCLUSO CON CATEGORÍAS DIFERENTES)
console.log('--- 1. Casos obligatorios de reconocimiento singular/plural ---');
const singularPluralPairs = [
  { p: 'Sidras', c: 'Sidra' },
  { p: 'Sidra', c: 'Sidras' },
  { p: 'Sidra Real', c: 'Sidra Real' },
  { p: 'Sidra Real 750 ml', c: 'Sidra Real 750 ml' },
  { p: 'Gaseosas', c: 'Gaseosa' },
  { p: 'Alfajores', c: 'Alfajor' },
  { p: 'Chocolates', c: 'Chocolate' },
  { p: 'Yerbas', c: 'Yerba' }
];

for (const pair of singularPluralPairs) {
  const prod = { id: 1, name: pair.p, stock: 2, stockAlert: 5, category: 'Kiosco', isActive: true };
  const camp = { id: 'c1', title: pair.c, price: 3000, category: 'General', status: 'active' };
  const match = findMatchingOfferForProduct(prod, [camp]);
  assert(match !== null && match.score >= 2, `Producto "${pair.p}" ↔ Campaña "${pair.c}" (cat distintas): Match obtenido con Score ${match?.score}`);
}

// 2. OFERTAS GENÉRICAS VS ESPECÍFICAS (FAMILIA DE PRODUCTOS)
console.log('\n--- 2. Ofertas genéricas como familia válida de reposición ---');
{
  const prodSpecific = { id: 2, name: 'Sidra Real 750 ml', stock: 1, stockAlert: 5, category: 'Bebidas', isActive: true };
  const campGeneric = { id: 'c2', title: 'Sidra', price: 2500, category: 'Bebidas', status: 'active' };
  const match = findMatchingOfferForProduct(prodSpecific, [campGeneric]);
  assert(match !== null, 'Producto específico "Sidra Real 750 ml" ↔ Oferta genérica "Sidra": Reconocido como familia');
}
{
  const prodGeneric = { id: 3, name: 'Sidra', stock: 1, stockAlert: 5, category: 'Bebidas', isActive: true };
  const campSpecific = { id: 'c3', title: 'Sidra Real 750 ml', price: 3200, category: 'Bebidas', status: 'active' };
  const match = findMatchingOfferForProduct(prodGeneric, [campSpecific]);
  assert(match !== null, 'Producto genérico "Sidra" ↔ Oferta específica "Sidra Real 750 ml": Reconocido como familia');
}

// 3. PREVENCIÓN DE FALSOS POSITIVOS Y MARCAS EXCLUYENTES
console.log('\n--- 3. Prevención de falsos positivos y modificadores opuestos ---');
const falsePositiveCases = [
  { p: 'Sidra', c: 'Cerveza Quilmes', reason: 'Distintos productos (sidra vs cerveza)' },
  { p: 'Coca-Cola', c: 'Pepsi 1.5L', reason: 'Marcas competidoras distintas (coca-cola vs pepsi)' },
  { p: 'Sidra Real', c: 'Sidra 1888', reason: 'Marcas específicas excluyentes (Real vs 1888)' },
  { p: 'Aceite de girasol', c: 'Aceite de oliva', reason: 'Variedades de aceite excluyentes (girasol vs oliva)' },
  { p: 'Leche entera', c: 'Leche descremada', reason: 'Tipos de leche excluyentes (entera vs descremada)' }
];

for (const fp of falsePositiveCases) {
  const prod = { id: 4, name: fp.p, stock: 2, stockAlert: 5, category: 'Almacén', isActive: true };
  const camp = { id: 'c4', title: fp.c, price: 4000, category: 'Almacén', status: 'active' };
  const match = findMatchingOfferForProduct(prod, [camp]);
  assert(match === null, `Descarte correcto: "${fp.p}" vs "${fp.c}" (${fp.reason})`);
}

// 4. NORMALIZACIÓN DE TILDES, MAYÚSCULAS Y PUNTUACIÓN
console.log('\n--- 4. Normalización de tildes y formato ---');
{
  const prod = { id: 5, name: 'BOMBONES SUIZOS', stock: 1, stockAlert: 5, category: 'Golosinas', isActive: true };
  const camp = { id: 'c5', title: 'Bombón Suizo x 12 u.', price: 1500, category: 'Golosinas', status: 'active' };
  const match = findMatchingOfferForProduct(prod, [camp]);
  assert(match !== null && match.score >= 2, 'Mayúsculas y plural con tilde: "BOMBONES SUIZOS" ↔ "Bombón Suizo x 12 u."');
}

// 5. SEMÁNTICA DE STOCK Y REPOSICIÓN (getLowStockReplenishmentOpportunities)
console.log('\n--- 5. Semántica de stockAlert y priorización por quiebre ---');
const mockProducts = [
  { id: 101, name: 'Sidras', stock: 2, stockAlert: 5, isActive: true },
  { id: 102, name: 'Gaseosas', stock: 0, stockAlert: 10, isActive: true },
  { id: 103, name: 'Alfajores', stock: 20, stockAlert: 5, isActive: true },
  { id: 104, name: 'Chocolates', stock: 3, stockAlert: undefined, isActive: true },
  { id: 105, name: 'Servicio Recarga', stock: 0, isService: true, isActive: true }
];

const mockCampaigns = [
  { id: 'c-sidra', title: 'Sidra 750ml', price: 2000, status: 'active' },
  { id: 'c-gaseosa', title: 'Gaseosa Cola', price: 1800, status: 'active' },
  { id: 'c-alfajor', title: 'Alfajor Triple', price: 800, status: 'active' },
  { id: 'c-choc', title: 'Chocolate con leche', price: 1200, status: 'active' }
];

const opportunities = getLowStockReplenishmentOpportunities(mockProducts, mockCampaigns);

assert(opportunities.length === 3, `Se detectaron exactamente 3 oportunidades (encontradas: ${opportunities.length})`);
assert(opportunities[0].product.id === 102, 'El primer elemento es el quiebre de stock (stock = 0: Gaseosas)');
assert(!opportunities.some(o => o.product.id === 103), 'Alfajores (stock 20 > 5) NO fue incluido');
assert(!opportunities.some(o => o.product.id === 105), 'Servicio no inventariable NO fue incluido');

// ==============================================================================
// BLOQUE AMPLIADO: MOTOR CONSERVADOR MULTIRUBRO, BARCODES, COMBOS Y CACHÉ
// ==============================================================================

console.log('\n--- 6. Casos negativos obligatorios (multirubro y anti-falsos positivos) ---');
const negativeCases = [
  {
    name: 'CASO REAL PRODUCCIÓN: Salsa lista Arcor (stock 2) vs ⚡ 15% EXTRA EN CHOCOLATES ARCOR',
    p: makeProd('Salsa lista Arcor', { stock: 2, category: 'Almacén', subcategory: 'Salsas' }),
    c: makeCamp('⚡ 15% EXTRA EN CHOCOLATES ARCOR', { category: 'Golosinas', description: 'Comprando 3 displays o más.' })
  },
  {
    name: 'Salsa lista Arcor vs Chocolates Arcor',
    p: makeProd('Salsa lista Arcor', { category: 'Almacén' }),
    c: makeCamp('Chocolates Arcor', { category: 'Golosinas' })
  },
  {
    name: 'Galletitas Arcor vs Caramelos Arcor',
    p: makeProd('Galletitas Arcor Surtidas', { category: 'Almacén' }),
    c: makeCamp('Caramelos Arcor Butter Toffees', { category: 'Golosinas' })
  },
  {
    name: 'Tomate triturado vs Yerba mate (anti-subcadena mate en tomate)',
    p: makeProd('Tomate triturado 500g', { category: 'Almacén' }),
    c: makeCamp('Yerba Mate Taragui 500g', { category: 'Almacén' })
  },
  {
    name: 'Cerveza Quilmes 500 ml vs Agua Villavicencio 500 ml (anti-volumen)',
    p: makeProd('Cerveza Quilmes 500 ml', { category: 'Bebidas' }),
    c: makeCamp('Agua Villavicencio 500 ml', { category: 'Bebidas' })
  },
  {
    name: 'Coca-Cola 500 ml vs Agua Bonaqua 500 ml',
    p: makeProd('Coca-Cola 500 ml', { category: 'Bebidas' }),
    c: makeCamp('Agua Bonaqua 500 ml', { category: 'Bebidas' })
  },
  {
    name: 'Coca-Cola 500 ml vs Agua Mineral Bonaqua Coca-Cola 500 ml (misma empresa)',
    p: makeProd('Coca-Cola 500 ml', { category: 'Bebidas' }),
    c: makeCamp('Agua Mineral Bonaqua Coca-Cola 500 ml', { category: 'Bebidas' })
  },
  {
    name: 'Pet Shop: Alimento para perros vs Alimento para gatos (misma marca Purina)',
    p: makeProd('Alimento para perros Purina 3 kg', { category: 'Mascotas' }),
    c: makeCamp('Alimento para gatos Purina 3 kg', { category: 'Mascotas' })
  },
  {
    name: 'Pet Shop: Dog Chow vs Cat Chow',
    p: makeProd('Dog Chow Adultos 15 kg', { category: 'Mascotas' }),
    c: makeCamp('Cat Chow Adultos 15 kg', { category: 'Mascotas' })
  },
  {
    name: 'Perfumería: Shampoo vs Acondicionador de la misma marca (Sedal)',
    p: makeProd('Shampoo Sedal Ceramidas 340 ml', { category: 'Perfumería' }),
    c: makeCamp('Acondicionador Sedal Ceramidas 340 ml', { category: 'Perfumería' })
  },
  {
    name: 'Perfumería: Shampoo vs Crema de enjuague misma marca (Dove)',
    p: makeProd('Shampoo Dove Hidratacion 400 ml', { category: 'Perfumería' }),
    c: makeCamp('Crema de enjuague Dove Hidratacion 400 ml', { category: 'Perfumería' })
  },
  {
    name: 'Papelería: Cuaderno A4 vs Resma de papel A4',
    p: makeProd('Cuaderno A4 Rivadavia 80 hojas', { category: 'Papelería' }),
    c: makeCamp('Resma de papel A4 Autor 500 hojas', { category: 'Papelería' })
  },
  {
    name: 'Papelería: Cuaderno A4 vs Resma de papel A4 misma marca',
    p: makeProd('Cuaderno A4 Exito 80 hojas', { category: 'Papelería' }),
    c: makeCamp('Resma de papel A4 Exito 500 hojas', { category: 'Papelería' })
  },
  {
    name: 'Barbería: Cera para cabello vs Aceite para barba misma marca (Suavecito)',
    p: makeProd('Cera para cabello Suavecito 100 g', { category: 'Barbería' }),
    c: makeCamp('Aceite para barba Suavecito 100 g', { category: 'Barbería' })
  },
  {
    name: 'Productos diferentes con el mismo precio ($1500)',
    p: makeProd('Lapicera Bic Azul', { price: 1500, category: 'Papelería' }),
    c: makeCamp('Detergente Magistral 500ml', { price: 1500, category: 'Limpieza' })
  },
  {
    name: 'Productos con nombres genéricos o incompletos',
    p: makeProd('Producto'),
    c: makeCamp('OFERTA MAYORISTA Producto x 12')
  },
  {
    name: 'Coincidencia exclusiva de marca desconocida (vocabulario abierto)',
    p: makeProd('Pintura Acrilica MarcaZeta 250 ml', { category: 'Librería' }),
    c: makeCamp('Pincel Chato MarcaZeta 250 ml', { category: 'Librería' })
  },
  {
    name: 'Coincidencia exclusiva de peso equivalente (1 kg vs 1000 g)',
    p: makeProd('Azucar Ledesma 1 kg', { category: 'Almacén' }),
    c: makeCamp('Arroz Gallo 1000 g', { category: 'Almacén' })
  },
  {
    name: 'Código de barras inválido (dígito verificador corrupto) no fuerza match',
    p: makeProd('Salsa lista Arcor', { code: '7790895000990' }),
    c: makeCamp('Chocolates Arcor', { barcode: '7790895000990' })
  },
  {
    name: 'Código de barras trivial (0000000000000) rechazado',
    p: makeProd('Galletitas Oreo', { code: '0000000000000' }),
    c: makeCamp('Caramelos Sugus', { barcode: '0000000000000' })
  },
  {
    name: 'Código de barras válido contradictorio con tipo de producto (Salsa vs Chocolate)',
    p: makeProd('Salsa lista Arcor', { code: '7790895000997' }),
    c: makeCamp('Chocolates Arcor', { barcode: '7790895000997' }),
    expectedReason: 'BARCODE_CONTRADICTION'
  },
  {
    name: 'Modificadores excluyentes multi-palabra: Sidra Del Valle vs Sidra Real',
    p: makeProd('Sidra Del Valle 750 ml', { category: 'Bebidas' }),
    c: makeCamp('Sidra Real 750 ml', { category: 'Bebidas' })
  },
  {
    name: 'Campaña pausada nunca se recomienda',
    p: makeProd('Salsa lista Arcor 340g'),
    c: makeCamp('Salsa lista Arcor 340g', { status: 'paused' })
  }
];

for (const tc of negativeCases) {
  const ev = evaluateOfferMatch(tc.p, tc.c);
  const autoMatch = findMatchingOfferForProduct(tc.p, [tc.c]);
  const reasonOk = !tc.expectedReason || ev.reason === tc.expectedReason;
  assert(
    ev.classification === MATCH_CLASS.NONE && autoMatch === null && reasonOk,
    tc.name,
    `class=${ev.classification}, reason=${ev.reason}`
  );
}

assert(isValidBarcode('7790895000997') === true, 'Validador EAN-13 acepta código GS1 válido (7790895000997)');
assert(isValidBarcode('7790580123451') === true, 'Validador EAN-13 acepta ejemplo sintético válido (7790580123451)');
assert(isValidBarcode('7790895000990') === false, 'Validador EAN-13 rechaza dígito verificador inválido');
assert(isValidBarcode('0000000000000') === false, 'Validador EAN-13 rechaza secuencia trivial de ceros');

console.log('\n--- 7. Casos positivos multirubro (alta confianza exact) ---');
const positiveCases = [
  {
    name: 'Mismo producto exacto: Salsa lista Arcor 340g ↔ OFERTA MAYORISTA Salsa Lista Arcor 340 g x 12 u.',
    p: makeProd('Salsa lista Arcor 340g', { category: '🥫 Almacén' }),
    c: makeCamp('OFERTA MAYORISTA Salsa Lista Arcor 340 g x 12 u.', { category: 'Almacén' })
  },
  {
    name: 'Palabras en diferente orden: Arcor Lista Salsa 340g ↔ Salsa Lista Arcor 340g',
    p: makeProd('Arcor Lista Salsa 340g', { category: 'Almacén' }),
    c: makeCamp('Salsa Lista Arcor 340 g', { category: 'Almacén' })
  },
  {
    name: 'Abreviaturas compatibles: Gall. Oreo 118g ↔ PROMO Galletitas Oreo 118 g x 12',
    p: makeProd('Gall. Oreo 118g', { category: 'Almacén' }),
    c: makeCamp('PROMO Galletitas Oreo 118 g x 12', { category: 'Almacén' })
  },
  {
    name: 'Abreviaturas Perfumería: Shamp. Sedal 340ml ↔ PACK Shampoo Sedal 340 ml x 6 u.',
    p: makeProd('Shamp. Sedal 340ml', { category: 'Perfumería' }),
    c: makeCamp('PACK Shampoo Sedal 340 ml x 6 u.', { category: 'Perfumería' })
  },
  {
    name: 'Abreviaturas Papelería: Cuad. A4 Rivadavia 80 hjs ↔ OFERTA Cuaderno A4 Rivadavia 80 hojas x 10',
    p: makeProd('Cuad. A4 Rivadavia 80 hjs', { category: 'Papelería' }),
    c: makeCamp('OFERTA Cuaderno A4 Rivadavia 80 hojas x 10', { category: 'Papelería' })
  },
  {
    name: 'Código de barras válido e idéntico vía B2B_META (info ausente no contradice)',
    p: makeProd('Coca Cola Original', { code: '7790895000997', category: 'Bebidas' }),
    c: makeCamp('🔥 PACK GASEOSA COLA x 6', {
      category: 'Bebidas',
      description: 'Promo\n<!--B2B_META:{"productMatch":{"barcodes":["7790895000997"],"productType":"gaseosa","brand":"Coca-Cola","unitMeasure":{"value":2250,"unit":"ml"},"packUnits":6}}-->'
    })
  },
  {
    name: 'Unidades equivalentes peso: Yerba Taragui 1 kg ↔ Yerba Mate Taragui 1000 g',
    p: makeProd('Yerba Taragui 1 kg', { category: 'Almacén' }),
    c: makeCamp('PROMO MAYORISTA Yerba Mate Taragui 1000 g x 10', { category: 'Almacén' })
  },
  {
    name: 'Unidades equivalentes volumen: Leche La Serenisima Entera 1 litro ↔ 1000 ml',
    p: makeProd('Leche La Serenísima Entera 1 litro', { category: 'Lácteos' }),
    c: makeCamp('PACK Leche La Serenisima Entera 1000 ml x 12', { category: 'Lácteos' })
  },
  {
    name: 'Individual vs Pack verificado: Coca-Cola 2.25L ↔ 🔥 PACK COCA-COLA 2.25L x 6 U.',
    p: makeProd('Coca-Cola 2.25L', { category: 'Bebidas' }),
    c: makeCamp('🔥 PACK COCA-COLA 2.25L x 6 U.', { category: 'Bebidas' })
  },
  {
    name: 'Títulos publicitarios OFERTA/PROMO/PACK/MAYORISTA: Cerveza Quilmes 1L',
    p: makeProd('Cerveza Quilmes 1000 ml', { category: 'Bebidas' }),
    c: makeCamp('OFERTA PROMO MAYORISTA PACK Cerveza Quilmes 1 L x 6 u.', { category: 'Bebidas' })
  },
  {
    name: 'Pet Shop: Alimento para gatos Whiskas 1.5 kg ↔ Whiskas Alimento para Gatos 1500g',
    p: makeProd('Alimento para gatos Whiskas 1.5 kg', { category: 'Mascotas' }),
    c: makeCamp('PROMO Whiskas Alimento para Gatos 1500g', { category: 'Mascotas' })
  },
  {
    name: 'Barbería: Pomada para cabello Suavecito 100g ↔ Cera para cabello Suavecito 100 g',
    p: makeProd('Pomada para cabello Suavecito 100g', { category: 'Barbería' }),
    c: makeCamp('OFERTA Cera para cabello Suavecito 100 g x 6', { category: 'Barbería' })
  },
  {
    name: 'Productos sueltos por peso: Avena arrollada suelta 1 kg ↔ Avena arrollada a granel 1000 g',
    p: makeProd('Avena arrollada suelta 1 kg', { category: 'Granel', unitType: 'kg' }),
    c: makeCamp('MAYORISTA Avena arrollada a granel 1000 g', { category: 'Almacén' })
  },
  {
    name: 'Vocabulario abierto fuera de diccionario: Toner Laserjet 85A ↔ PACK Toner Laserjet 85A x 2',
    p: makeProd('Toner Laserjet 85A', { category: 'Papelería' }),
    c: makeCamp('OFERTA PACK Toner Laserjet 85A x 2', { category: 'Papelería' })
  },
  {
    name: 'Tolerancia ortográfica controlada CON evidencia corroborante: Mayonesa ↔ Mayoneza Hellmanns 500g',
    p: makeProd('Mayonesa Hellmanns 500g', { category: 'Almacén' }),
    c: makeCamp('Mayoneza Hellmanns 500 g', { category: 'Almacén' })
  },
  {
    name: 'Descripción aporta marca: Fernet Branca ↔ Pack Fernet x20 (desc: Pack de Fernet Branca)',
    p: makeProd('Fernet Branca', { category: 'Bebidas' }),
    c: makeCamp('Pack Fernet x20', { category: 'Bebidas', description: 'Pack de Fernet Branca x20, envio a domicilio' })
  }
];

for (const tc of positiveCases) {
  const ev = evaluateOfferMatch(tc.p, tc.c);
  const autoMatch = findMatchingOfferForProduct(tc.p, [tc.c]);
  assert(
    ev.classification === MATCH_CLASS.EXACT && autoMatch !== null && autoMatch.classification === MATCH_CLASS.EXACT,
    tc.name,
    `score=${ev.score}, reason=${ev.reason}`
  );
}

console.log('\n--- 8. Casos de alternativas comerciales (nunca alerta automática exacta) ---');
const alternativeCases = [
  ['Salsa lista de diferentes marcas: Arcor vs Knorr', makeProd('Salsa lista Arcor 340g', { category: 'Almacén' }), makeCamp('Salsa Lista Knorr 340 g', { category: 'Almacén' })],
  ['Bebidas cola de diferentes marcas: Coca-Cola 2.25L vs Pepsi 2.25L', makeProd('Coca-Cola 2.25L', { category: 'Bebidas' }), makeCamp('Pepsi 2.25L', { category: 'Bebidas' })],
  ['Diferente presentación/tamaño: Coca-Cola 500 ml vs Coca-Cola 2 litros', makeProd('Coca-Cola 500 ml', { category: 'Bebidas' }), makeCamp('Coca-Cola 2 litros', { category: 'Bebidas' })],
  ['Diferente tamaño en pack: Coca-Cola 500 ml vs 🔥 PACK COCA-COLA 2.25L x 6 U.', makeProd('Coca-Cola 500 ml', { category: 'Bebidas' }), makeCamp('🔥 PACK COCA-COLA 2.25L x 6 U.', { category: 'Bebidas' })],
  ['Pack sin medida individual verificada: Coca-Cola 500 ml vs Pack Coca Cola x30', makeProd('Coca-Cola 500 ml', { category: 'Bebidas' }), makeCamp('Pack Coca Cola x30', { category: 'Bebidas' })],
  ['Variante compatible: Salsa Fileto vs Salsa Portuguesa Arcor 340g', makeProd('Salsa lista Arcor Fileto 340g', { category: 'Almacén' }), makeCamp('Salsa lista Arcor Portuguesa 340g', { category: 'Almacén' })],
  ['Variante azúcar compatible: Coca-Cola Común vs Zero 500 ml', makeProd('Coca-Cola Común 500 ml', { category: 'Bebidas' }), makeCamp('Coca-Cola Zero 500 ml', { category: 'Bebidas' })]
];
for (const [label, p, c] of alternativeCases) {
  const ev = evaluateOfferMatch(p, c);
  const autoMatch = findMatchingOfferForProduct(p, [c]);
  const opps = getLowStockReplenishmentOpportunities([p], [c]);
  const cands = findOfferCandidatesForProduct(p, [c]);
  assert(
    ev.classification === MATCH_CLASS.ALTERNATIVE && autoMatch === null && opps.length === 0 && cands.exactMatch === null && cands.alternatives.length === 1,
    label,
    `reason=${ev.reason}`
  );
}

console.log('\n--- 9. Barcodes contradictorios y equivalencia GS1 ---');
const barcodeContradictions = [
  ['Contradicción marca con mismo EAN: Coca-Cola vs Pepsi', makeProd('Coca-Cola 500 ml', { code: '7790895000997' }), makeCamp('Pepsi 500 ml', { barcode: '7790895000997' }), 'brand'],
  ['Contradicción tamaño con mismo EAN: 500 ml vs 2 litros', makeProd('Coca-Cola 500 ml', { code: '7790895000997' }), makeCamp('Coca-Cola 2 litros', { barcode: '7790895000997' }), 'measure'],
  ['Contradicción variante con mismo EAN: Común vs Zero', makeProd('Coca-Cola Común 500 ml', { code: '7790895000997' }), makeCamp('Coca-Cola Zero 500 ml', { barcode: '7790895000997' }), 'variant'],
  ['Contradicción presentación con mismo EAN: Lata vs Botella Vidrio', makeProd('Coca-Cola Lata 354 ml', { code: '7790895000997' }), makeCamp('Coca-Cola Botella Vidrio 354 ml', { barcode: '7790895000997' }), 'presentation']
];
for (const [label, p, c, expectedContradiction] of barcodeContradictions) {
  const ev = evaluateOfferMatch(p, c);
  assert(
    ev.classification === MATCH_CLASS.NONE && ev.reason === 'BARCODE_CONTRADICTION' && ev.signals?.contradictions?.includes(expectedContradiction),
    label
  );
}
assert(normalizeBarcode('049000042566') === '0049000042566' && normalizeBarcode('00049000042566') === '0049000042566', 'Equivalencia canónica GS1: UPC-A === EAN-13 === GTIN-14 indicador 0');
assert(
  evaluateOfferMatch(makeProd('Coca-Cola Lata 354 ml', { code: '049000042566' }), makeCamp('PACK Coca-Cola Lata 354 ml x 6', { barcode: '00049000042566' })).classification === MATCH_CLASS.EXACT,
  'Match exacto por equivalencia canónica UPC-A ↔ GTIN-14'
);

console.log('\n--- 10. Combos heterogéneos, packs homogéneos, títulos Y/+ y descripciones ---');
assert(evaluateOfferMatch(makeProd('Papas fritas Lays 150g'), makeCamp("🍿 COMBO SNACKS LAY'S + DORITOS")).reason === 'HETEROGENEOUS_COMBO_CAMPAIGN', "Combo heterogéneo LAY'S + DORITOS rechazado para Papas Lays");
assert(evaluateOfferMatch(makeProd('Coca-Cola 2.25L'), makeCamp('Combo Fernet Branca 750ml + 2 Coca-Cola 2.25L')).reason === 'HETEROGENEOUS_COMBO_CAMPAIGN', 'Combo heterogéneo Fernet + Coca-Cola rechazado');
assert(evaluateOfferMatch(makeProd('Shampoo Sedal 340 ml'), makeCamp('Combo Shampoo y Acondicionador Sedal 340 ml')).reason === 'HETEROGENEOUS_COMBO_CAMPAIGN', 'Combo Shampoo y Acondicionador rechazado');
assert(evaluateOfferMatch(makeProd('Coca-Cola 2.25L'), makeCamp('PACK 6 + 2 GRATIS Coca-Cola 2.25L')).classification === MATCH_CLASS.EXACT, 'Pack homogéneo con "+" (PACK 6 + 2 GRATIS) aceptado');
assert(evaluateOfferMatch(makeProd('Salsa lista Arcor 340g'), makeCamp('Salsa Lista Arcor 340 g + 15% OFF')).classification === MATCH_CLASS.EXACT, 'Título legítimo "+ 15% OFF" aceptado');
assert(evaluateOfferMatch(makeProd('Shampoo Head & Shoulders 375ml'), makeCamp('PACK Shampoo Head y Shoulders 375 ml x 6')).classification === MATCH_CLASS.EXACT, 'Marca legítima con "&"/"y" aceptada');
assert(evaluateOfferMatch(makeProd('Salsa lista Arcor tomate y albahaca 340g'), makeCamp('OFERTA Salsa Lista Arcor Tomate y Albahaca 340 g x 12')).classification === MATCH_CLASS.EXACT, 'Título legítimo con "y" aceptado');
assert(
  evaluateOfferMatch(makeProd('Coca-Cola 2.25L'), makeCamp('Pack Fernet Branca 750ml x 6', { description: 'Ideal para combinar con Coca-Cola 2.25L' })).classification === MATCH_CLASS.NONE &&
  evaluateOfferMatch(makeProd('Galletitas Arcor'), makeCamp('Display Chocolates Arcor', { description: 'Solo chocolates. No incluye galletitas ni caramelos.' })).classification === MATCH_CLASS.NONE &&
  evaluateOfferMatch(makeProd('Maní salado 100g'), makeCamp('Pack Cerveza Quilmes 1L x 6', { description: 'Llevando 3 cajas llevas maní salado 100g de regalo.' })).classification === MATCH_CLASS.NONE,
  'Descripciones con acompañamientos, exclusiones y regalos nunca generan coincidencias falsas'
);

console.log('\n--- 11. Invalidación de cachés WeakMap, vigencia temporal y stock tras venta ---');
{
  const prodMut = makeProd('Salsa lista Arcor 340g', { id: 'mut-p1', stock: 2, category: 'Almacén' });
  const campMut = makeCamp('OFERTA Salsa Lista Arcor 340 g x 12', { id: 'mut-c1', category: 'Almacén', endDate: '2026-12-10' });
  const campArr = [campMut];
  const tBefore = Date.parse('2026-12-10T15:00:00-03:00');
  const tAfter = Date.parse('2026-12-11T00:01:00-03:00');

  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) !== null, 'Caché: match inicial válido antes del vencimiento');
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tAfter }) === null, 'Vencimiento temporal respetado sin modificar objeto ni array');
  campMut.status = 'paused';
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) === null, 'Mutación in-place campaign.status=paused invalida inmediatamente');
  campMut.status = 'active';
  campMut.isQuotaExhausted = true;
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) === null, 'Mutación in-place isQuotaExhausted=true rechaza inmediatamente');
  campMut.isQuotaExhausted = false;
  prodMut.name = 'Chocolates Arcor 100g';
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) === null, 'Mutación in-place product.name invalida caché inmediatamente');
  prodMut.name = 'Salsa lista Arcor 340g';
  campMut.description = '<!--B2B_META:{"productMatch":{"brand":"Knorr","productType":"salsa_tomate"}}-->';
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) === null, 'Mutación in-place de B2B_META invalida caché y degrada a alternativa');
  campMut.description = '';
  campMut.productMatch = { brand: 'Arcor', productType: 'salsa_tomate', unitMeasure: { value: 340, unit: 'g' } };
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) !== null, 'productMatch compatible aceptado');
  campMut.productMatch.unitMeasure.value = 1000;
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) === null, 'Mutación profunda productMatch.unitMeasure.value invalida caché');
  delete campMut.productMatch;
  campArr.pop();
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) === null, 'Mutación in-place array campaigns (pop) invalida índice');
  campArr.push(campMut);
  assert(findMatchingOfferForProduct(prodMut, campArr, { now: tBefore }) !== null, 'Mutación in-place array campaigns (push) reconstruye índice');

  const p0 = makeProd('Salsa lista Arcor 340g', { id: 'stk-1', stock: 6, stockAlert: 5 });
  const p1 = { ...p0, stock: 4 };
  const p2 = { ...p1, stock: 20 };
  assert(
    getLowStockReplenishmentOpportunities([p0], campArr, { now: tBefore }).length === 0 &&
    getLowStockReplenishmentOpportunities([p1], campArr, { now: tBefore }).length === 1 &&
    getLowStockReplenishmentOpportunities([p2], campArr, { now: tBefore }).length === 0,
    'Flujo de venta y reposición sin recomendaciones obsoletas'
  );
}

console.log('\n--- 12. Rotación, catálogo general y rendimiento caliente ---');
{
  const camps = [
    { id: 'c-sidra', title: 'Sidra 750ml', status: 'active', isSmartAdvertising: true },
    { id: 'c-combo', title: "🍿 COMBO SNACKS LAY'S + DORITOS", status: 'active', isSmartAdvertising: false },
    { id: 'c-choc', title: '⚡ 15% EXTRA EN CHOCOLATES ARCOR', status: 'active', isSmartAdvertising: false }
  ];
  const prods = [
    { id: 1, name: 'Sidras', stock: 2, stockAlert: 5, isActive: true },
    { id: 2, name: 'Salsa lista Arcor', stock: 2, stockAlert: 5, isActive: true }
  ];
  const smartOpps = getLowStockReplenishmentOpportunities(prods, camps.filter(c => c.isSmartAdvertising));
  const seq = buildPriorityRotationSequence(camps, new Set(smartOpps.map(o => o.campaign.id)));
  assert(
    smartOpps.length === 1 && seq[0].id === 'c-sidra' && camps.every(c => seq.some(s => s.id === c.id)),
    'Rotación inteligente y catálogo general B2B preservados íntegramente'
  );

  // Rendimiento caliente Inventario.jsx (250 low-stock x 50 camp)
  const invProds = Array.from({ length: 250 }, (_, i) => ({ id: `ip-${i}`, name: i % 2 === 0 ? 'Salsa lista Arcor 340g' : 'Coca-Cola 2.25L', stock: 2, stockAlert: 5, isActive: true }));
  const invCamps = Array.from({ length: 50 }, (_, j) => ({ id: `ic-${j}`, title: j % 2 === 0 ? '⚡ 15% EXTRA EN CHOCOLATES ARCOR' : '🔥 PACK COCA-COLA 2.25L x 6 U.', status: 'active' }));
  for (const p of invProds) findMatchingOfferForProduct(p, invCamps); // warm
  const t0 = performance.now();
  for (const p of invProds) findMatchingOfferForProduct(p, invCamps);
  const warmMs = performance.now() - t0;
  assert(warmMs < 20, 'Rendimiento caliente bucle Inventario (250×50) < 20 ms', `${warmMs.toFixed(2)} ms`);
}

console.log('\n--- 13. M1: Unidades reales del POS (Peso (Kg), Gramos (g), Litro (L)) y campo Marca en kioscos ---');
{
  // Verificar effectiveBulk con los strings reales del POS (sin alterar reglas generales de matching)
  const descKg = parseItemDescriptorUncached(makeProd('Azúcar', { id: 'm1-kg', unitType: 'Peso (Kg)', stock: 1 }), false);
  const descG = parseItemDescriptorUncached(makeProd('Jamón cocido', { id: 'm1-g', unitType: 'Gramos (g)', stock: 100 }), false);
  const descL = parseItemDescriptorUncached(makeProd('Lavandina', { id: 'm1-l', unitType: 'Litro (L)', stock: 2 }), false);
  const descU = parseItemDescriptorUncached(makeProd('Azúcar Ledesma 1kg', { id: 'm1-u', unitType: 'Unitario', stock: 2 }), false);

  assert(descKg.isBulk === true, 'M1: unitType "Peso (Kg)" marca effectiveBulk = true');
  assert(descG.isBulk === true, 'M1: unitType "Gramos (g)" marca effectiveBulk = true');
  assert(descL.isBulk === true, 'M1: unitType "Litro (L)" marca effectiveBulk = true');
  assert(descU.isBulk === false, 'M1: unitType "Unitario" mantiene effectiveBulk = false');

  // Campo Marca en producto de kiosco mejora identificación sin cambiar algoritmo
  const prodConMarca = makeProd('Salsa lista 340g', { id: 'm1-brand', brand: 'Arcor', unitType: 'Unitario', stock: 2 });
  const campSalsaArcor = makeCamp('Salsa lista Arcor 340g x 12 unidades', { id: 'm1-c-salsa' });
  const campChocArcor = makeCamp('15% EXTRA EN CHOCOLATES ARCOR', { id: 'm1-c-choc' });
  const resBrandMatch = evaluateOfferMatch(prodConMarca, campSalsaArcor);
  const resBrandReject = evaluateOfferMatch(prodConMarca, campChocArcor);
  assert(resBrandMatch.classification === 'exact', 'Marca en kiosco refuerza match exacto con oferta del mismo producto', resBrandMatch.classification);
  assert(resBrandReject.classification === 'none', 'Marca en kiosco nunca provoca falso positivo con otro producto de la misma marca', resBrandReject.reason);
}

console.log('\n====================================================');
console.log(`RESUMEN: Total: ${totalTests} | Aprobadas: ${passedTests} | Fallidas: ${failedTests}`);
console.log('====================================================');

if (failedTests > 0) {
  process.exit(1);
} else {
  console.log('🎯 TODAS LAS PRUEBAS PASARON SATISFACTORIAMENTE.\n');
}
