// ==============================================================================
// Simple ProX (Candidato v1.3.14) — Motor Conservador de Reposición Inteligente B2B
// Archivo candidato aislado: scratch/stock_matcher_v1314/stockOfferMatcher.candidate.js
//
// Principio rector:
//   Es preferible NO recomendar ninguna oferta antes que recomendar una oferta incorrecta.
//
// Características:
//   - Determinista, 100% offline, sin dependencias externas ni servicios de IA.
//   - Multirubro: kioscos, almacenes, despensas, minimercados, pet shops,
//     papelerías, perfumerías, barberías y productos sueltos por peso/volumen.
//   - Separa conceptualmente: tipo de producto, marca, variante/sabor,
//     presentación, peso/volumen individual, unidades por pack y código de barras.
//   - Distingue 3 resultados: 'exact', 'alternative' y 'none'.
//   - Validación estricta GS1 (EAN-8 / UPC-A / EAN-13 / GTIN-14) con equivalencia
//     canónica y rechazo explícito de contradicciones (BARCODE_CONTRADICTION).
//   - Detección conservadora de combos heterogéneos y limpieza de menciones
//     incidentales (exclusiones, acompañamientos, regalos) en descripciones.
//   - Expresiones regulares precompiladas + cachés WeakMap con invalidación
//     exhaustiva por firma de campos y evaluación dinámica de stock/vigencia/cupos.
// ==============================================================================

export const MATCH_CLASS = Object.freeze({
  EXACT: 'exact',
  ALTERNATIVE: 'alternative',
  NONE: 'none'
});

const INELIGIBLE_CAMPAIGN_STATUSES = new Set([
  'finished',
  'deleted',
  'paused',
  'draft',
  'cancelled',
  'canceled',
  'expired'
]);

const GENERIC_CATEGORIES = new Set([
  '', 'todas', 'todos', 'general', 'otros', 'otro', 'varios',
  'kiosco', 'almacen general', 'sin categoria', 'productos'
]);

const STOP_WORDS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'un', 'una', 'unos', 'unas',
  'en', 'con', 'sin', 'por', 'para', 'y', 'e', 'o', 'u', 'al', 'a', 'su', 'sus',
  'mi', 'tu', 'mas', 'muy', 'tipo', 'estilo', 'linea', 'marca', 'calidad'
]);

const PROMO_AND_GENERIC_NOISE = new Set([
  'oferta', 'ofertas', 'promo', 'promos', 'promocion', 'promociones',
  'pack', 'packs', 'combo', 'combos', 'caja', 'cajas', 'cajon', 'cajones',
  'bulto', 'bultos', 'display', 'displays', 'mayorista', 'mayoristas',
  'extra', 'especial', 'especiales', 'super', 'mega', 'hiper', 'imperdible',
  'descuento', 'descuentos', 'off', 'ahorro', 'nuevo', 'nueva', 'nuevos',
  'envio', 'domicilio', 'gratis', 'regalo', 'exclusivo', 'exclusiva', 'comercio',
  'comercios', 'nacional', 'importado', 'importada', 'variado', 'variados',
  'variada', 'variadas', 'surtido', 'surtidos', 'surtida', 'surtidas',
  'producto', 'productos', 'articulo', 'articulos', 'item', 'items',
  'unidad', 'unidades', 'unid', 'und', 'uds', 'u', 'x', 'lista', 'listo',
  'clasico', 'clasica', 'original', 'tradicional', 'grande', 'chico', 'chica',
  'mediano', 'mediana', 'familiar', 'economico', 'economica', 'premium',
  'copia', 'prueba', 'test', 'comercial', 'comprando', 'llevando'
]);

const ABBREVIATION_MAP = new Map([
  ['gall', 'galletita'], ['gallet', 'galletita'], ['galletas', 'galletita'],
  ['choc', 'chocolate'], ['chocol', 'chocolate'], ['gase', 'gaseosa'],
  ['gas', 'gaseosa'], ['cig', 'cigarrillo'], ['cigarr', 'cigarrillo'],
  ['alf', 'alfajor'], ['alfaj', 'alfajor'], ['mayo', 'mayonesa'],
  ['yerb', 'yerba'], ['cerv', 'cerveza'], ['acond', 'acondicionador'],
  ['shamp', 'shampoo'], ['champu', 'shampoo'], ['desod', 'desodorante'],
  ['deterg', 'detergente'], ['lavand', 'lavandina'], ['cuad', 'cuaderno'],
  ['cuadern', 'cuaderno'], ['hig', 'higienico'], ['min', 'mineral'],
  ['alim', 'alimento'], ['balanc', 'balanceado'], ['caram', 'caramelo'],
  ['golo', 'golosina'], ['golos', 'golosina'], ['bot', 'botella'],
  ['ret', 'retornable'], ['desc', 'descartable'], ['azuc', 'azucar'],
  ['descaf', 'descafeinado'], ['deslact', 'deslactosada'], ['semidesc', 'semidescremada'],
  ['descrem', 'descremada'], ['ent', 'entera'], ['trit', 'triturado'],
  ['tom', 'tomate'], ['sals', 'salsa'], ['fid', 'fideo'],
  ['esp', 'espuma'], ['afeit', 'afeitar'], ['pom', 'pomada'],
  ['unid', 'unidad'], ['u', 'unidad']
]);

// Frases compuestas de tipo de producto (precompiladas, evaluadas antes que palabras sueltas)
const COMPOUND_PRODUCT_TYPES = [
  // Pet shops
  { pattern: /\b(?:alimento|comida|balanceado|croquetas?|snacks?|premios?)\s+(?:para\s+)?(?:perros?|cachorros?|caninos?)\b/i, type: 'alimento_perro' },
  { pattern: /\b(?:alimento|comida|balanceado|croquetas?|snacks?|premios?)\s+(?:para\s+)?(?:gatos?|gatitos?|felinos?)\b/i, type: 'alimento_gato' },
  { pattern: /\b(?:perros?|cachorros?|caninos?)\s+(?:alimento|comida|balanceado)\b/i, type: 'alimento_perro' },
  { pattern: /\b(?:gatos?|gatitos?|felinos?)\s+(?:alimento|comida|balanceado)\b/i, type: 'alimento_gato' },
  { pattern: /\b(?:piedras?|arena)\s+(?:sanitarias?|para\s+gatos?)\b/i, type: 'piedra_sanitaria' },
  { pattern: /\bshampoo\s+(?:para\s+)?(?:perros?|gatos?|mascotas?)\b/i, type: 'shampoo_mascota' },

  // Papelería
  { pattern: /\bresma\s+(?:de\s+)?papel\b/i, type: 'resma' },
  { pattern: /\bhojas?\s+(?:de\s+)?repuesto\b/i, type: 'repuesto_escolar' },
  { pattern: /\bgomas?\s+(?:de\s+)?borrar\b/i, type: 'goma_borrar' },
  { pattern: /\bcinta\s+(?:adhesiva|scotch|embalar|papel|aisladora)\b/i, type: 'cinta_adhesiva' },

  // Perfumería / Higiene / Barbería
  { pattern: /\bcrema\s+(?:de\s+)?enjuague\b/i, type: 'acondicionador' },
  { pattern: /\bpapel\s+higienico\b/i, type: 'papel_higienico' },
  { pattern: /\brollo\s+(?:de\s+)?cocina\b/i, type: 'rollo_cocina' },
  { pattern: /\bpasta\s+(?:dental|de\s+dientes)\b/i, type: 'pasta_dental' },
  { pattern: /\bcepillo\s+(?:dental|de\s+dientes)\b/i, type: 'cepillo_dental' },
  { pattern: /\b(?:espuma|gel|crema)\s+(?:de|para)\s+afeitar\b/i, type: 'espuma_afeitar' },
  { pattern: /\b(?:after\s+shave|locion\s+post\s+afeitado|post\s+afeitado)\b/i, type: 'after_shave' },
  { pattern: /\baceite\s+(?:para\s+)?barba\b/i, type: 'aceite_barba' },
  { pattern: /\bbalsamo\s+(?:para\s+)?barba\b/i, type: 'balsamo_barba' },
  { pattern: /\b(?:cera|pomada|gel)\s+(?:para\s+)?(?:cabello|pelo|peinar|barberia)\b/i, type: 'fijador_cabello' },
  { pattern: /\b(?:hojas?|filos?)\s+(?:de\s+)?afeitar\b/i, type: 'filo_afeitar' },
  { pattern: /\bjabon\s+(?:liquido|en\s+polvo)\s+(?:para\s+)?ropa\b/i, type: 'jabon_ropa' },
  { pattern: /\bsuavizante\s+(?:para\s+)?ropa\b/i, type: 'suavizante_ropa' },

  // Alimentos y bebidas
  { pattern: /\byerba\s+mate\b/i, type: 'yerba' },
  { pattern: /\b(?:pure|extracto|pulpa)\s+(?:de\s+)?tomate\b/i, type: 'salsa_tomate' },
  { pattern: /\btomate\s+(?:triturado|perita|cubeteado|pelado)\b/i, type: 'tomate_conserva' },
  { pattern: /\bsalsa\s+(?:lista|de\s+tomate|pomarola|portuguesa|fileto|bolognesa|tuco|pizza)\b/i, type: 'salsa_tomate' },
  { pattern: /\bdulce\s+de\s+leche\b/i, type: 'dulce_leche' },
  { pattern: /\bleche\s+chocolatada\b/i, type: 'leche_chocolatada' },
  { pattern: /\bagua\s+(?:mineral|sin\s+gas|con\s+gas|saborizada|tonica)\b/i, type: 'agua' },
  { pattern: /\b(?:bebida\s+cola|gaseosa\s+cola)\b/i, type: 'gaseosa' },
  { pattern: /\b(?:papas\s+fritas|palitos\s+salados|mani\s+salado|chizitos)\b/i, type: 'snack' },
  { pattern: /\b(?:barra|barrita)\s+de\s+cereal\b/i, type: 'barra_cereal' }
];

const SINGLE_PRODUCT_TYPES = new Map([
  // Alimentos y kiosco
  ['salsa', 'salsa_tomate'], ['tuco', 'salsa_tomate'], ['pomarola', 'salsa_tomate'],
  ['tomate', 'tomate_conserva'], ['chocolate', 'chocolate'], ['chocolatin', 'chocolate'],
  ['bombon', 'chocolate'], ['galletita', 'galletita'], ['galleta', 'galletita'],
  ['bizcocho', 'galletita'], ['bizcochito', 'galletita'], ['oblea', 'galletita'],
  ['caramelo', 'caramelo'], ['chupetin', 'caramelo'], ['gomita', 'caramelo'],
  ['pastilla', 'caramelo'], ['chicle', 'chicle'], ['alfajor', 'alfajor'],
  ['turron', 'turron'], ['golosina', 'golosina'], ['snack', 'snack'],
  ['nachos', 'snack'], ['fideo', 'fideo'], ['pasta', 'fideo'],
  ['arroz', 'arroz'], ['harina', 'harina'], ['azucar', 'azucar'],
  ['edulcorante', 'edulcorante'], ['yerba', 'yerba'], ['cafe', 'cafe'],
  ['te', 'te'], ['matecocido', 'te'], ['aceite', 'aceite'],
  ['vinagre', 'vinagre'], ['leche', 'leche'], ['yogur', 'yogur'],
  ['yogurt', 'yogur'], ['queso', 'queso'], ['manteca', 'manteca'],
  ['margarina', 'manteca'], ['mayonesa', 'mayonesa'], ['ketchup', 'ketchup'],
  ['mostaza', 'mostaza'], ['mermelada', 'mermelada'], ['miel', 'miel'],
  ['pan', 'panificado'], ['factura', 'panificado'], ['budin', 'panificado'],
  ['helado', 'helado'], ['pollo', 'pollo'], ['huevo', 'huevo'],
  ['sal', 'sal'], ['especia', 'condimento'], ['condimento', 'condimento'],
  ['oregano', 'condimento'], ['pimenton', 'condimento'], ['pimienta', 'condimento'],
  ['legumbre', 'legumbre'], ['lenteja', 'legumbre'], ['poroto', 'legumbre'],
  ['garbanzo', 'legumbre'], ['avena', 'cereal'], ['cereal', 'cereal'],
  // Bebidas
  ['gaseosa', 'gaseosa'], ['soda', 'agua'], ['agua', 'agua'],
  ['jugo', 'jugo'], ['cerveza', 'cerveza'], ['birra', 'cerveza'],
  ['vino', 'vino'], ['sidra', 'sidra'], ['champagne', 'espumante'],
  ['espumante', 'espumante'], ['fernet', 'fernet'], ['aperitivo', 'aperitivo'],
  ['vermouth', 'aperitivo'], ['gin', 'destilado'], ['vodka', 'destilado'],
  ['whisky', 'destilado'], ['energizante', 'energizante'], ['isotonica', 'bebida_isotonica'],
  // Tabaco
  ['cigarrillo', 'cigarrillo'], ['tabaco', 'tabaco'], ['encendedor', 'encendedor'],
  // Pet shops
  ['balanceado', 'alimento_mascota'], ['pipeta', 'pipeta_mascota'],
  ['collar', 'collar_mascota'], ['correa', 'correa_mascota'],
  // Papelería
  ['cuaderno', 'cuaderno'], ['resma', 'resma'], ['carpeta', 'carpeta'],
  ['lapicera', 'lapicera'], ['boligrafo', 'lapicera'], ['lapiz', 'lapiz'],
  ['marcador', 'marcador'], ['resaltador', 'marcador'], ['fibron', 'marcador'],
  ['tijera', 'tijera'], ['regla', 'regla'], ['pegamento', 'pegamento'],
  ['plasticola', 'pegamento'], ['corrector', 'corrector'], ['block', 'block_papel'],
  ['agenda', 'agenda'], ['sobre', 'sobre_papel'],
  // Perfumería / Higiene / Barbería
  ['shampoo', 'shampoo'], ['acondicionador', 'acondicionador'], ['enjuague', 'acondicionador'],
  ['jabon', 'jabon'], ['desodorante', 'desodorante'], ['antitranspirante', 'desodorante'],
  ['perfume', 'perfume'], ['colonia', 'perfume'], ['crema', 'crema'],
  ['talco', 'talco'], ['panal', 'panal'], ['servilleta', 'servilleta'],
  ['cera', 'fijador_cabello'], ['pomada', 'fijador_cabello'], ['gel', 'fijador_cabello'],
  ['navaja', 'filo_afeitar'], ['maquina', 'maquina_afeitar'], ['peine', 'peine'],
  ['cepillo', 'cepillo'],
  // Limpieza
  ['detergente', 'detergente'], ['lavandina', 'lavandina'], ['desinfectante', 'desinfectante'],
  ['suavizante', 'suavizante_ropa'], ['limpiador', 'limpiador'], ['esponja', 'esponja'],
  ['trapo', 'trapo'], ['bolsa', 'bolsa_residuo']
]);

const KNOWN_BRAND_PHRASES = [
  { pattern: /\bcoca\s*cola\b/i, id: 'coca_cola', impliedType: 'gaseosa', impliedVariant: 'cola' },
  { pattern: /\bpepsi\s*cola\b/i, id: 'pepsi', impliedType: 'gaseosa', impliedVariant: 'cola' },
  { pattern: /\broyal\s+canin\b/i, id: 'royal_canin', impliedType: null },
  { pattern: /\bdog\s+chow\b/i, id: 'dog_chow', impliedType: 'alimento_perro' },
  { pattern: /\bcat\s+chow\b/i, id: 'cat_chow', impliedType: 'alimento_gato' },
  { pattern: /\bpro\s+plan\b/i, id: 'pro_plan', impliedType: null },
  { pattern: /\bfaber\s+castell\b/i, id: 'faber_castell', impliedType: null },
  { pattern: /\bla\s+serenisima\b/i, id: 'la_serenisima', impliedType: null },
  { pattern: /\bla\s+campagnola\b/i, id: 'la_campagnola', impliedType: null },
  { pattern: /\bhead\s+(?:and|&|y)\s+shoulders\b/i, id: 'head_shoulders', impliedType: null },
  { pattern: /\blucky\s+strike\b/i, id: 'lucky_strike', impliedType: 'cigarrillo' },
  { pattern: /\bred\s+bull\b/i, id: 'red_bull', impliedType: 'energizante' },
  { pattern: /\bdel\s+valle\b/i, id: 'del_valle', impliedType: null },
  { pattern: /\brama\s+caida\b/i, id: 'rama_caida', impliedType: null },
  { pattern: /\bsaenz\s+briones\b/i, id: 'saenz_briones', impliedType: null },
  { pattern: /\bbutter\s+toffees?\b/i, id: 'butter_toffees', impliedType: 'caramelo' },
  { pattern: /\blays\b|\blay\s*s\b/i, id: 'lays', impliedType: 'snack' },
  { pattern: /\bdoritos\b/i, id: 'doritos', impliedType: 'snack' }
];

const KNOWN_BRAND_TOKENS = new Map([
  // Alimentos / Kiosco / Bebidas
  ['arcor', { id: 'arcor', impliedType: null }], ['bagley', { id: 'bagley', impliedType: null }],
  ['terrabusi', { id: 'terrabusi', impliedType: null }], ['nestle', { id: 'nestle', impliedType: null }],
  ['mondelez', { id: 'mondelez', impliedType: null }], ['milka', { id: 'milka', impliedType: null }],
  ['aguila', { id: 'aguila', impliedType: null }], ['cofler', { id: 'cofler', impliedType: 'chocolate' }],
  ['bonobon', { id: 'bonobon', impliedType: 'chocolate' }], ['tofi', { id: 'tofi', impliedType: 'chocolate' }],
  ['oreo', { id: 'oreo', impliedType: 'galletita' }],
  ['pepsi', { id: 'pepsi', impliedType: 'gaseosa', impliedVariant: 'cola' }],
  ['manaos', { id: 'manaos', impliedType: 'gaseosa' }],
  ['sprite', { id: 'sprite', impliedType: 'gaseosa', impliedVariant: 'lima_limon' }],
  ['fanta', { id: 'fanta', impliedType: 'gaseosa', impliedVariant: 'naranja' }],
  ['sevenup', { id: '7up', impliedType: 'gaseosa', impliedVariant: 'lima_limon' }],
  ['7up', { id: '7up', impliedType: 'gaseosa', impliedVariant: 'lima_limon' }],
  ['talca', { id: 'talca', impliedType: 'gaseosa' }], ['cunnington', { id: 'cunnington', impliedType: 'gaseosa' }],
  ['bonaqua', { id: 'bonaqua', impliedType: 'agua' }], ['villavicencio', { id: 'villavicencio', impliedType: 'agua' }],
  ['eco', { id: 'eco', impliedType: null }], ['glaciar', { id: 'glaciar', impliedType: 'agua' }],
  ['kin', { id: 'kin', impliedType: 'agua' }], ['quilmes', { id: 'quilmes', impliedType: 'cerveza' }],
  ['brahma', { id: 'brahma', impliedType: 'cerveza' }], ['heineken', { id: 'heineken', impliedType: 'cerveza' }],
  ['stella', { id: 'stella', impliedType: 'cerveza' }], ['budweiser', { id: 'budweiser', impliedType: 'cerveza' }],
  ['schneider', { id: 'schneider', impliedType: 'cerveza' }], ['speed', { id: 'speed', impliedType: 'energizante' }],
  ['monster', { id: 'monster', impliedType: 'energizante' }], ['branca', { id: 'branca', impliedType: 'fernet' }],
  ['toro', { id: 'toro', impliedType: null }], ['knorr', { id: 'knorr', impliedType: null }],
  ['marolio', { id: 'marolio', impliedType: null }], ['molinos', { id: 'molinos', impliedType: null }],
  ['matarazzo', { id: 'matarazzo', impliedType: 'fideo' }], ['lucchetti', { id: 'lucchetti', impliedType: null }],
  ['hellmanns', { id: 'hellmanns', impliedType: null }], ['natura', { id: 'natura', impliedType: null }],
  ['taragui', { id: 'taragui', impliedType: 'yerba' }], ['playadito', { id: 'playadito', impliedType: 'yerba' }],
  ['amanda', { id: 'amanda', impliedType: 'yerba' }], ['rosamonte', { id: 'rosamonte', impliedType: 'yerba' }],
  ['cbse', { id: 'cbse', impliedType: 'yerba' }], ['sancor', { id: 'sancor', impliedType: null }],
  ['ilolay', { id: 'ilolay', impliedType: null }], ['marlboro', { id: 'marlboro', impliedType: 'cigarrillo' }],
  ['philip', { id: 'philip_morris', impliedType: 'cigarrillo' }], ['lucky', { id: 'lucky_strike', impliedType: 'cigarrillo' }],
  ['camel', { id: 'camel', impliedType: 'cigarrillo' }], ['chesterfield', { id: 'chesterfield', impliedType: 'cigarrillo' }],
  // Pet shops
  ['pedigree', { id: 'pedigree', impliedType: 'alimento_perro' }], ['whiskas', { id: 'whiskas', impliedType: 'alimento_gato' }],
  ['purina', { id: 'purina', impliedType: null }], ['eukanuba', { id: 'eukanuba', impliedType: null }],
  ['vitalcan', { id: 'vitalcan', impliedType: null }], ['sabrositos', { id: 'sabrositos', impliedType: null }],
  ['sieger', { id: 'sieger', impliedType: null }],
  // Perfumería / Higiene / Barbería
  ['sedal', { id: 'sedal', impliedType: null }], ['pantene', { id: 'pantene', impliedType: null }],
  ['dove', { id: 'dove', impliedType: null }], ['elvive', { id: 'elvive', impliedType: null }],
  ['tresemme', { id: 'tresemme', impliedType: null }], ['rexona', { id: 'rexona', impliedType: null }],
  ['axe', { id: 'axe', impliedType: null }], ['nivea', { id: 'nivea', impliedType: null }],
  ['gillette', { id: 'gillette', impliedType: null }], ['suavecito', { id: 'suavecito', impliedType: null }],
  ['biferdil', { id: 'biferdil', impliedType: null }], ['wahl', { id: 'wahl', impliedType: null }],
  ['colgate', { id: 'colgate', impliedType: null }], ['higienol', { id: 'higienol', impliedType: 'papel_higienico' }],
  ['elite', { id: 'elite', impliedType: null }],
  // Papelería
  ['rivadavia', { id: 'rivadavia', impliedType: null }], ['exito', { id: 'exito', impliedType: null }],
  ['gloria', { id: 'gloria', impliedType: null }], ['avon', { id: 'avon', impliedType: null }],
  ['autor', { id: 'autor', impliedType: null }], ['boreal', { id: 'boreal', impliedType: null }],
  ['bic', { id: 'bic', impliedType: null }], ['maped', { id: 'maped', impliedType: null }],
  ['pelikan', { id: 'pelikan', impliedType: null }], ['pizzini', { id: 'pizzini', impliedType: null }]
]);

// Precompilación de expresiones regulares (una sola vez al cargar el módulo)
function compilePhraseGroups(groups) {
  return groups.map((group) =>
    group.map((term) => ({
      term,
      regex: new RegExp(`\\b${term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`, 'i')
    }))
  );
}

const HARD_EXCLUSIVE_GROUPS_COMPILED = compilePhraseGroups([
  ['entera', 'descremada', 'deslactosada', 'semidescremada'],
  ['girasol', 'oliva', 'maiz', 'mezcla', 'soja', 'canola'],
  ['perro', 'gato', 'ave', 'pez', 'roedor'],
  ['real', '1888', 'rama caida', 'saenz briones', 'del valle'],
  ['sin gas', 'con gas'],
  ['rayado', 'cuadriculado', 'liso']
]);

const VARIANT_GROUPS_RAW = [
  ['cola', 'naranja', 'lima limon', 'pomelo', 'manzana', 'guarana', 'tonica'],
  ['zero', 'sin azucar', 'light', 'comun'],
  ['portuguesa', 'fileto', 'bolognesa', 'tuco', 'pizza', 'pomarola', 'champignon', 'cuatro quesos'],
  ['vainilla', 'frutilla', 'dulce de leche', 'menta', 'limon', 'banana', 'coco', 'mani', 'almendra'],
  ['blanco', 'negro', 'con leche', 'semiamargo', 'amargo'],
  ['dulce', 'salado', 'picante', 'ahumado', 'oregano', 'jamon', 'queso', 'cebolla'],
  ['tinto', 'rosado', 'malbec', 'cabernet', 'syrah', 'torrontes', 'chardonnay'],
  ['rubia', 'roja', 'ipa', 'lager', 'stout'],
  ['liso', 'rizado', 'seco', 'graso', 'caspa', 'anticaspa', 'reparacion', 'hidratacion', 'keratina'],
  ['mate', 'brillo', 'fuerte', 'suave', 'extra fuerte']
];
const VARIANT_GROUPS_COMPILED = compilePhraseGroups(VARIANT_GROUPS_RAW);
const ALL_VARIANT_TERMS = new Set(VARIANT_GROUPS_RAW.flat());

// Grupos de presentación física mutuamente excluyentes (envase, material, retornabilidad, encuadernación)
const PRESENTATION_CONFLICT_GROUPS = compilePhraseGroups([
  ['lata', 'botella', 'tetra', 'brik', 'sachet', 'doypack', 'frasco', 'pote', 'aerosol', 'tubo', 'tarro'],
  ['vidrio', 'pet'],
  ['retornable', 'descartable'],
  ['tapa dura', 'tapa blanda']
]);

const PRESENTATION_TOKENS = new Set([
  'lata', 'botella', 'vidrio', 'retornable', 'descartable', 'pet',
  'tetra', 'brik', 'sachet', 'pote', 'frasco', 'doypack', 'barra',
  'tableta', 'blister', 'rollo', 'aerosol', 'spray', 'tubo', 'tarro',
  'suelto', 'granel'
]);

const PACK_PATTERNS = [
  /\b(?:pack|packs|caja|cajas|cajon|cajones|bulto|bultos|display|displays)\s*(?:de|x|por)?\s*(\d{1,3})\s*(?:u\.?|unid(?:ad(?:es)?)?|uds\.?)?\b/g,
  /\bx\s*(\d{1,3})\s*(?:u\.?|unid(?:ad(?:es)?)?|uds\.?)?\b/g,
  /\bpor\s+(\d{1,3})\s*(?:u\.?|unid(?:ad(?:es)?)?|uds\.?)\b/g,
  /\b(\d{1,3})\s*(?:u\.|unid(?:ad(?:es)?)?|uds\.?)\b/g,
  /\b(\d{1,2})\s+packs?\b/g
];

const RE_PACK_DECLARED = /\b(?:pack|packs|caja|cajas|cajon|cajones|bulto|display|displays|mayorista)\b/;
const RE_BULK = /\b(?:suelto|suelta|a\s+granel|granel|fraccionado|fraccionada)\b/;
const RE_PAPER_FORMAT = /\b(a3|a4|a5|oficio|carta)\b/g;
const RE_SHEET_COUNT = /\b(\d{1,4})\s*(?:hojas|hjs|hs)\b/g;
const RE_WEIGHT = /\b(\d+(?:\.\d+)?)\s*(kg|kgs|kilo|kilos|kilogramo|kilogramos|g|gr|grs|gramo|gramos|mg)\b/g;
const RE_VOLUME = /\b(\d+(?:\.\d+)?)\s*(l|lt|lts|litro|litros|ml|cc|cm3)\b/g;
const RE_PERCENT = /\b\d+(?:\.\d+)?\s*%\b/g;
const RE_EXPLICIT_EAN = /\b(?:ean|gtin|upc|cod(?:igo)?\s*de\s*barras?)\s*[:#-]?\s*(\d{8,14})\b/gi;
const RE_B2B_META = /<!--B2B_META:([\s\S]*?)-->/;
const RE_B2B_META_STRIP = /\n?<!--B2B_META:[\s\S]*?-->/g;

// Cláusulas de descripción que mencionan productos NO incluidos en la oferta
const DESCRIPTION_EXCLUSION_PATTERNS = [
  /\b(?:no\s+incluye|excluye|sin\s+incluir|excepto|salvo|no\s+contiene|no\s+trae)\b[^.!;\n]*/gi,
  /\b(?:ideal\s+para\s+(?:combinar|acompanar|tomar|servir|mezclar)|para\s+(?:combinar|acompanar|mezclar)|combinalo\s+con|acompanalo\s+con)\b[^.!;\n]*/gi,
  /\b(?:de\s+regalo|regalo\s+de|con\s+tu\s+compra\s+llevas|llevando\s+[^.!;\n]*\s+(?:gratis|de\s+regalo))\b[^.!;\n]*/gi
];

// Conectores que sugieren posible combo multi-producto (requiere además >=2 marcas o >=2 tipos)
const RE_MULTI_ITEM_SIGNAL = /(?:\+|\bcombo\b|\bsurtido\b|\bmix\b|\by\b|\bcon\b)/i;
// Promociones homogéneas tipo "6 + 2 gratis" o "+ 15% off" que NO son combos heterogéneos
const RE_HOMOGENEOUS_BONUS_PLUS = /\+\s*\d+\s*(?:%|off|gratis|u\.?|unid|extra|regalo)\b/gi;

const SINGULAR_KEEP_AS_IS = new Set([
  'pais', 'gris', 'tres', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes',
  'virus', 'crisis', 'analisis', 'compas', 'chasis', 'paraguas', 'abrelatas',
  'lays', 'doritos', 'whiskas', 'hellmanns', 'bonus', 'plus', 'brus', 'arroz',
  'maiz', 'nuez', 'luz', 'cruz', 'pez', 'res', 'gas', 'dos', 'mes'
]);

// ==============================================================================
// CACHÉS WEAKMAP (AUTO-GC, SIN FUGAS DE MEMORIA, INVALIDACIÓN EXHAUSTIVA)
// ==============================================================================
const productDescCache = new WeakMap();
const campaignDescCache = new WeakMap();
const campaignIndexCache = new WeakMap();

function serializeNested(val) {
  if (val === null || val === undefined) return '';
  if (typeof val !== 'object') return String(val);
  try {
    return JSON.stringify(val);
  } catch (_) {
    return String(val);
  }
}

function computeProductIdentitySignature(p) {
  return [
    p.name ?? '',
    p.code ?? '',
    p.sku ?? '',
    p.barcode ?? '',
    p.ean ?? '',
    p.gtin ?? '',
    p.brand ?? '',
    p.productType ?? '',
    p.variant ?? '',
    p.presentation ?? '',
    p.packUnits ?? '',
    p.category ?? '',
    p.subcategory ?? '',
    p.unitType ?? '',
    serializeNested(p.unitMeasure)
  ].join('\x1f');
}

function computeCampaignIdentitySignature(c) {
  return [
    c.id ?? '',
    c.title ?? '',
    c.description ?? '',
    c.rawDescription ?? '',
    c.category ?? '',
    c.brand ?? '',
    c.productType ?? '',
    c.variant ?? '',
    c.presentation ?? '',
    c.packUnits ?? '',
    c.barcode ?? '',
    serializeNested(c.barcodes),
    c.ean ?? '',
    serializeNested(c.unitMeasure),
    serializeNested(c.productMatch)
  ].join('\x1f');
}

// ==============================================================================
// UTILIDADES DE NORMALIZACIÓN, CÓDIGOS DE BARRAS Y VIGENCIA TEMPORAL
// ==============================================================================

function stripEmojisAndNormalize(text) {
  if (!text || typeof text !== 'string') return '';
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/[^\w\s.%/-]/g, ' ')
    .replace(/[/_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCategory(cat) {
  if (!cat || typeof cat !== 'string') return '';
  const cleaned = stripEmojisAndNormalize(cat).replace(/[^a-z\s]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!cleaned || GENERIC_CATEGORIES.has(cleaned)) return '';
  return cleaned;
}

/**
 * Validación estricta GS1 (EAN-8, UPC-A 12, EAN-13, GTIN-14) con dígito verificador.
 */
export function isValidBarcode(raw) {
  if (raw === null || raw === undefined) return false;
  const digits = String(raw).replace(/[\s-]/g, '').trim();
  if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(digits)) return false;
  if (/^(\d)\1+$/.test(digits)) return false;

  const len = digits.length;
  const checkDigit = Number(digits[len - 1]);
  let sum = 0;
  for (let i = 0; i < len - 1; i++) {
    const n = Number(digits[i]);
    const posFromRight = (len - 1) - i;
    sum += n * (posFromRight % 2 === 1 ? 3 : 1);
  }
  const expected = (10 - (sum % 10)) % 10;
  return checkDigit === expected;
}

/**
 * Normalización canónica GS1:
 *   - UPC-A (12 dígitos) -> EAN-13 equivalente ('0' + 12 dígitos)
 *   - GTIN-14 con indicador '0' (unidad base) -> EAN-13 equivalente (últimos 13 dígitos)
 *   - GTIN-14 con indicador '1'..'8' (empaque logístico) -> se conserva en 14 dígitos
 *   - EAN-8 -> se conserva en 8 dígitos
 */
export function normalizeBarcode(raw) {
  if (!isValidBarcode(raw)) return null;
  const digits = String(raw).replace(/[\s-]/g, '').trim();
  if (digits.length === 12) return '0' + digits;
  if (digits.length === 14 && digits.startsWith('0')) return digits.slice(1);
  return digits;
}

function extractB2BMetadataSafe(rawDescription) {
  if (!rawDescription || typeof rawDescription !== 'string') {
    return { cleanDescription: '', meta: {} };
  }
  const match = rawDescription.match(RE_B2B_META);
  if (match && match[1]) {
    try {
      const meta = JSON.parse(match[1]);
      const cleanDescription = rawDescription.replace(RE_B2B_META_STRIP, '').trim();
      return { cleanDescription, meta: meta || {} };
    } catch (_) {}
  }
  return { cleanDescription: rawDescription.trim(), meta: {} };
}

function sanitizeCampaignDescription(rawCleanDesc) {
  if (!rawCleanDesc) return '';
  let text = stripEmojisAndNormalize(rawCleanDesc);
  for (const re of DESCRIPTION_EXCLUSION_PATTERNS) {
    re.lastIndex = 0;
    text = text.replace(re, ' ');
  }
  return text.replace(/\s+/g, ' ').trim();
}

function parseBoundaryDateMs(rawVal, isEndOfDay) {
  if (!rawVal) return null;
  if (rawVal instanceof Date) {
    const t = rawVal.getTime();
    return Number.isNaN(t) ? null : t;
  }
  const s = String(rawVal).trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    // Día calendario Argentina (UTC-3)
    const iso = isEndOfDay ? `${s}T23:59:59.999-03:00` : `${s}T00:00:00.000-03:00`;
    const t = Date.parse(iso);
    return Number.isNaN(t) ? null : t;
  }
  const t = Date.parse(s);
  return Number.isNaN(t) ? null : t;
}

/**
 * Evaluación DINÁMICA de elegibilidad de campaña (NUNCA cacheada en el tiempo):
 * Verifica estado, eliminación, cupos agotados, flags de elegibilidad y vigencia temporal.
 */
export function isCampaignCurrentlyEligible(campaign, nowMs = Date.now(), metaOverride = null) {
  if (!campaign || typeof campaign !== 'object') return false;
  if (campaign.deleted === true) return false;
  if (campaign.isEligible === false || campaign.isGeoEligible === false) return false;
  if (
    campaign.isQuotaExhausted === true ||
    campaign.is_quota_exhausted === true ||
    campaign.isDailyQuotaExhausted === true ||
    campaign.is_daily_quota_exhausted === true ||
    campaign.isTotalQuotaExhausted === true ||
    campaign.is_total_quota_exhausted === true
  ) {
    return false;
  }

  const st = String(campaign.status || 'active').toLowerCase().trim();
  if (INELIGIBLE_CAMPAIGN_STATUSES.has(st)) return false;

  const meta = metaOverride || extractB2BMetadataSafe(campaign.rawDescription || campaign.description || '').meta;
  const startRaw = campaign.startDate ?? campaign.start_date ?? meta?.startDate ?? null;
  const endRaw = campaign.expiresAt ?? campaign.endDate ?? campaign.end_date ?? meta?.endDate ?? null;

  const startMs = parseBoundaryDateMs(startRaw, false);
  if (startMs !== null && nowMs < startMs) return false;

  const endMs = parseBoundaryDateMs(endRaw, true);
  if (endMs !== null && nowMs > endMs) return false;

  return true;
}

function toSingular(word) {
  if (!word || typeof word !== 'string' || word.length < 4) return word;
  if (SINGULAR_KEEP_AS_IS.has(word)) return word;
  if (word.endsWith('ces') && word.length >= 5) return word.slice(0, -3) + 'z';
  if (word.endsWith('es') && word.length >= 5) {
    if (
      word.endsWith('res') || word.endsWith('nes') || word.endsWith('les') ||
      word.endsWith('des') || word.endsWith('ses') || word.endsWith('jes')
    ) {
      return word.slice(0, -2);
    }
    return word.slice(0, -1);
  }
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function isEditDistanceAtMostOne(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;

  if (la === lb) {
    const diffs = [];
    for (let i = 0; i < la; i++) {
      if (a[i] !== b[i]) {
        diffs.push(i);
        if (diffs.length > 2) return false;
      }
    }
    if (diffs.length === 1) return true;
    return diffs.length === 2 && diffs[1] === diffs[0] + 1 && a[diffs[0]] === b[diffs[1]] && a[diffs[1]] === b[diffs[0]];
  }

  const shorter = la < lb ? a : b;
  const longer = la < lb ? b : a;
  let i = 0;
  let j = 0;
  let skipped = false;
  while (i < shorter.length && j < longer.length) {
    if (shorter[i] === longer[j]) {
      i++;
      j++;
    } else {
      if (skipped) return false;
      skipped = true;
      j++;
    }
  }
  return true;
}

// ==============================================================================
// EXTRACCIÓN ESTRUCTURADA DE SEÑALES
// ==============================================================================

function extractPackAndMeasures(normalizedText, structured = {}) {
  let working = ` ${normalizedText} `;
  let packCount = null;
  let isPackDeclared = false;
  let measure = null;
  let paperFormat = null;
  let sheetCount = null;
  let isBulk = false;

  if (structured.packUnits && Number(structured.packUnits) > 1) {
    packCount = Number(structured.packUnits);
    isPackDeclared = true;
  }
  if (structured.unitMeasure && structured.unitMeasure.value && structured.unitMeasure.unit) {
    const u = String(structured.unitMeasure.unit).toLowerCase();
    const val = Number(structured.unitMeasure.value);
    if (val > 0) {
      if (u === 'kg' || u === 'kilo' || u === 'kilos') measure = { kind: 'weight', value: val * 1000, unit: 'g' };
      else if (u === 'g' || u === 'gr' || u === 'grs' || u === 'gramos') measure = { kind: 'weight', value: val, unit: 'g' };
      else if (u === 'l' || u === 'lt' || u === 'lts' || u === 'litro' || u === 'litros') measure = { kind: 'volume', value: val * 1000, unit: 'ml' };
      else if (u === 'ml' || u === 'cc' || u === 'cm3') measure = { kind: 'volume', value: val, unit: 'ml' };
    }
  }

  if (RE_BULK.test(working)) isBulk = true;

  for (const re of PACK_PATTERNS) {
    re.lastIndex = 0;
    working = working.replace(re, (full, numStr) => {
      const n = Number(numStr);
      if (n >= 2 && n <= 500) {
        if (packCount === null) packCount = n;
        isPackDeclared = true;
        return ' ';
      }
      return full;
    });
  }

  if (RE_PACK_DECLARED.test(working)) isPackDeclared = true;

  RE_PAPER_FORMAT.lastIndex = 0;
  working = working.replace(RE_PAPER_FORMAT, (full, fmt) => {
    if (!paperFormat) paperFormat = fmt;
    return ' ';
  });

  RE_SHEET_COUNT.lastIndex = 0;
  working = working.replace(RE_SHEET_COUNT, (full, numStr) => {
    if (!sheetCount) sheetCount = Number(numStr);
    return ' ';
  });

  RE_WEIGHT.lastIndex = 0;
  working = working.replace(RE_WEIGHT, (full, numStr, unit) => {
    const num = Number(numStr);
    if (!isNaN(num) && num > 0) {
      let grams = num;
      if (unit.startsWith('k')) grams = num * 1000;
      else if (unit === 'mg') grams = num / 1000;
      if (!measure) measure = { kind: 'weight', value: Math.round(grams * 100) / 100, unit: 'g' };
      return ' ';
    }
    return full;
  });

  RE_VOLUME.lastIndex = 0;
  working = working.replace(RE_VOLUME, (full, numStr, unit) => {
    const num = Number(numStr);
    if (!isNaN(num) && num > 0) {
      let ml = num;
      if (unit === 'l' || unit.startsWith('lt') || unit.startsWith('litro')) ml = num * 1000;
      if (!measure) measure = { kind: 'volume', value: Math.round(ml * 100) / 100, unit: 'ml' };
      return ' ';
    }
    return full;
  });

  RE_PERCENT.lastIndex = 0;
  working = working.replace(RE_PERCENT, ' ');

  return {
    cleanedText: working.replace(/\s+/g, ' ').trim(),
    packCount,
    isPackDeclared,
    measure,
    paperFormat,
    sheetCount,
    isBulk
  };
}

function extractBarcodesFromItem(item, isCampaign, meta, sanitizedDesc) {
  const found = new Set();
  const tryAdd = (val) => {
    if (Array.isArray(val)) {
      for (const v of val) tryAdd(v);
      return;
    }
    const norm = normalizeBarcode(val);
    if (norm) found.add(norm);
  };

  if (!isCampaign) {
    tryAdd(item.barcode);
    tryAdd(item.ean);
    tryAdd(item.gtin);
    tryAdd(item.code);
    tryAdd(item.sku);
  } else {
    tryAdd(item.barcode);
    tryAdd(item.barcodes);
    tryAdd(item.ean);
    tryAdd(item.productMatch?.barcodes);
    tryAdd(item.productMatch?.barcode);
    tryAdd(meta?.barcodes);
    tryAdd(meta?.barcode);
    tryAdd(meta?.productMatch?.barcodes);
    tryAdd(meta?.productMatch?.barcode);
    const textForEan = `${item.title || ''} ${sanitizedDesc || ''}`;
    RE_EXPLICIT_EAN.lastIndex = 0;
    for (const m of textForEan.matchAll(RE_EXPLICIT_EAN)) {
      tryAdd(m[1]);
    }
  }
  return Array.from(found);
}

function detectHeterogeneousCombo(rawTitle, titleTypes, titleBrands) {
  if (!rawTitle || typeof rawTitle !== 'string') return false;
  // Quitar bonificaciones homogéneas como "6 + 2 gratis" o "+ 15% off" antes de evaluar '+'
  const cleanedRaw = rawTitle.replace(RE_HOMOGENEOUS_BONUS_PLUS, ' ');
  const hasPlus = cleanedRaw.includes('+');
  const hasMultiSignal = hasPlus || RE_MULTI_ITEM_SIGNAL.test(cleanedRaw);

  if (!hasMultiSignal) return false;

  // >= 2 tipos de producto distintos en el título con señal multi-item (ej. "Shampoo y Acondicionador", "Combo Fernet + Coca-Cola")
  if (titleTypes.size >= 2) return true;

  // >= 2 marcas distintas separadas por '+' o dentro de un 'combo'/'mix'/'surtido' (ej. "COMBO SNACKS LAY'S + DORITOS")
  if (titleBrands.size >= 2 && (hasPlus || /\b(?:combo|mix|surtido)\b/i.test(cleanedRaw))) {
    return true;
  }

  return false;
}

export function parseItemDescriptorUncached(item, isCampaign = false) {
  const { cleanDescription, meta } = isCampaign
    ? extractB2BMetadataSafe(item.rawDescription || item.description || '')
    : { cleanDescription: '', meta: {} };

  const structured = isCampaign
    ? {
        canonicalName: item.productMatch?.canonicalName ?? meta.productMatch?.canonicalName,
        brand: item.brand ?? item.productMatch?.brand ?? meta.productMatch?.brand,
        productType: item.productType ?? item.productMatch?.productType ?? meta.productMatch?.productType,
        variant: item.variant ?? item.productMatch?.variant ?? meta.productMatch?.variant,
        presentation: item.presentation ?? item.productMatch?.presentation ?? meta.productMatch?.presentation,
        packUnits: item.packUnits ?? item.productMatch?.packUnits ?? meta.productMatch?.packUnits,
        unitMeasure: item.unitMeasure ?? item.productMatch?.unitMeasure ?? meta.productMatch?.unitMeasure
      }
    : {
        canonicalName: item.name,
        brand: item.brand,
        productType: item.productType,
        variant: item.variant,
        presentation: item.presentation,
        packUnits: item.packUnits,
        unitMeasure: item.unitMeasure
      };

  const primaryRawText = isCampaign
    ? (structured.canonicalName || item.title || '')
    : (item.name || '');

  const sanitizedDesc = isCampaign ? sanitizeCampaignDescription(cleanDescription) : '';
  const normSecondary = isCampaign ? sanitizedDesc : stripEmojisAndNormalize(item.subcategory || '');
  const normPrimary = stripEmojisAndNormalize(primaryRawText);

  const {
    cleanedText,
    packCount,
    isPackDeclared,
    measure,
    paperFormat,
    sheetCount,
    isBulk
  } = extractPackAndMeasures(normPrimary, structured);

  let effectiveMeasure = measure;
  let effectivePackCount = packCount;
  let effectivePackDeclared = isPackDeclared;
  let effectivePaperFormat = paperFormat;
  let effectiveSheetCount = sheetCount;
  const normalizedUnitType = String(item.unitType || '').trim().toLowerCase();
  let effectiveBulk = isBulk || (!isCampaign && [
    'kg', 'g', 'l', 'lt', 'weight', 'peso', 'granel',
    'peso (kg)', 'gramos (g)', 'litro (l)'
  ].includes(normalizedUnitType));

  // Descripción sanitizada solo completa medidas/packs ausentes (nunca sobreescribe el título)
  if (isCampaign && normSecondary) {
    const secParsed = extractPackAndMeasures(normSecondary, {});
    if (!effectiveMeasure && secParsed.measure) effectiveMeasure = secParsed.measure;
    if (!effectivePackCount && secParsed.packCount) effectivePackCount = secParsed.packCount;
    if (secParsed.isPackDeclared) effectivePackDeclared = true;
    if (!effectivePaperFormat && secParsed.paperFormat) effectivePaperFormat = secParsed.paperFormat;
    if (!effectiveSheetCount && secParsed.sheetCount) effectiveSheetCount = secParsed.sheetCount;
    if (secParsed.isBulk) effectiveBulk = true;
  }

  const rawTokens = cleanedText
    .replace(/\./g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => ABBREVIATION_MAP.get(tok) || tok);

  const expandedPrimary = rawTokens.join(' ');

  // 1. Tipos de producto explícitos en texto principal
  const detectedTypes = new Set();
  if (structured.productType) {
    detectedTypes.add(stripEmojisAndNormalize(structured.productType).replace(/\s+/g, '_'));
  }

  for (const rule of COMPOUND_PRODUCT_TYPES) {
    if (rule.pattern.test(expandedPrimary)) {
      detectedTypes.add(rule.type);
    }
  }
  if (detectedTypes.size === 0 && !isCampaign && normSecondary) {
    for (const rule of COMPOUND_PRODUCT_TYPES) {
      if (rule.pattern.test(normSecondary)) detectedTypes.add(rule.type);
    }
  }

  // 2. Marcas en texto principal (y secundariamente en descripción sanitizada SOLO si coherente)
  const brands = new Set();
  const titleBrands = new Set();
  const brandCoveredWords = new Set();
  const impliedTypesFromBrands = new Set();
  const impliedVariantsFromBrands = new Set();

  const hasAuthoritativeBrand = Boolean(structured.brand);
  if (hasAuthoritativeBrand) {
    const bNorm = stripEmojisAndNormalize(structured.brand).replace(/\s+/g, '_');
    if (bNorm) {
      brands.add(bNorm);
      titleBrands.add(bNorm);
    }
  }

  for (const bp of KNOWN_BRAND_PHRASES) {
    if (bp.pattern.test(expandedPrimary)) {
      if (!hasAuthoritativeBrand) brands.add(bp.id);
      titleBrands.add(bp.id);
      if (bp.impliedType) impliedTypesFromBrands.add(bp.impliedType);
      if (bp.impliedVariant) impliedVariantsFromBrands.add(bp.impliedVariant);
      const m = expandedPrimary.match(bp.pattern);
      if (m && m[0]) {
        m[0].split(/\s+/).forEach((w) => brandCoveredWords.add(toSingular(w)));
      }
    }
  }

  const coreTokens = [];
  const presentations = new Set();
  const variants = new Set(impliedVariantsFromBrands);

  if (structured.presentation) {
    presentations.add(stripEmojisAndNormalize(structured.presentation));
  }
  if (structured.variant) {
    variants.add(stripEmojisAndNormalize(structured.variant));
  }

  for (const rawTok of rawTokens) {
    if (/^\d+(?:\.\d+)?$/.test(rawTok)) continue;
    const sing = toSingular(rawTok);
    if (STOP_WORDS.has(rawTok) || STOP_WORDS.has(sing)) continue;
    if (PROMO_AND_GENERIC_NOISE.has(rawTok) || PROMO_AND_GENERIC_NOISE.has(sing)) continue;

    if (PRESENTATION_TOKENS.has(rawTok) || PRESENTATION_TOKENS.has(sing)) {
      presentations.add(sing);
      continue;
    }

    const brandInfo = KNOWN_BRAND_TOKENS.get(rawTok) || KNOWN_BRAND_TOKENS.get(sing);
    if (brandInfo) {
      if (!hasAuthoritativeBrand) brands.add(brandInfo.id);
      titleBrands.add(brandInfo.id);
      brandCoveredWords.add(sing);
      if (brandInfo.impliedType) impliedTypesFromBrands.add(brandInfo.impliedType);
      if (brandInfo.impliedVariant) variants.add(brandInfo.impliedVariant);
      continue;
    }

    if (brandCoveredWords.has(sing)) continue;

    const singleType = SINGLE_PRODUCT_TYPES.get(rawTok) || SINGLE_PRODUCT_TYPES.get(sing);
    if (singleType) {
      const isSecondaryModifierWord =
        (sing === 'leche' && (detectedTypes.has('dulce_leche') || detectedTypes.has('chocolate'))) ||
        (sing === 'tomate' && detectedTypes.has('salsa_tomate')) ||
        (sing === 'papel' && (detectedTypes.has('resma') || detectedTypes.has('papel_higienico'))) ||
        (sing === 'crema' && detectedTypes.has('acondicionador')) ||
        (sing === 'chocolate' && detectedTypes.has('leche_chocolatada'));
      if (!isSecondaryModifierWord) {
        detectedTypes.add(singleType);
      }
    }

    if (sing.length >= 2) {
      coreTokens.push(sing);
    }
  }

  // En campañas, la descripción sanitizada solo aporta marca cuando el título NO especificó marca
  // y la marca de la descripción es compatible con el tipo del título (ej. "Pack Fernet x20" + desc "Fernet Branca")
  if (isCampaign && normSecondary && titleBrands.size === 0 && detectedTypes.size > 0) {
    for (const bp of KNOWN_BRAND_PHRASES) {
      if (bp.pattern.test(normSecondary) && (!bp.impliedType || detectedTypes.has(bp.impliedType))) {
        brands.add(bp.id);
        if (bp.impliedVariant) variants.add(bp.impliedVariant);
      }
    }
    for (const rawTok of normSecondary.split(/\s+/)) {
      const sing = toSingular(rawTok);
      const brandInfo = KNOWN_BRAND_TOKENS.get(rawTok) || KNOWN_BRAND_TOKENS.get(sing);
      if (brandInfo && (!brandInfo.impliedType || detectedTypes.has(brandInfo.impliedType))) {
        brands.add(brandInfo.id);
        if (brandInfo.impliedVariant) variants.add(brandInfo.impliedVariant);
      }
    }
  }

  if (detectedTypes.size === 0) {
    for (const imp of impliedTypesFromBrands) detectedTypes.add(imp);
  }
  if (detectedTypes.size === 0 && !isCampaign && normSecondary) {
    for (const w of normSecondary.split(/\s+/)) {
      const t = SINGLE_PRODUCT_TYPES.get(w) || SINGLE_PRODUCT_TYPES.get(toSingular(w));
      if (t) detectedTypes.add(t);
    }
  }

  const phraseText = ` ${expandedPrimary} `;

  // Exclusiones duras (RegExp precompilados)
  const exclusiveMarkers = new Map();
  for (let gIdx = 0; gIdx < HARD_EXCLUSIVE_GROUPS_COMPILED.length; gIdx++) {
    for (const entry of HARD_EXCLUSIVE_GROUPS_COMPILED[gIdx]) {
      if (entry.regex.test(phraseText)) {
        exclusiveMarkers.set(gIdx, entry.term);
        break;
      }
    }
  }

  // Variantes / sabores (RegExp precompilados)
  const variantMarkers = new Map();
  for (let gIdx = 0; gIdx < VARIANT_GROUPS_COMPILED.length; gIdx++) {
    for (const entry of VARIANT_GROUPS_COMPILED[gIdx]) {
      if (entry.regex.test(phraseText)) {
        variantMarkers.set(gIdx, entry.term);
        variants.add(entry.term);
        break;
      }
    }
  }
  if (!variantMarkers.has(0) && variants.has('cola')) {
    variantMarkers.set(0, 'cola');
  }

  // Presentación física por grupos mutuamente excluyentes (para contradicciones de envase)
  const presentationMarkers = new Map();
  const presText = ` ${expandedPrimary} ${structured.presentation ? stripEmojisAndNormalize(structured.presentation) : ''} `;
  for (let gIdx = 0; gIdx < PRESENTATION_CONFLICT_GROUPS.length; gIdx++) {
    for (const entry of PRESENTATION_CONFLICT_GROUPS[gIdx]) {
      if (entry.regex.test(presText)) {
        presentationMarkers.set(gIdx, entry.term);
        presentations.add(entry.term);
        break;
      }
    }
  }

  const isHeterogeneousCombo = isCampaign
    ? detectHeterogeneousCombo(primaryRawText, detectedTypes, titleBrands)
    : false;

  const uniqueCore = Array.from(new Set(coreTokens));
  const nonVariantCoreTokens = uniqueCore.filter((tok) => !ALL_VARIANT_TERMS.has(tok));
  const headNoun = nonVariantCoreTokens[0] || uniqueCore[0] || null;
  const barcodes = extractBarcodesFromItem(item, isCampaign, meta, sanitizedDesc);

  return {
    raw: item,
    isCampaign,
    meta,
    primaryText: normPrimary,
    expandedPrimary,
    category: normalizeCategory(item.category),
    subcategory: !isCampaign ? normalizeCategory(item.subcategory) : '',
    barcodes,
    productTypes: detectedTypes,
    brands,
    coreTokens: uniqueCore,
    nonVariantCoreTokens,
    headNoun,
    variants,
    variantMarkers,
    exclusiveMarkers,
    presentations,
    presentationMarkers,
    isHeterogeneousCombo,
    measure: effectiveMeasure,
    packCount: effectivePackCount,
    isPackDeclared: effectivePackDeclared,
    paperFormat: effectivePaperFormat,
    sheetCount: effectiveSheetCount,
    isBulk: effectiveBulk
  };
}

/**
 * Parsea (con caché WeakMap invalidado por firma completa de identidad) un producto o campaña.
 */
export function parseItemDescriptor(item, isCampaign = false) {
  if (!item || typeof item !== 'object') {
    return parseItemDescriptorUncached(item || {}, isCampaign);
  }
  const cache = isCampaign ? campaignDescCache : productDescCache;
  const sig = isCampaign ? computeCampaignIdentitySignature(item) : computeProductIdentitySignature(item);
  const cached = cache.get(item);
  if (cached && cached.sig === sig) {
    return cached.desc;
  }
  const desc = parseItemDescriptorUncached(item, isCampaign);
  cache.set(item, { sig, desc });
  return desc;
}

// ==============================================================================
// EVALUACIÓN SEMÁNTICA Y REGLAS CONSERVADORAS
// ==============================================================================

function evaluateProductTypes(pDesc, cDesc) {
  const pTypes = pDesc.productTypes;
  const cTypes = cDesc.productTypes;

  if (pTypes.size === 0 || cTypes.size === 0) {
    return { status: 'unknown', sharedTypes: [] };
  }

  if (
    (pTypes.has('alimento_perro') && cTypes.has('alimento_gato')) ||
    (pTypes.has('alimento_gato') && cTypes.has('alimento_perro')) ||
    (pTypes.has('shampoo') && cTypes.has('acondicionador')) ||
    (pTypes.has('acondicionador') && cTypes.has('shampoo'))
  ) {
    return { status: 'incompatible', sharedTypes: [] };
  }

  const shared = [];
  for (const pt of pTypes) {
    if (cTypes.has(pt)) shared.push(pt);
  }
  if (shared.length > 0) {
    return { status: 'compatible', sharedTypes: shared };
  }
  return { status: 'incompatible', sharedTypes: [] };
}

function hasMapConflict(pMap, cMap) {
  for (const [gIdx, pVal] of pMap.entries()) {
    if (cMap.has(gIdx)) {
      const cVal = cMap.get(gIdx);
      if (pVal !== cVal) return { conflict: true, pair: [pVal, cVal] };
    }
  }
  return { conflict: false, pair: null };
}

function evaluateMeasures(pDesc, cDesc) {
  if (pDesc.paperFormat && cDesc.paperFormat && pDesc.paperFormat !== cDesc.paperFormat) {
    return { status: 'different', reason: 'DIFFERENT_PAPER_FORMAT' };
  }
  if (pDesc.sheetCount && cDesc.sheetCount && pDesc.sheetCount !== cDesc.sheetCount) {
    return { status: 'different', reason: 'DIFFERENT_SHEET_COUNT' };
  }

  const pm = pDesc.measure;
  const cm = cDesc.measure;

  if (pm && cm) {
    if (pm.kind !== cm.kind) return { status: 'different', reason: 'DIFFERENT_MEASURE_KIND' };
    const maxV = Math.max(pm.value, cm.value);
    const minV = Math.min(pm.value, cm.value);
    return (maxV > 0 && minV / maxV >= 0.95)
      ? { status: 'equivalent', reason: 'EQUIVALENT_MEASURE' }
      : { status: 'different', reason: 'DIFFERENT_MEASURE_SIZE' };
  }

  if (pm && !cm && cDesc.isPackDeclared && cDesc.packCount && cDesc.packCount >= 2) {
    return { status: 'unverified_pack', reason: 'UNVERIFIED_PACK_INDIVIDUAL_SIZE' };
  }
  return { status: 'unspecified', reason: null };
}

// Adjetivos y descriptores genéricos del rubro que NO identifican una marca por sí solos.
// Se utilizan exclusivamente en la guardia conservadora de marcas no listadas (Fase 2B)
// para evitar falsos negativos en campañas con descriptores legítimos (ej. "natural", "mineral", "exprimido").
const NON_BRAND_DESCRIPTIVE_MODIFIERS = new Set([
  'natural', 'fresco', 'fresca', 'puro', 'pura', 'exprimido', 'exprimida',
  'concentrado', 'concentrada', 'seleccion', 'seleccionado', 'seleccionada',
  'artesanal', 'casero', 'casera', 'integral', 'organico', 'organica',
  'mineral', 'gasificado', 'gasificada', 'saborizado', 'saborizada',
  'instantaneo', 'instantanea', 'soluble', 'tostado', 'tostada', 'molido', 'molida',
  'grano', 'cremoso', 'cremosa', 'untable', 'rallado', 'rallada',
  'palo', 'despalado', 'despalada', 'doble', 'triple', 'mini', 'maxi',
  'estandar', 'basico', 'basica', 'reforzado', 'reforzada', 'profesional',
  'envasado', 'envasada', 'fino', 'fina', 'grueso', 'gruesa', 'largo', 'larga',
  'corto', 'corta', 'liquido', 'liquida', 'polvo', 'disponible', 'vigente',
  'ideal', 'venta', 'precio', 'stock', 'reposicion', 'tomate'
]);

function brandAppearsInDescriptor(brandId, otherDesc) {
  if (!brandId || !otherDesc) return false;
  const tokens = String(brandId)
    .split('_')
    .map((t) => toSingular(t))
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  if (tokens.length === 0) return false;

  const coreSet = new Set(otherDesc.coreTokens || []);
  const expanded = ` ${otherDesc.expandedPrimary || ''} `;
  return tokens.every((tok) =>
    coreSet.has(tok) ||
    new RegExp(`\\b${tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}s?\\b`).test(expanded)
  );
}

function evaluateBrandRelationship(pDesc, cDesc) {
  const pb = pDesc.brands;
  const cb = cDesc.brands;
  if (pb.size === 0 && cb.size === 0) return { status: 'none', shared: [] };
  if (pb.size === 0 || cb.size === 0) {
    // Reconocimiento conservador de marca estructurada no listada cuando todos sus tokens
    // significativos aparecen explícitamente en el texto principal de la contraparte.
    if (pb.size > 0 && cb.size === 0) {
      const matched = [];
      for (const b of pb) {
        if (brandAppearsInDescriptor(b, cDesc)) matched.push(b);
      }
      if (matched.length > 0) return { status: 'same', shared: matched };
    } else if (cb.size > 0 && pb.size === 0) {
      const matched = [];
      for (const b of cb) {
        if (brandAppearsInDescriptor(b, pDesc)) matched.push(b);
      }
      if (matched.length > 0) return { status: 'same', shared: matched };
    }
    return { status: 'one_sided', shared: [] };
  }
  const shared = [];
  for (const b of pb) {
    if (cb.has(b)) shared.push(b);
  }
  return shared.length > 0 ? { status: 'same', shared } : { status: 'different', shared: [] };
}

function matchCoreTokens(pDesc, cDesc, allowControlledTypo) {
  const pTokens = pDesc.nonVariantCoreTokens.length > 0 ? pDesc.nonVariantCoreTokens : pDesc.coreTokens;
  const cTokens = cDesc.nonVariantCoreTokens.length > 0 ? cDesc.nonVariantCoreTokens : cDesc.coreTokens;
  const exactMatches = [];
  const typoMatches = [];
  const cSet = new Set(cTokens);

  for (const pt of pTokens) {
    if (cSet.has(pt)) {
      exactMatches.push(pt);
    } else if (allowControlledTypo && pt.length >= 5) {
      for (const ct of cTokens) {
        if (ct.length >= 5 && isEditDistanceAtMostOne(pt, ct)) {
          typoMatches.push([pt, ct]);
          break;
        }
      }
    }
  }

  return { exactMatches, typoMatches, pCount: pTokens.length, cCount: cTokens.length };
}

function evaluateParsedPair(pDesc, cDesc, nowMs = Date.now()) {
  // 0. Elegibilidad dinámica (estado, cupos, vigencia temporal en vivo)
  if (!isCampaignCurrentlyEligible(cDesc.raw, nowMs, cDesc.meta)) {
    return { classification: MATCH_CLASS.NONE, score: 0, reason: 'CAMPAIGN_INELIGIBLE' };
  }

  // 0b. Rechazo conservador de combos heterogéneos como reposición de SKU individual
  if (cDesc.isHeterogeneousCombo) {
    return { classification: MATCH_CLASS.NONE, score: 0, reason: 'HETEROGENEOUS_COMBO_CAMPAIGN' };
  }

  const typeEval = evaluateProductTypes(pDesc, cDesc);
  const excl = hasMapConflict(pDesc.exclusiveMarkers, cDesc.exclusiveMarkers);
  const brandEval = evaluateBrandRelationship(pDesc, cDesc);
  const measureEval = evaluateMeasures(pDesc, cDesc);
  const variantEval = hasMapConflict(pDesc.variantMarkers, cDesc.variantMarkers);
  const presEval = hasMapConflict(pDesc.presentationMarkers, cDesc.presentationMarkers);

  // 1. PRIORIDAD MÁXIMA: Código de barras GS1 válido e idéntico (con bloqueo total ante contradicciones explícitas)
  if (pDesc.barcodes.length > 0 && cDesc.barcodes.length > 0) {
    const cBarcodeSet = new Set(cDesc.barcodes);
    const sharedBarcode = pDesc.barcodes.find((b) => cBarcodeSet.has(b));

    if (sharedBarcode) {
      const contradictions = [];
      if (typeEval.status === 'incompatible') contradictions.push('product_type');
      if (excl.conflict) contradictions.push('subtype');
      if (brandEval.status === 'different') contradictions.push('brand');
      if (variantEval.conflict) contradictions.push('variant');
      if (measureEval.status === 'different') contradictions.push('measure');
      if (presEval.conflict) contradictions.push('presentation');

      if (contradictions.length > 0) {
        return {
          classification: MATCH_CLASS.NONE,
          score: 0,
          reason: 'BARCODE_CONTRADICTION',
          signals: { barcode: sharedBarcode, contradictions }
        };
      }

      return {
        classification: MATCH_CLASS.EXACT,
        score: 100,
        reason: 'EXACT_VALID_BARCODE',
        signals: { barcode: sharedBarcode }
      };
    }
  }

  // 2. Descartar nombres sin identidad sustantiva
  const pHasIdentity = pDesc.productTypes.size > 0 || pDesc.coreTokens.length > 0;
  const cHasIdentity = cDesc.productTypes.size > 0 || cDesc.coreTokens.length > 0;
  if (!pHasIdentity || !cHasIdentity) {
    return { classification: MATCH_CLASS.NONE, score: 0, reason: 'INSUFFICIENT_PRODUCT_IDENTITY' };
  }

  // 3. Reglas duras de rechazo semántico
  if (typeEval.status === 'incompatible') {
    return { classification: MATCH_CLASS.NONE, score: 0, reason: 'INCOMPATIBLE_PRODUCT_TYPE' };
  }
  if (excl.conflict) {
    return { classification: MATCH_CLASS.NONE, score: 0, reason: 'EXCLUSIVE_SUBTYPE_CONFLICT' };
  }

  const hasDistinctValidBarcodes =
    pDesc.barcodes.length > 0 &&
    cDesc.barcodes.length > 0 &&
    !pDesc.barcodes.some((b) => cDesc.barcodes.includes(b));

  const sameCategory = Boolean(pDesc.category && cDesc.category && pDesc.category === cDesc.category);

  const hasCorroboratingEvidence =
    typeEval.status === 'compatible' ||
    brandEval.status === 'same' ||
    (sameCategory && pDesc.coreTokens.length >= 2 && cDesc.coreTokens.length >= 2);

  const coreEval = matchCoreTokens(pDesc, cDesc, hasCorroboratingEvidence);

  // 4. Coincidencia exclusiva de marca, medida, presentación, precio o categoría -> RECHAZAR
  if (typeEval.status !== 'compatible' && coreEval.exactMatches.length === 0 && coreEval.typoMatches.length === 0) {
    return {
      classification: MATCH_CLASS.NONE,
      score: 0,
      reason: brandEval.status === 'same' ? 'BRAND_ONLY_MATCH_REJECTED' : 'NO_PRODUCT_IDENTITY_MATCH'
    };
  }

  // 5. Guardia de vocabulario abierto
  if (typeEval.status === 'unknown') {
    const hasTypoCorroborated = hasCorroboratingEvidence && coreEval.typoMatches.length > 0;
    if ((pDesc.productTypes.size > 0 || cDesc.productTypes.size > 0) && coreEval.exactMatches.length === 0 && !hasTypoCorroborated) {
      return { classification: MATCH_CLASS.NONE, score: 0, reason: 'UNMATCHED_KNOWN_PRODUCT_TYPE' };
    }

    const pHead = pDesc.headNoun;
    const cHead = cDesc.headNoun;
    const headsExact = Boolean(pHead && cHead && pHead === cHead);
    const headsTypo = Boolean(
      !headsExact && hasCorroboratingEvidence && pHead && cHead && pHead.length >= 5 && cHead.length >= 5 && isEditDistanceAtMostOne(pHead, cHead)
    );
    const headsMatch = headsExact || headsTypo;

    const totalMatchedCore = coreEval.exactMatches.length + coreEval.typoMatches.length;
    const maxCore = Math.max(coreEval.pCount, coreEval.cCount, 1);
    const minCore = Math.min(coreEval.pCount, coreEval.cCount, 1);
    const coverage = totalMatchedCore / Math.max(1, Math.min(coreEval.pCount, coreEval.cCount));

    if (!headsMatch) {
      const strongReorderedMatch = coreEval.exactMatches.length >= 2 && coverage >= 0.66;
      if (!strongReorderedMatch) {
        return { classification: MATCH_CLASS.NONE, score: 0, reason: 'OPEN_VOCAB_HEAD_NOUN_MISMATCH' };
      }
    }
    if (totalMatchedCore === 1 && maxCore >= 2 && minCore >= 1 && !headsMatch) {
      return { classification: MATCH_CLASS.NONE, score: 0, reason: 'AMBIGUOUS_SINGLE_TOKEN_OVERLAP' };
    }
    if (totalMatchedCore === 1 && pDesc.coreTokens.length >= 2 && cDesc.coreTokens.length >= 2 && !sameCategory && brandEval.status !== 'same') {
      return { classification: MATCH_CLASS.NONE, score: 0, reason: 'WEAK_OPEN_VOCAB_MATCH' };
    }
  }

  // 6. Puntuación ponderada
  let score = 0;
  if (typeEval.status === 'compatible') score += 40;
  score += coreEval.exactMatches.length * 14;
  score += coreEval.typoMatches.length * 8;
  if (brandEval.status === 'same') score += 22;
  if (measureEval.status === 'equivalent') score += 16;
  if (sameCategory) score += 6;
  if (pDesc.paperFormat && cDesc.paperFormat && pDesc.paperFormat === cDesc.paperFormat) score += 8;
  if (pDesc.sheetCount && cDesc.sheetCount && pDesc.sheetCount === cDesc.sheetCount) score += 6;

  if (score < 32) {
    return { classification: MATCH_CLASS.NONE, score, reason: 'BELOW_CONFIDENCE_THRESHOLD' };
  }

  // 7. Clasificación estricta: EXACT vs ALTERNATIVE
  if (brandEval.status === 'different') {
    if (typeEval.status === 'compatible') {
      return {
        classification: MATCH_CLASS.ALTERNATIVE,
        score: Math.max(25, score - 12),
        reason: 'COMPATIBLE_DIFFERENT_BRAND',
        signals: {
          sharedTypes: typeEval.sharedTypes,
          productBrands: Array.from(pDesc.brands),
          campaignBrands: Array.from(cDesc.brands)
        }
      };
    }
    return { classification: MATCH_CLASS.NONE, score: 0, reason: 'DIFFERENT_BRAND_UNVERIFIED_TYPE' };
  }

  if (measureEval.status === 'different') {
    return {
      classification: MATCH_CLASS.ALTERNATIVE,
      score: Math.max(28, score - 10),
      reason: measureEval.reason || 'DIFFERENT_PRESENTATION_SIZE',
      signals: { productMeasure: pDesc.measure, campaignMeasure: cDesc.measure }
    };
  }

  if (presEval.conflict) {
    return {
      classification: MATCH_CLASS.ALTERNATIVE,
      score: Math.max(28, score - 10),
      reason: 'DIFFERENT_PHYSICAL_PRESENTATION',
      signals: { presentationDiff: presEval.pair }
    };
  }

  if (variantEval.conflict) {
    return {
      classification: MATCH_CLASS.ALTERNATIVE,
      score: Math.max(26, score - 10),
      reason: 'COMPATIBLE_DIFFERENT_VARIANT',
      signals: { variantDiff: variantEval.pair }
    };
  }

  if (hasDistinctValidBarcodes) {
    return { classification: MATCH_CLASS.ALTERNATIVE, score: Math.max(25, score - 12), reason: 'DISTINCT_VALID_BARCODES' };
  }

  if (measureEval.status === 'unverified_pack') {
    return { classification: MATCH_CLASS.ALTERNATIVE, score: Math.max(28, score - 8), reason: 'UNVERIFIED_PACK_INDIVIDUAL_SIZE' };
  }

  if (
    typeEval.status === 'compatible' &&
    brandEval.status === 'none' &&
    pDesc.nonVariantCoreTokens.length >= 2 &&
    cDesc.nonVariantCoreTokens.length >= 2 &&
    coreEval.exactMatches.length <= 1 &&
    coreEval.typoMatches.length === 0
  ) {
    return { classification: MATCH_CLASS.ALTERNATIVE, score: Math.max(26, score - 10), reason: 'SAME_TYPE_DIFFERENT_UNLISTED_QUALIFIER' };
  }

  // Guardia localizada (Fase 2B): evita falsos positivos EXACT cuando un lado declara una marca
  // estructurada no hallada en el otro lado y la contraparte incluye calificadores identificadores
  // propios (ej. otra marca no listada en KNOWN_BRAND_TOKENS presente solo en el título).
  // Preserva campañas genéricas (sin calificadores extra) y descriptores legítimos del rubro.
  if (typeEval.status === 'compatible' && brandEval.status === 'one_sided') {
    if (pDesc.brands.size > 0 && cDesc.brands.size === 0) {
      const pTokenSet = new Set(pDesc.nonVariantCoreTokens);
      const unmatchedCampaignQualifiers = cDesc.nonVariantCoreTokens.filter((tok) =>
        tok.length >= 3 &&
        !pTokenSet.has(tok) &&
        !SINGLE_PRODUCT_TYPES.has(tok) &&
        !NON_BRAND_DESCRIPTIVE_MODIFIERS.has(tok)
      );
      if (unmatchedCampaignQualifiers.length > 0) {
        return {
          classification: MATCH_CLASS.ALTERNATIVE,
          score: Math.max(26, score - 12),
          reason: 'COMPATIBLE_DIFFERENT_UNLISTED_BRAND',
          signals: {
            sharedTypes: typeEval.sharedTypes,
            productBrands: Array.from(pDesc.brands),
            unmatchedCampaignQualifiers
          }
        };
      }
    } else if (cDesc.brands.size > 0 && pDesc.brands.size === 0) {
      const cTokenSet = new Set(cDesc.nonVariantCoreTokens);
      const unmatchedProductQualifiers = pDesc.nonVariantCoreTokens.filter((tok) =>
        tok.length >= 3 &&
        !cTokenSet.has(tok) &&
        !SINGLE_PRODUCT_TYPES.has(tok) &&
        !NON_BRAND_DESCRIPTIVE_MODIFIERS.has(tok)
      );
      if (unmatchedProductQualifiers.length > 0) {
        return {
          classification: MATCH_CLASS.ALTERNATIVE,
          score: Math.max(26, score - 12),
          reason: 'COMPATIBLE_DIFFERENT_UNLISTED_BRAND',
          signals: {
            sharedTypes: typeEval.sharedTypes,
            campaignBrands: Array.from(cDesc.brands),
            unmatchedProductQualifiers
          }
        };
      }
    }
  }

  return {
    classification: MATCH_CLASS.EXACT,
    score,
    reason: measureEval.status === 'equivalent'
      ? 'VERIFIED_IDENTITY_AND_MEASURE'
      : 'VERIFIED_PRODUCT_IDENTITY',
    signals: {
      sharedTypes: typeEval.sharedTypes,
      sharedBrands: brandEval.shared,
      exactCoreMatches: coreEval.exactMatches,
      typoCoreMatches: coreEval.typoMatches
    }
  };
}

export function evaluateOfferMatch(product, campaign, options = {}) {
  if (!product || !campaign) {
    return { classification: MATCH_CLASS.NONE, score: 0, reason: 'INVALID_INPUT', campaign, product };
  }
  const nowMs = options.now !== undefined ? Number(options.now) : Date.now();
  const pDesc = parseItemDescriptor(product, false);
  const cDesc = parseItemDescriptor(campaign, true);
  return { ...evaluateParsedPair(pDesc, cDesc, nowMs), campaign, product };
}

// ==============================================================================
// INDEXACIÓN CON CACHÉ WEAKMAP E INVALIDACIÓN EXHAUSTIVA
// ==============================================================================

function getOrBuildCampaignIndex(campaigns) {
  const len = campaigns.length;
  const cached = campaignIndexCache.get(campaigns);

  // Comprobar validez exacta de cada referencia y su firma de identidad completa
  if (cached && cached.entries.length === len) {
    let valid = true;
    for (let i = 0; i < len; i++) {
      const c = campaigns[i];
      const entry = cached.entries[i];
      if (!c || entry.ref !== c || entry.sig !== computeCampaignIdentitySignature(c)) {
        valid = false;
        break;
      }
    }
    if (valid) {
      return cached.index;
    }
  }

  const parsedCampaigns = [];
  const entries = new Array(len);
  const byBarcode = new Map();
  const byType = new Map();
  const byBrand = new Map();
  const byToken = new Map();
  const openVocabList = [];

  for (let i = 0; i < len; i++) {
    const camp = campaigns[i];
    if (!camp || typeof camp !== 'object') {
      entries[i] = { ref: camp, sig: '' };
      continue;
    }
    const sig = computeCampaignIdentitySignature(camp);
    entries[i] = { ref: camp, sig };

    // Indexar todas las campañas independientemente de su estado/vigencia temporal;
    // la elegibilidad (status, fechas, cupos) se verifica DINÁMICAMENTE en cada evaluación.
    const desc = parseItemDescriptor(camp, true);
    parsedCampaigns.push(desc);

    for (const bc of desc.barcodes) {
      if (!byBarcode.has(bc)) byBarcode.set(bc, []);
      byBarcode.get(bc).push(desc);
    }
    for (const t of desc.productTypes) {
      if (!byType.has(t)) byType.set(t, []);
      byType.get(t).push(desc);
    }
    for (const b of desc.brands) {
      if (!byBrand.has(b)) byBrand.set(b, []);
      byBrand.get(b).push(desc);
    }
    for (const tok of desc.coreTokens) {
      if (!byToken.has(tok)) byToken.set(tok, []);
      byToken.get(tok).push(desc);
    }
    if (desc.productTypes.size === 0) {
      openVocabList.push(desc);
    }
  }

  const index = { parsedCampaigns, byBarcode, byType, byBrand, byToken, openVocabList };
  campaignIndexCache.set(campaigns, { entries, index });
  return index;
}

function getCandidateCampaignsForProduct(pDesc, index) {
  if (index.parsedCampaigns.length <= 20) {
    return index.parsedCampaigns;
  }

  const candidates = new Set();
  for (const bc of pDesc.barcodes) {
    const list = index.byBarcode.get(bc);
    if (list) for (const c of list) candidates.add(c);
  }
  for (const t of pDesc.productTypes) {
    const list = index.byType.get(t);
    if (list) for (const c of list) candidates.add(c);
  }
  for (const b of pDesc.brands) {
    const list = index.byBrand.get(b);
    if (list) for (const c of list) candidates.add(c);
  }
  for (const tok of pDesc.coreTokens) {
    const list = index.byToken.get(tok);
    if (list) for (const c of list) candidates.add(c);
  }
  if (pDesc.productTypes.size === 0) {
    for (const c of index.openVocabList) candidates.add(c);
  }
  return Array.from(candidates);
}

export function findOfferCandidatesForProduct(product, campaigns, options = {}) {
  if (!product || !Array.isArray(campaigns) || campaigns.length === 0) {
    return { exactMatch: null, alternatives: [] };
  }

  const nowMs = options.now !== undefined ? Number(options.now) : Date.now();
  const index = options._prebuiltIndex || getOrBuildCampaignIndex(campaigns);
  const pDesc = parseItemDescriptor(product, false);
  const candidateDescs = getCandidateCampaignsForProduct(pDesc, index);

  let bestExact = null;
  const alternatives = [];

  for (const cDesc of candidateDescs) {
    const res = evaluateParsedPair(pDesc, cDesc, nowMs);
    if (res.classification === MATCH_CLASS.EXACT) {
      if (!bestExact || res.score > bestExact.score) {
        bestExact = {
          campaign: cDesc.raw,
          score: res.score,
          product,
          classification: MATCH_CLASS.EXACT,
          reason: res.reason,
          signals: res.signals || null
        };
      }
    } else if (res.classification === MATCH_CLASS.ALTERNATIVE) {
      alternatives.push({
        campaign: cDesc.raw,
        score: res.score,
        product,
        classification: MATCH_CLASS.ALTERNATIVE,
        reason: res.reason,
        signals: res.signals || null
      });
    }
  }

  alternatives.sort((a, b) => b.score - a.score);
  return { exactMatch: bestExact, alternatives };
}

/**
 * Encuentra la mejor oferta mayorista de ALTA CONFIANZA para un producto determinado.
 * Reutiliza el índice WeakMap de campañas (acelerando bucles como el de Inventario.jsx)
 * y valida dinámicamente estado, vigencia temporal y cupos.
 */
export function findMatchingOfferForProduct(product, campaigns, options = {}) {
  if (!product || !Array.isArray(campaigns) || campaigns.length === 0) {
    return null;
  }
  const { exactMatch, alternatives } = findOfferCandidatesForProduct(product, campaigns, options);
  if (!exactMatch) return null;
  return { ...exactMatch, alternatives };
}

/**
 * Obtiene oportunidades de reposición cruzando productos con bajo stock y ofertas activas.
 * Separa identidad (cacheada en WeakMap) de stock y elegibilidad (evaluados en vivo).
 */
export function getLowStockReplenishmentOpportunities(products, campaigns, options = {}) {
  if (!Array.isArray(products) || !Array.isArray(campaigns) || campaigns.length === 0) {
    return [];
  }

  const lowStockProducts = products.filter((p) => {
    if (!p || !p.isActive || p.isCombo || p.isService) return false;
    const currentStock = Number(p.stock) || 0;
    const alertStock = p.stockAlert !== undefined && p.stockAlert !== '' ? Number(p.stockAlert) : 5;
    return currentStock <= alertStock;
  });

  if (lowStockProducts.length === 0) return [];

  const nowMs = options.now !== undefined ? Number(options.now) : Date.now();
  const index = getOrBuildCampaignIndex(campaigns);
  if (index.parsedCampaigns.length === 0) return [];

  const opportunities = [];
  const evalOpts = { _prebuiltIndex: index, now: nowMs };

  for (const prod of lowStockProducts) {
    const match = findMatchingOfferForProduct(prod, campaigns, evalOpts);
    if (match) {
      opportunities.push({
        product: prod,
        campaign: match.campaign,
        score: match.score,
        classification: match.classification,
        reason: match.reason,
        alternatives: match.alternatives,
        currentStock: Number(prod.stock) || 0,
        alertStock: prod.stockAlert !== undefined && prod.stockAlert !== '' ? Number(prod.stockAlert) : 5
      });
    }
  }

  return opportunities.sort((a, b) => {
    if (a.currentStock === 0 && b.currentStock > 0) return -1;
    if (b.currentStock === 0 && a.currentStock > 0) return 1;
    return b.score - a.score;
  });
}
