/**
 * Sprint 245b (ADR 0047) — specs equivalent-types REFINED.
 *
 * Cobre os 7 erros concretos do dry-run S245 (Boss 2026-11-28):
 *   1. Atum/sardinhas "EN aceite de oliva" NÃO deve ser aceite-oliva.
 *   2. Nivea gel / cosméticos NÃO deve virar aceite.
 *   3. Perrier / Vichy / "con gas" / "vitaminada" NÃO deve virar agua-mineral-plana.
 *   4. Leche de cabra / oveja / soja / vegetais NÃO deve virar leche-*.
 *   5. Ovos XL vs M vs camperos vs suelo → variantKey DISTINTO.
 *   6. Aceite trufa / ajo / limón / aromatizado NÃO deve virar aceite-*.
 *   7. Pan tostadas / rallado / sem variante OBRIGATÓRIA NÃO deve virar pan-molde.
 *
 * Plus: enriquecidos (calcio/omega-3/fibra) variantKey distinto do regular.
 * Plus: Aceite suave vs intenso = variant key distinto dentro de aceite-oliva-refinado.
 */
import assert from 'node:assert/strict';
import {
  classifyTypeKey,
  sizeCanon,
  variantCanon,
  equivalentGroupKey,
  canonicalSize,
  huevoQty,
} from './equivalent-types.mjs';
import { parseSize } from './brand-normalize.mjs';

let pass = 0;
let fail = 0;
function test(name, fn) {
  try {
    fn();
    pass += 1;
    console.log(`  ✓ ${name}`);
  } catch (e) {
    fail += 1;
    console.log(`  ✗ ${name}`);
    console.log(`    ${e.message}`);
  }
}

// ────────────────────────────────────────────────────────────
// classifyTypeKey — happy paths (manter funcionalidade S245)
// ────────────────────────────────────────────────────────────

console.log('classifyTypeKey — leche (head-noun check)');
test('leche entera cross-brand', () => {
  assert.equal(classifyTypeKey('Leche entera Hacendado brik 1L', 'Hacendado'), 'leche-entera');
  assert.equal(classifyTypeKey('Leche entera Dia Láctea pack 6', 'Dia Láctea'), 'leche-entera');
  assert.equal(classifyTypeKey('Leche entera Pascual botella 1L', 'Pascual'), 'leche-entera');
});
test('leche semi/desnatada separadas', () => {
  assert.equal(classifyTypeKey('Leche semidesnatada Hacendado 1L', 'Hacendado'), 'leche-semi');
  assert.equal(classifyTypeKey('Leche semi 1L'), 'leche-semi');
  assert.equal(classifyTypeKey('Leche desnatada 1L'), 'leche-desnatada');
  assert.equal(classifyTypeKey('Leche sin lactosa 1L'), 'leche-desnatada');
});

console.log('\nclassifyTypeKey — leche EXCLUSIONS Boss rule 3');
test('leche cabra/oveja FORA', () => {
  assert.equal(classifyTypeKey('Leche de cabra Covap 1L', 'Covap'), null);
  assert.equal(classifyTypeKey('Leche de oveja Pascual 1L', 'Pascual'), null);
});
test('leche vegetais (soja/arroz/avena/coco/almendra) FORA', () => {
  assert.equal(classifyTypeKey('Leche de soja Hacendado 1L', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Leche de arroz Vivesoy 1L', null), null);
  assert.equal(classifyTypeKey('Leche de avena Oatly 1L', null), null);
  assert.equal(classifyTypeKey('Leche de coco Alpro 1L', null), null);
  assert.equal(classifyTypeKey('Leche de almendra Puleva 1L', 'Puleva'), null);
});
test('bebida-láctea / batido FORA', () => {
  assert.equal(classifyTypeKey('Bebida láctea con chocolate Puleva 1L', 'Puleva'), null);
  assert.equal(classifyTypeKey('Batido de fresa Pascual 1L', 'Pascual'), null);
});
test('leche saborizada (chocolate/vainilla/fresa/cafe) FORA', () => {
  assert.equal(classifyTypeKey('Leche con chocolate Puleva Max 1L', 'Puleva'), null);
  assert.equal(classifyTypeKey('Leche con vainilla Hacendado 1L', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Leche con café Pascual 1L', 'Pascual'), null);
});

console.log('\nclassifyTypeKey — agua (Boss rule 2)');
test('agua mineral plana cross-brand', () => {
  assert.equal(classifyTypeKey('Agua mineral Bezoya 1,5L', 'Bezoya'), 'agua-mineral-plana');
  assert.equal(classifyTypeKey('Agua mineral Font Vella 1,5L'), 'agua-mineral-plana');
  assert.equal(classifyTypeKey('Agua mineral Solán de Cabras 1,5L'), 'agua-mineral-plana');
});
test('agua con gas / gasificada / Perrier / Vichy / San Pellegrino FORA', () => {
  assert.equal(classifyTypeKey('Agua mineral con gas Perrier 500ml', 'Perrier'), null);
  assert.equal(classifyTypeKey('Agua mineral con gas San Pellegrino 1L'), null);
  assert.equal(classifyTypeKey('Agua mineral con gas Vichy Catalán 1L', 'Vichy Catalán'), null);
  assert.equal(classifyTypeKey('Agua gasificada Cabreiroá 1,5L'), null);
});
test('agua vitaminada / sabor / alcalina FORA', () => {
  assert.equal(classifyTypeKey('Agua vitaminada Puro Exorcismo 500ml', null), null);
  assert.equal(classifyTypeKey('Agua con sabor limón Font Vella 50cl', null), null);
  assert.equal(classifyTypeKey('Agua alcalina Ursu9 1,5L', null), null);
});
test('S245c bug 1: colonia/oxigenada/micelar/destilada/fuerte/plancha/coco/tónica/perfumada FORA', () => {
  assert.equal(classifyTypeKey('Agua de colonia Floral Infusion Deliplus', null), null);
  assert.equal(classifyTypeKey('Agua de colonia familiar lavanda Imaqe 750 ml', 'Imaqe'), null);
  assert.equal(classifyTypeKey('Agua oxigenada Deliplus desinfectante antiséptico', null), null);
  assert.equal(classifyTypeKey('Agua oxigenada Dia Botikit 250 ml', 'Dia Botikit'), null);
  assert.equal(classifyTypeKey('Agua micelar con extracto de pétalos de rosa Imaqe 250 ml', 'Imaqe'), null);
  assert.equal(classifyTypeKey('Agua destilada Dia Super Paco 2 L', 'Dia Super Paco'), null);
  assert.equal(classifyTypeKey('Agua fuerte Dia Super Paco 1 L', 'Dia'), null);
  assert.equal(classifyTypeKey('Agua de plancha Dia Super Paco 1 L', 'Dia Super Paco'), null);
  assert.equal(classifyTypeKey('Agua de coco Thai coco 1 L', 'Thai coco'), null);
  assert.equal(classifyTypeKey('Agua tónica Schweppes 1 L', 'Schweppes'), null);
  assert.equal(classifyTypeKey('Agua perfumada Nenuco 500 ml', 'Nenuco'), null);
});
test('S245c bug 1: agua precisa de "mineral" OR "manantial" — sem isso FORA', () => {
  // Sem palavra-chave potável explícita, "agua" genérica sai do piloto.
  assert.equal(classifyTypeKey('Agua grande 5L', null), null);
  // Com "mineral" OR "manantial" passa.
  assert.equal(classifyTypeKey('Agua mineral Bezoya 1,5L', 'Bezoya'), 'agua-mineral-plana');
  assert.equal(classifyTypeKey('Agua de manantial Lanjarón 1,5L', 'Lanjarón'), 'agua-mineral-plana');
});

console.log('\nclassifyTypeKey — huevos (rule 4)');
test('huevos happy path', () => {
  assert.equal(classifyTypeKey('Huevos grandes L docena 12 un'), 'huevos');
  assert.equal(classifyTypeKey('Huevos ecologicos M pack 6', null), 'huevos');
  assert.equal(classifyTypeKey('Huevos super grandes XL', null), 'huevos');
});
test('huevos codorniz/pato/chocolate FORA', () => {
  assert.equal(classifyTypeKey('Huevos de codorniz pack 24'), null);
  assert.equal(classifyTypeKey('Huevos de pato pack 6'), null);
  assert.equal(classifyTypeKey('Huevos de chocolate Hacendado 100g', 'Hacendado'), null);
});
test('S245d RC2: singular "Huevo" (Eroski/Hobea) OK', () => {
  // Eroski + Hobea usam singular no nome; o head-noun aceitava só plural
  // (RC2 do diagnose 2026-11-28). Ambos formam o piloto agora.
  assert.equal(classifyTypeKey('Huevo L suelo HOBEA, cartón 12 uds', 'HOBEA'), 'huevos');
  assert.equal(classifyTypeKey('Huevo campero EROSKI Natur, cartón 6 unid.', 'E. NATUR'), 'huevos');
  assert.equal(classifyTypeKey('Huevo fresco M suelo EROSKI, cartón 1 docena', 'EROSKI'), 'huevos');
});
test('S245d: processados / preparados (cocido / hilado / revuelto / pasteurizado / caserío) FORA', () => {
  assert.equal(classifyTypeKey('Huevos cocidos Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Huevo cocido EROSKI, cartón 6 uds', 'EROSKI'), null);
  assert.equal(classifyTypeKey('Huevo hilado', null), null);
  // Caserío = certificação artesanal basca — queremos deixar fora do piloto
  // (catalogo pequeno + grade ambíguo).
  assert.equal(classifyTypeKey('Huevo de caserío EUSKO LABEL BASERRIKO EUSKABER', 'EUSKABER'), null);
});

console.log('\nclassifyTypeKey — aceite (Boss rule 1 head-noun)');
test('aceite oliva VE / virgen / refinado SEPARADOS', () => {
  assert.equal(classifyTypeKey('Aceite de oliva virgen extra Carbonell 1L', 'Carbonell'), 'aceite-oliva-ve');
  assert.equal(classifyTypeKey('Aceite de oliva virgen Coosur 1L', 'Coosur'), 'aceite-oliva-virgen');
  assert.equal(classifyTypeKey('Aceite de oliva suave Carbonell 1L', 'Carbonell'), 'aceite-oliva-refinado');
  assert.equal(classifyTypeKey('Aceite de oliva intenso La Masía 1L', 'La masía'), 'aceite-oliva-refinado');
  assert.equal(classifyTypeKey('Aceite de oliva refinado Hacendado 1L', 'Hacendado'), 'aceite-oliva-refinado');
});
test('sardinha/melva/caballa "EN aceite de oliva" FORA de aceite-* (não começa com "aceite")', () => {
  assert.equal(classifyTypeKey('Melva en aceite de oliva Dia Mari Marinera 85g', 'Dia Mari Marinera'), null);
  assert.equal(classifyTypeKey('Sardinas en aceite de oliva Albo 85g', 'Albo'), null);
  assert.equal(classifyTypeKey('Filetes de caballa en aceite de oliva Ubago 85g', 'Ubago'), null);
  // Sprint 260 (ADR 0064): atún agora É classificado — vira atun_aceite_oliva.
  assert.equal(
    classifyTypeKey('Atún en aceite de oliva Hacendado 80g', 'Hacendado'),
    'atun_aceite_oliva',
  );
});
test('aceite aromatizado (trufa/ajo/guindilla/limón/romero) FORA', () => {
  assert.equal(classifyTypeKey('Aceite de oliva virgen extra trufa Carbonell 250ml', 'Carbonell'), null);
  assert.equal(classifyTypeKey('Aceite de oliva ajo Hacendado 250ml', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Aceite de oliva guindilla La Masía 250ml'), null);
  assert.equal(classifyTypeKey('Aceite de oliva limón Carbonell 250ml'), null);
  assert.equal(classifyTypeKey('Aceite de oliva romero Dia 250ml', 'Dia'), null);
});
test('aceite sem oliva (girasol/semilla/soja) FORA', () => {
  assert.equal(classifyTypeKey('Aceite de girasol Koipesol 1L'), null);
  assert.equal(classifyTypeKey('Aceite de semillas Hacendado 1L', 'Hacendado'), null);
});
test('Nivea gel / cosméticos NÃO viram aceite', () => {
  assert.equal(classifyTypeKey('Gel de ducha Nivea 500ml', 'Nivea'), null);
  assert.equal(classifyTypeKey('Aceite corporal Nivea 200ml', 'Nivea'), null); // não tem "oliva"
});

console.log('\nclassifyTypeKey — pan molde (Boss rule 5 variante obrigatória)');
test('pan molde blanco/integral/cereales OK', () => {
  assert.equal(classifyTypeKey('Pan de molde blanco Bimbo 460g', 'Bimbo'), 'pan-molde');
  assert.equal(classifyTypeKey('Pan molde integral Hacendado 460g', 'Hacendado'), 'pan-molde');
  assert.equal(classifyTypeKey('Pan molde multicereal Bimbo 500g', 'Bimbo'), 'pan-molde');
});
test('pan molde SEM variante obrigatória FORA', () => {
  assert.equal(classifyTypeKey('Pan de molde Hacendado 460g', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Pan molde Bimbo', 'Bimbo'), null);
});
test('pan tostadas / rallado / hamburguesa / perrito FORA', () => {
  assert.equal(classifyTypeKey('Pan tostadas integral Dia 300g', 'Dia'), null);
  assert.equal(classifyTypeKey('Pan rallado Hacendado 500g', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Pan hamburguesa Bimbo pack 6', 'Bimbo'), null);
  assert.equal(classifyTypeKey('Pan perrito Hacendado pack 6', 'Hacendado'), null);
});

console.log('\nclassifyTypeKey — fora do piloto');
test('produtos outros → null', () => {
  assert.equal(classifyTypeKey('Coca-Cola Zero 2L', 'Coca-Cola'), null);
  // Sprint 249: yogur natural AGORA tem typeKey próprio (yogur_natural).
  // Sprint 264: zumo AGORA tem typeKey próprio (zumo) — movido para spec zumo.
  assert.equal(classifyTypeKey('Chocolate Milka 125g', 'Milka'), null);
});

// ────────────────────────────────────────────────────────────
// variantCanon — enriquecidos / grade / cría / grau aceite
// ────────────────────────────────────────────────────────────

console.log('\nvariantCanon — enriquecidos leite (Boss rule 3 · scoped S245c)');
test('leche regular vs calcio → variants distintos', () => {
  const regular = variantCanon('Leche entera Dia Láctea 1L', 'leche-entera');
  const calcio = variantCanon('Leche entera calcio Dia Láctea 1L', 'leche-entera');
  assert.notEqual(regular, calcio);
  assert.ok(calcio.includes('enriq_calcio'));
});
test('leche regular vs omega-3 → variants distintos', () => {
  const regular = variantCanon('Leche desnatada Puleva 1L', 'leche-desnatada');
  const omega = variantCanon('Leche desnatada omega 3 Puleva 1L', 'leche-desnatada');
  assert.notEqual(regular, omega);
  assert.ok(omega.includes('enriq_omega'));
});
test('leche fibra/proteinas/vitaminas', () => {
  const fibra = variantCanon('Leche semidesnatada fibra Asturiana 1L', 'leche-semi');
  const prot = variantCanon('Leche semidesnatada proteinas Pascual 1L', 'leche-semi');
  const vit = variantCanon('Leche semidesnatada vitaminas Dia 1L', 'leche-semi');
  assert.ok(fibra.includes('enriq_fibra'));
  assert.ok(prot.includes('enriq_proteinas'));
  assert.ok(vit.includes('enriq_vitaminas'));
});
test('S245c bug 5: enriq_proteinas match "proteínas" (acento) E "protein" (English)', () => {
  const comAcento = variantCanon('Leche desnatada sin lactosa alta en proteínas Dia Láctea 1L', 'leche-desnatada');
  const protein = variantCanon('Leche desnatada sin lactosa dinamic protein Pascual 1L', 'leche-desnatada');
  const regular = variantCanon('Leche desnatada sin lactosa Pascual 1L', 'leche-desnatada');
  assert.ok(comAcento.includes('enriq_proteinas'));
  assert.ok(protein.includes('enriq_proteinas'));
  assert.ok(!regular.includes('enriq_proteinas'));
  assert.notEqual(comAcento, regular);
  assert.notEqual(protein, regular);
});

console.log('\nvariantCanon — huevos grade/cría/qtd (Boss rule 4 · scoped S245c)');
test('huevos XL vs M vs L grade DISTINTOS', () => {
  const xl = variantCanon('Huevos super grandes XL Dia 12 unidades', 'huevos');
  const l = variantCanon('Huevos grandes L Dia 12 unidades', 'huevos');
  const m = variantCanon('Huevos medianos M Dia 12 unidades', 'huevos');
  assert.ok(xl.includes('huevo_xl'));
  assert.ok(l.includes('huevo_l'));
  assert.ok(m.includes('huevo_m'));
  assert.notEqual(xl, l);
  assert.notEqual(l, m);
});
test('S245d RC3: "Huevos super grandes XL" → huevo_xl ONLY, não huevo_l+huevo_xl', () => {
  // A regex huevo_l antiga casava `\bgrandes\b` dentro de "super grandes"
  // causando o produto Mercadona cair em bucket distinto do grupo pure-L
  // (diagnose 2026-11-28 reportou "Huevos super grandes XL" com
  // variant=huevo_l,huevo_xl). Priority grade escolhe UM token.
  const v = variantCanon('Huevos super grandes XL', 'huevos');
  assert.ok(v.includes('huevo_xl'), `expected huevo_xl in ${v}`);
  assert.ok(!v.includes('huevo_l'), `expected NO huevo_l in ${v}`);
});
test('S245d RC3: variantKey estável para private-label Mercadona "Huevos grandes L"', () => {
  // Regressão do bug — produto Mercadona sem size/qty no nome, só grade
  // via letra isolada L. Deve cair em huevo_l puro (sem leaks).
  const v = variantCanon('Huevos grandes L', 'huevos');
  assert.ok(v.includes('huevo_l'));
  assert.ok(!v.includes('huevo_xl'));
  assert.ok(!v.includes('huevo_m'));
});
test('S245d: qty aceita "uds" (Eroski/Hobea) além de un/unidades', () => {
  const v12 = variantCanon('Huevo L suelo HOBEA, cartón 12 uds', 'huevos');
  assert.ok(v12.includes('huevo_qty_12'), `expected huevo_qty_12 in ${v12}`);
  const v6 = variantCanon('Huevo campero EROSKI Natur, cartón 6 uds', 'huevos');
  assert.ok(v6.includes('huevo_qty_6'), `expected huevo_qty_6 in ${v6}`);
});

console.log('\nhuevoQty + variantCanon — S245d-b (Boss VETO 2026-11-28)');
test('S245d-b: huevoQty resolve nome primeiro, DB fallback', () => {
  // Nome tem qty → ignora DB
  assert.equal(huevoQty('Huevos grandes L Dia 18 unidades', 1, 'UNIT'), 18);
  assert.equal(huevoQty('Huevo fresco L suelo EROSKI, cartón 1 docena', 1, 'UNIT'), 12);
  // Sem qty no nome → DB fallback
  assert.equal(huevoQty('Huevos grandes L', 12, 'UNIT'), 12);
  assert.equal(huevoQty('Huevos medianos M', 12, 'UNIT'), 12);
  // Nem nome nem DB → null
  assert.equal(huevoQty('Huevos grandes L', null, null), null);
  assert.equal(huevoQty('Huevos grandes L', 1, 'UNIT'), 1); // pkg=1 UNIT = 1 un
  // Wholesale: 10 docenas = 120 (threshold caller aplica)
  assert.equal(huevoQty('Huevo fresco L EUSKALOVO, caja 10 docenas', 1, 'UNIT'), 120);
});
test('S245d-b: variantCanon huevos inclui huevo_qty_${N} do nome OU DB', () => {
  // Hacendado: sem qty no nome, DB pkg=12 UNIT → qty_12
  const hacendado = variantCanon('Huevos grandes L', 'huevos', 12, 'UNIT');
  assert.ok(hacendado.includes('huevo_qty_12'), `expected huevo_qty_12 in ${hacendado}`);
  assert.ok(hacendado.includes('huevo_l'));
  // Dia: qty_18 do nome
  const dia = variantCanon('Huevos grandes L Dia 18 unidades', 'huevos', 1, 'UNIT');
  assert.ok(dia.includes('huevo_qty_18'), `expected huevo_qty_18 in ${dia}`);
  // Mesmo grade, qty diferente → variantKey diferente → groupKey diverge.
  assert.notEqual(hacendado, dia);
});
test('S245d-b: variantCanon huevos SEM qty em nenhuma fonte OMITE huevo_qty_*', () => {
  const v = variantCanon('Huevos', 'huevos', null, null);
  assert.ok(!/huevo_qty_/.test(v), `no huevo_qty_ when qty indefined: ${v}`);
});
test('S245d-b: variantCanon huevos wholesale (>30) OMITE huevo_qty_* (caller descarta)', () => {
  const v = variantCanon('Huevo fresco L EUSKALOVO, caja 10 docenas', 'huevos', 1, 'UNIT');
  // 120 > threshold 30 → huevoQtyRetailOrNull retorna null → sem qty token
  assert.ok(!/huevo_qty_/.test(v), `wholesale omits qty token: ${v}`);
});
test('S245d-b: "M/L" vira huevo_ml, NÃO huevo_m ou huevo_l (nit Reviewer VIRA REGRA)', () => {
  const v = variantCanon('Huevos medianos/grandes M/L Dia 12 unidades', 'huevos');
  assert.ok(v.includes('huevo_ml'), `expected huevo_ml in ${v}`);
  assert.ok(!v.includes('huevo_m,') && !/^huevo_m$|,huevo_m$|,huevo_m,/.test(v), `no bare huevo_m in ${v}`);
  assert.ok(!v.includes('huevo_l,') && !/^huevo_l$|,huevo_l$|,huevo_l,/.test(v), `no bare huevo_l in ${v}`);
});
test('S245d-b: "L/XL" vira huevo_lxl, NÃO huevo_l ou huevo_xl', () => {
  const v = variantCanon('Huevos extragrandes L/XL de gallinas criadas en suelo Dia 6 unidades', 'huevos');
  assert.ok(v.includes('huevo_lxl'), `expected huevo_lxl in ${v}`);
  assert.ok(!/^huevo_xl$|,huevo_xl$|,huevo_xl,/.test(v), `no bare huevo_xl in ${v}`);
  assert.ok(!/^huevo_l$|,huevo_l$|,huevo_l,/.test(v), `no bare huevo_l in ${v}`);
});
test('S245d-b: cross-super [huevo_camperos] 10uds vs 6uds DIVERGE (qty mandatory)', () => {
  // Grupo (c) do Boss VETO: cartón 10 uds (Euskaber) + cartón 6 unid. (E. Natur)
  // Ambos campero sem grade. Antes do fix formavam mesmo bucket; agora divergem via qty.
  const euskaber = variantCanon('Huevo fresco campero EUSKO LABEL EUSKABER, cartón 10 uds', 'huevos', 1, 'UNIT');
  const natur = variantCanon('Huevo campero EROSKI Natur, cartón 6 unid.', 'huevos', 1, 'UNIT');
  assert.ok(euskaber.includes('huevo_qty_10'));
  assert.ok(natur.includes('huevo_qty_6'));
  assert.notEqual(euskaber, natur);
});
test('huevos camperos vs suelo vs ecologicos cría DISTINTA', () => {
  const camperos = variantCanon('Huevos camperos L Pazo de Vilane 12 un', 'huevos');
  const suelo = variantCanon('Huevos grandes L de gallinas criadas en suelo Dia 12 un', 'huevos');
  const eco = variantCanon('Huevos ecologicos M pack 6', 'huevos');
  assert.ok(camperos.includes('huevo_camperos'));
  assert.ok(suelo.includes('huevo_suelo'));
  assert.ok(eco.includes('huevo_ecologicos'));
  assert.notEqual(camperos, suelo);
  assert.notEqual(suelo, eco);
});
test('huevos 6 vs 12 vs 30 unidades qtd DISTINTA (aceita docena/media docena)', () => {
  const q6 = variantCanon('Huevos L Dia 6 unidades', 'huevos');
  const q12 = variantCanon('Huevos L Dia 12 unidades', 'huevos');
  const q30 = variantCanon('Huevos L Dia 30 unidades', 'huevos');
  assert.ok(q6.includes('huevo_qty_6'));
  assert.ok(q12.includes('huevo_qty_12'));
  assert.ok(q30.includes('huevo_qty_30'));
  const docena = variantCanon('Huevos L Dia docena', 'huevos');
  assert.ok(docena.includes('huevo_qty_12'));
  const media = variantCanon('Huevos L Dia media docena', 'huevos');
  assert.ok(media.includes('huevo_qty_6'));
});

console.log('\nvariantCanon — S245c bug 2: huevo_l NÃO LEAK em outros typeKeys');
test('leche 1L não ganha huevo_l', () => {
  const v = variantCanon('Leche entera Dia Láctea 1 L', 'leche-entera');
  assert.ok(!v.includes('huevo_l'));
  assert.ok(v.includes('entera'));
});
test('aceite 1L não ganha huevo_l', () => {
  const v = variantCanon('Aceite de oliva virgen extra Carbonell 1 L', 'aceite-oliva-ve');
  assert.ok(!v.includes('huevo_l'));
});
test('agua 1L não ganha huevo_l', () => {
  const v = variantCanon('Agua mineral Font Vella 1 L', 'agua-mineral-plana');
  assert.ok(!v.includes('huevo_l'));
});
test('pan 820g não ganha huevo_l por "grande" ambíguo (typeKey scope)', () => {
  const v = variantCanon('Pan de molde blanco familiar Hacendado', 'pan-molde');
  assert.ok(!v.includes('huevo_l'));
  // pan_blanco deve estar presente
  assert.ok(v.includes('pan_blanco'));
});

console.log('\nvariantCanon — aceite grau (Boss rule 1 · scoped S245c)');
test('aceite suave vs intenso dentro de refinado → variant DISTINTO', () => {
  const suave = variantCanon('Aceite de oliva suave Carbonell 1L', 'aceite-oliva-refinado');
  const intenso = variantCanon('Aceite de oliva intenso Carbonell 1L', 'aceite-oliva-refinado');
  assert.ok(suave.includes('aceite_suave'));
  assert.ok(intenso.includes('aceite_intenso'));
  assert.notEqual(suave, intenso);
});

console.log('\nvariantCanon — pão molde variantes (scoped S245c)');
test('pan blanco vs integral vs cereales → variantes distintos', () => {
  const blanco = variantCanon('Pan de molde blanco Bimbo 460g', 'pan-molde');
  const integral = variantCanon('Pan de molde integral Bimbo 460g', 'pan-molde');
  const cereales = variantCanon('Pan de molde cereales Bimbo 500g', 'pan-molde');
  assert.ok(blanco.includes('pan_blanco'));
  assert.ok(integral.includes('pan_integral'));
  assert.ok(cereales.includes('pan_cereales'));
  assert.notEqual(blanco, integral);
  assert.notEqual(integral, cereales);
});

// ────────────────────────────────────────────────────────────
// canonicalSize (DB-first) — Boss rule 6
// ────────────────────────────────────────────────────────────

console.log('\ncanonicalSize — DB first (Boss rule 6)');
test('packageSize + packageUnit DB preferido ao nome', () => {
  const s = canonicalSize('Leche entera brik', 1, 'LITER');
  assert.deepEqual(s, { value: 1000, unit: 'ml', pack: 1 });
});
test('sem DB mas size no nome → fallback', () => {
  const s = canonicalSize('Leche entera 1L', null, null);
  assert.deepEqual(s, { value: 1000, unit: 'ml', pack: 1 });
});
test('sem DB nem nome → null (produto SEM size, caller descarta)', () => {
  assert.equal(canonicalSize('Agua mineral grande', null, null), null);
});
test('DB override nome se discordam', () => {
  // DB diz 1,5L; nome diz "1L" — preferir DB.
  const s = canonicalSize('Agua mineral Dia 1L', 1.5, 'LITER');
  assert.deepEqual(s, { value: 1500, unit: 'ml', pack: 1 });
});

// ────────────────────────────────────────────────────────────
// sizeCanon + equivalentGroupKey
// ────────────────────────────────────────────────────────────

console.log('\nsizeCanon');
test('canonical string com pack', () => {
  assert.equal(sizeCanon({ value: 1000, unit: 'ml', pack: 1 }), '1000ml');
  assert.equal(sizeCanon({ value: 1000, unit: 'ml', pack: 6 }), '1000ml×6');
  assert.equal(sizeCanon({ value: 500, unit: 'g', pack: 1 }), '500g');
});
test('null → string vazia', () => {
  assert.equal(sizeCanon(null), '');
});

console.log('\nequivalentGroupKey');
test('mesmo typeKey+size+variant = mesma key independente marca', () => {
  const k1 = equivalentGroupKey('leche-entera', parseSize('1L'), 'Leche entera Hacendado 1L');
  const k2 = equivalentGroupKey('leche-entera', parseSize('1L'), 'Leche entera Dia Láctea 1L');
  const k3 = equivalentGroupKey('leche-entera', parseSize('1L'), 'Leche entera Pascual botella 1L');
  assert.equal(k1, k2);
  assert.equal(k2, k3);
});
test('leche regular vs calcio → keys distintas (via variantKey)', () => {
  const regular = equivalentGroupKey('leche-entera', parseSize('1L'), 'Leche entera Dia Láctea 1L');
  const calcio = equivalentGroupKey('leche-entera', parseSize('1L'), 'Leche entera calcio Dia Láctea 1L');
  assert.notEqual(regular, calcio);
});
test('tipos diferentes → keys distintas', () => {
  const entera = equivalentGroupKey('leche-entera', parseSize('1L'), 'Leche entera 1L');
  const semi = equivalentGroupKey('leche-semi', parseSize('1L'), 'Leche semidesnatada 1L');
  assert.notEqual(entera, semi);
});
test('tamanhos diferentes → keys distintas', () => {
  const l1 = equivalentGroupKey('leche-entera', parseSize('1L'), 'Leche entera 1L');
  const l2 = equivalentGroupKey('leche-entera', parseSize('1,5L'), 'Leche entera 1,5L');
  assert.notEqual(l1, l2);
});

// ────────────────────────────────────────────────────────────
// Sprint 249 (ADR 0052) — expand +5 cats piloto
// (arroz · pasta · azucar · yogur_natural · tomate_frito)
// ────────────────────────────────────────────────────────────

console.log('\nS249 classifyTypeKey — ARROZ');
test('arroz basmati/bomba/integral/largo/redondo/vaporizado/risotto', () => {
  assert.equal(classifyTypeKey('Arroz basmati Tilda 1 Kg', 'Tilda'), 'arroz');
  assert.equal(classifyTypeKey('Arroz bomba La fallera 1 Kg', 'La fallera'), 'arroz');
  assert.equal(classifyTypeKey('Arroz integral SOS 1 Kg', 'SOS'), 'arroz');
  assert.equal(classifyTypeKey('Arroz largo Hacendado', 'Hacendado'), 'arroz');
  assert.equal(classifyTypeKey('Arroz redondo Hacendado', 'Hacendado'), 'arroz');
  assert.equal(classifyTypeKey('Arroz vaporizado Brillante 1 Kg', 'Brillante'), 'arroz');
  assert.equal(classifyTypeKey('Arroz risotto Riso scotti 500 g', 'Riso scotti'), 'arroz');
});
test('arroz sem variante OBRIGATÓRIA → FORA', () => {
  assert.equal(classifyTypeKey('Arroz Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Arroz Sabor', null), null);
});
test('arroz pratos prontos / ultracongelado / con leche FORA', () => {
  assert.equal(classifyTypeKey('Arroz cocido basmati Sabroz', null), null);
  assert.equal(classifyTypeKey('Arroz con leche Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Arroz tres delicias Hacendado ultracongelado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Arroz de marisco Dia Al Punto 330 g', 'Dia Al Punto'), null);
  assert.equal(classifyTypeKey('Arroz para microondas Hacendado ultracongelado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Arroz negro Hacendado ultracongelado', 'Hacendado'), null);
});
test('arroz head-noun check', () => {
  // "Vinagre de arroz" — nome NÃO começa com "arroz" → FORA
  assert.equal(classifyTypeKey('Vinagre de arroz Hacendado', 'Hacendado'), null);
  // "Harina de arroz integral" — pre-S264 FORA (nenhum classifier pegava);
  // pós-S264 classificado como harina (Boss listou harina_arroz variant).
  assert.equal(classifyTypeKey('Harina de arroz integral', null), 'harina');
});

console.log('\nS249 classifyTypeKey — PASTA');
test('pasta formatos aceitos', () => {
  assert.equal(classifyTypeKey('Espagueti Dia Al Diante 1 Kg', 'Dia Al Diante'), 'pasta');
  assert.equal(classifyTypeKey('Espaguetis N.º 5 Barilla 500 g', 'Barilla'), 'pasta');
  assert.equal(classifyTypeKey('Macarrones Dia Al Diante 500 g', 'Dia Al Diante'), 'pasta');
  assert.equal(classifyTypeKey('Fusilli La Molisana 500 g', 'La molisana'), 'pasta');
  assert.equal(classifyTypeKey('Macarrones integrales Dia Al Diante 500 g', 'Dia Al Diante'), 'pasta');
  assert.equal(classifyTypeKey('Espaguetis integrales Gallo 450 g', 'Gallo'), 'pasta');
});
test('pasta dentifrício MASSIVO FORA (bug diagnose S249)', () => {
  assert.equal(classifyTypeKey('Pasta de dientes Colgate 100 ml', 'Colgate'), null);
  assert.equal(classifyTypeKey('Pasta de dientes blanqueadora Imaqe 75 ml', 'Imaqe'), null);
  assert.equal(classifyTypeKey('Pasta de dientes anticaries Sensodyne 75 ml', 'Sensodyne'), null);
  assert.equal(classifyTypeKey('Pasta de dientes Bluey Colgate 50 ml', 'Colgate'), null);
});
test('pasta frutos secos / limpeza FORA', () => {
  assert.equal(classifyTypeKey('Pasta de almendra Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Pasta de sésamo Tahini Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Pasta Piedra blanca multiusos Power Paste Scrub Daddy con estropajo Scrub Mommy', null), null);
});
test('pasta pratos prontos / orientais FORA', () => {
  assert.equal(classifyTypeKey('Espaguetis a la carbonara Selección de Dia 350 g', 'Dia'), null);
  assert.equal(classifyTypeKey('Macarrones a la boloñesa Selección de Dia 350 g', 'Dia'), null);
  assert.equal(classifyTypeKey('Pasta con pollo al pesto Hacendado ultracongelada', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Macarrones al huevo Gallo 450 g', 'Gallo'), null);
  assert.equal(classifyTypeKey('Macarrones Mac & Cheese Bacon Hacendado gratinados', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Fideos orientales Yakisoba sabor soja Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Fideos de arroz vermicelli Tiger Khan 250 g', 'Tiger Khan'), null);
});
test('pasta head-noun check', () => {
  assert.equal(classifyTypeKey('Salsa de pasta Hacendado', 'Hacendado'), null);
});

console.log('\nS249 classifyTypeKey — AZUCAR');
test('azucar blanca/morena/glas aceitos', () => {
  assert.equal(classifyTypeKey('Azúcar blanco Azucarera 1 Kg', 'Azucarera'), 'azucar');
  assert.equal(classifyTypeKey('Azúcar blanco Hacendado', 'Hacendado'), 'azucar');
  assert.equal(classifyTypeKey('Azúcar moreno de caña Hacendado', 'Hacendado'), 'azucar');
  assert.equal(classifyTypeKey('Azúcar glas Hacendado', 'Hacendado'), 'azucar');
  assert.equal(classifyTypeKey('Azúcar glacé Dia 300 g', 'Dia'), 'azucar');
});
test('azucar sobres/terrones/vainillado/amarillo FORA', () => {
  assert.equal(classifyTypeKey('Azúcar blanco en sobres Azucarera 300 g', 'Azucarera'), null);
  assert.equal(classifyTypeKey('Azúcar blanco en terrones Azucarera 500 g', 'Azucarera'), null);
  assert.equal(classifyTypeKey('Azúcar vainillado Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Azúcar amarillo Sidul 500 g', 'Sidul'), null);
});
test('azucar sem variante OBRIGATÓRIA → FORA', () => {
  assert.equal(classifyTypeKey('Azúcar Hacendado', 'Hacendado'), null);
});
test('azucar ASCII vs acento tudo aceito', () => {
  assert.equal(classifyTypeKey('Azucar blanco 1 Kg', null), 'azucar');
  assert.equal(classifyTypeKey('Azúcar moreno 1 Kg', null), 'azucar');
});

console.log('\nS249 classifyTypeKey — YOGUR_NATURAL');
test('yogur natural / griego / desnatado aceitos', () => {
  assert.equal(classifyTypeKey('Yogur natural Hacendado', 'Hacendado'), 'yogur_natural');
  assert.equal(classifyTypeKey('Yogur griego natural Danone 4 x 110 g', 'Danone'), 'yogur_natural');
  assert.equal(classifyTypeKey('Yogur griego Dia Fidias 1 Kg', 'Dia Fidias'), 'yogur_natural');
  assert.equal(classifyTypeKey('Yogur natural Hacendado 0% MG 0% azúcares añadidos', 'Hacendado'), 'yogur_natural');
  assert.equal(classifyTypeKey('Yogur natural al estilo griego', 'MILSANI®'), 'yogur_natural');
});
test('yogur sabores sólido FORA (Boss rule · S264 líquido vira yogur_bebible)', () => {
  // S264: `líquido` agora vira yogur_bebible (classificação NOVA).
  // Sabores SEM "líquido"/"bebible"/"bebida" continuam FORA via YOGUR_OUT.
  assert.equal(classifyTypeKey('Yogur griego con fresa Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Yogur griego con mango Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Yogur con frutas Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Yogur griego stracciatella Danone 4 x 110 g', 'Danone'), null);
  assert.equal(classifyTypeKey('Yogur azucarado YogoMix Bolitas Hacendado con bolitas chocolateadas', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Yogur con Smarties Nestlé 2 x 128 g', 'Nestlé'), null);
});
test('S264 yogur líquido/bebible vira yogur_bebible', () => {
  // Boss S264: yogur líquido/bebible agora é classe separada, sabores aceitos.
  assert.equal(classifyTypeKey('Yogur de fresa líquido Danonino 4 x 70 g', 'Danonino'), 'yogur_bebible');
  assert.equal(classifyTypeKey('Yogur líquido natural Dia Láctea 1 Kg', 'Dia Láctea'), 'yogur_bebible');
  assert.equal(classifyTypeKey('Yogur líquido 00% de fresa', 'MILSANI®'), 'yogur_bebible');
});
test('yogur vegetal FORA (soja/almendra/avena · não vacuno)', () => {
  // Yogur de soja sem líquido → cai no YOGUR_OUT via `soja` em yogur_natural;
  // yogur_bebible só pega quando há liquido/bebible/bebida.
  assert.equal(classifyTypeKey('Yogur de soja lima limón Alpro 400 g', 'Alpro'), null);
});
test('yogur sem variante OBRIGATÓRIA → FORA', () => {
  assert.equal(classifyTypeKey('Yogur Hacendado', 'Hacendado'), null);
});

console.log('\nS249 classifyTypeKey — TOMATE_FRITO');
test('tomate frito clásico / casero / sin-azúcar / con-aceite aceitos', () => {
  assert.equal(classifyTypeKey('Tomate frito Hacendado', 'Hacendado'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito Dia Vegecampo 550 g', 'Dia Vegecampo'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito Solís 350 g', 'Solís'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito Orlando 350 g', 'Orlando'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito 0% azúcares añadidos Hida 350 g', 'Hida'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito estilo casero Solís 350 g', 'Solís'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito receta artesana Hacendado', 'Hacendado'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito con aceite oliva Orlando 350 g', 'Orlando'), 'tomate_frito');
  assert.equal(classifyTypeKey('Tomate frito bio Dia Vegecampo 350 g', 'Dia Vegecampo'), 'tomate_frito');
});
test('tomate SEM "frito" FORA (fruto fresco / outras conservas)', () => {
  assert.equal(classifyTypeKey('Tomate pera', null), null);
  assert.equal(classifyTypeKey('Tomate canario', null), null);
  assert.equal(classifyTypeKey('Tomate cherry EROSKI, bandeja 500 g', 'EROSKI'), null);
  assert.equal(classifyTypeKey('Tomate doble concentrado Hacendado extra', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Tomate entero pelado Hacendado', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Tomate ensalada', null), null);
  assert.equal(classifyTypeKey('Tomate para untar Hacendado con aceite de oliva', 'Hacendado'), null);
  assert.equal(classifyTypeKey('Tomate chocmato bandeja 400 g', null), null);
});

console.log('\nS249 variantCanon — discrimination');
test('arroz basmati ≠ integral ≠ redondo', () => {
  assert.notEqual(
    variantCanon('Arroz basmati Hacendado', 'arroz'),
    variantCanon('Arroz integral largo Hacendado', 'arroz'),
  );
  assert.notEqual(
    variantCanon('Arroz redondo Hacendado', 'arroz'),
    variantCanon('Arroz basmati Hacendado', 'arroz'),
  );
});
test('pasta espaguetis ≠ macarrones ≠ fusilli', () => {
  const espag = variantCanon('Espagueti Dia Al Diante 1 Kg', 'pasta');
  const maca = variantCanon('Macarrones Dia Al Diante 1 Kg', 'pasta');
  const fusi = variantCanon('Fusilli La Molisana 500 g', 'pasta');
  assert.notEqual(espag, maca);
  assert.notEqual(maca, fusi);
  assert.notEqual(espag, fusi);
});
test('S249 Boss follow-up: pasta fideos grossura separa cabello/grueso/mediano', () => {
  const cabello = variantCanon('Fideo cabello de ángel Hacendado', 'pasta');
  const cabellin = variantCanon('Fideo cabellín Dia Al Diante 500 g', 'pasta');
  const grueso = variantCanon('Fideo grueso Hacendado', 'pasta');
  const mediano = variantCanon('Fideo mediano Hacendado', 'pasta');
  const entrefino = variantCanon('Fideo entrefino Dia Al Diante 500 g', 'pasta');
  assert.notEqual(cabello, grueso);
  assert.notEqual(cabello, cabellin);
  assert.notEqual(grueso, mediano);
  assert.notEqual(mediano, entrefino);
  assert.ok(cabello.includes('pasta_grossura_cabello'), `got ${cabello}`);
  assert.ok(grueso.includes('pasta_grossura_grueso'), `got ${grueso}`);
});
test('S249 Boss follow-up: pasta fideo grueso cross-brand mesma key', () => {
  const hac = variantCanon('Fideo grueso Hacendado', 'pasta');
  const dia = variantCanon('Fideo grueso Dia Al Diante 500 g', 'pasta');
  assert.equal(hac, dia);
});
test('pasta integral separa de normal (singular + plural)', () => {
  const regular = variantCanon('Macarrones Dia Al Diante 500 g', 'pasta');
  const integralPl = variantCanon('Macarrones integrales Dia Al Diante 500 g', 'pasta');
  const integralSg = variantCanon('Spaghetti integral Hacendado', 'pasta');
  assert.notEqual(regular, integralPl);
  assert.notEqual(regular, integralSg);
  // Sprint 249 bug regex: /\bintegrales?\b/ nunca casa "integral" (singular)
  // porque `s?` dentro de `\b` quantifies ao char "s". Fix: /\bintegral(es)?\b/.
  assert.ok(integralSg.includes('pasta_integral'), `integralSg deveria conter pasta_integral, got ${integralSg}`);
});
test('azucar blanco ≠ moreno ≠ glas', () => {
  const b = variantCanon('Azúcar blanco Azucarera 1 Kg', 'azucar');
  const m = variantCanon('Azúcar moreno de caña Hacendado', 'azucar');
  const g = variantCanon('Azúcar glas Hacendado', 'azucar');
  assert.notEqual(b, m);
  assert.notEqual(m, g);
  assert.notEqual(b, g);
});
test('yogur griego ≠ natural simples', () => {
  const griego = variantCanon('Yogur griego natural Danone 4 x 110 g', 'yogur_natural');
  const plain = variantCanon('Yogur natural Hacendado', 'yogur_natural');
  assert.notEqual(griego, plain);
});
test('tomate casero ≠ clásico ≠ sin-azúcar', () => {
  const classico = variantCanon('Tomate frito Hacendado', 'tomate_frito');
  const casero = variantCanon('Tomate frito estilo casero Hacendado', 'tomate_frito');
  const sinAz = variantCanon('Tomate frito 0% azúcares añadidos Hacendado', 'tomate_frito');
  assert.notEqual(classico, casero);
  assert.notEqual(casero, sinAz);
  assert.notEqual(classico, sinAz);
});

console.log('\nS249 equivalentGroupKey cross-brand mesma variante');
test('arroz basmati 1kg Hacendado vs Tilda = mesma key', () => {
  const k1 = equivalentGroupKey(
    'arroz',
    canonicalSize('Arroz basmati Hacendado', 1, 'KILOGRAM'),
    'Arroz basmati Hacendado',
    1,
    'KILOGRAM',
  );
  const k2 = equivalentGroupKey(
    'arroz',
    canonicalSize('Arroz basmati Tilda 1 Kg', 1, 'KILOGRAM'),
    'Arroz basmati Tilda 1 Kg',
    1,
    'KILOGRAM',
  );
  assert.equal(k1, k2);
});
test('tomate frito 350g sin-azúcar vs casero → keys distintas', () => {
  const sinAz = equivalentGroupKey(
    'tomate_frito',
    canonicalSize('Tomate frito 0% azúcares añadidos Hida 350 g', 350, 'GRAM'),
    'Tomate frito 0% azúcares añadidos Hida 350 g',
    350,
    'GRAM',
  );
  const casero = equivalentGroupKey(
    'tomate_frito',
    canonicalSize('Tomate frito estilo casero Solís 350 g', 350, 'GRAM'),
    'Tomate frito estilo casero Solís 350 g',
    350,
    'GRAM',
  );
  assert.notEqual(sinAz, casero);
});

// ────────────────────────────────────────────────────────────
// Sprint 251 (ADR 0055) — nits cleanup Reviewer gate 3 S249
// ────────────────────────────────────────────────────────────

console.log('\nS251 nit#1 — YOGUR_OUT regex dedup (coco+smarties)');
test('yogur coco (sabor) ainda dropa pós dedup · S264 líquido vira yogur_bebible', () => {
  // Yogur de coco solid-form ainda FORA (YOGUR_OUT dedup coco).
  assert.equal(classifyTypeKey('Yogur de coco Alpro 400 g', 'Alpro'), null);
  // S264: "Yogur líquido piña y coco" agora vira yogur_bebible (classe nova).
  assert.equal(
    classifyTypeKey('Yogur líquido piña y coco Hacendado 0% MG', 'Hacendado'),
    'yogur_bebible',
  );
});
test('yogur smarties ainda dropa pós dedup', () => {
  assert.equal(classifyTypeKey('Yogur con Smarties Nestlé 2 x 128 g', 'Nestlé'), null);
});

console.log('\nS251 nit#2 — TOMATE_OUT remove tarrina|caja|bandeja');
test('tomate frito Hacendado "bandeja" agora passa (era false negative)', () => {
  // Hipotético prod: "Tomate frito Hacendado bandeja 350 g" devia entrar.
  assert.equal(
    classifyTypeKey('Tomate frito Hacendado bandeja 350 g', 'Hacendado'),
    'tomate_frito',
  );
  assert.equal(
    classifyTypeKey('Tomate frito Dia Vegecampo tarrina 450 g', 'Dia Vegecampo'),
    'tomate_frito',
  );
  assert.equal(
    classifyTypeKey('Tomate frito Solís caja 3 x 350 g', 'Solís'),
    'tomate_frito',
  );
});
test('tomate fruto fresco em bandeja continua FORA (coberto por cherry/astazulo/etc.)', () => {
  // Cobertura via outros tokens OUT (cherry/astazulo/chocmato), não via bandeja.
  assert.equal(classifyTypeKey('Tomate cherry EROSKI, bandeja 500 g', 'EROSKI'), null);
  assert.equal(classifyTypeKey('Tomate ASTAZULO, bandeja 380 g', 'ASTAZULO'), null);
  assert.equal(classifyTypeKey('Tomate chocmato bandeja 400 g', null), null);
});
test('tomate SEM "frito" em bandeja continua FORA (FRITO_REQUIRED guard)', () => {
  assert.equal(classifyTypeKey('Tomate fresco bandeja 500 g', null), null);
  assert.equal(classifyTypeKey('Tomate ensalada bandeja 500 g', null), null);
});

console.log('\nS251 nit#3 — classifyYogurNatural simplificação (remove 2ª validação)');
test('yogur ligero SOZINHO (sem natural/griego/desnatado) → FORA pós S251', () => {
  assert.equal(classifyTypeKey('Yogur ligero Hacendado', 'Hacendado'), null);
});
test('yogur natural + ligero combinado → dentro (natural match)', () => {
  assert.equal(
    classifyTypeKey('Yogur natural ligero Hacendado', 'Hacendado'),
    'yogur_natural',
  );
});
test('yogur griego ligero → dentro (griego match)', () => {
  assert.equal(
    classifyTypeKey('Yogur griego natural ligero Hacendado', 'Hacendado'),
    'yogur_natural',
  );
});
test('yogur 0% MG SOZINHO (sem natural/griego/desnatado/sin azúcar) → FORA', () => {
  // "0% MG" é reduction marker, não qualifica plain natural isoladamente.
  assert.equal(classifyTypeKey('Yogur 0% MG Hacendado', 'Hacendado'), null);
});

console.log('\nS260 (ADR 0064) · classifyAtun piloto novo');
test('atún en aceite de oliva → atun_aceite_oliva', () => {
  assert.equal(
    classifyTypeKey('Atún claro en aceite de oliva Hacendado pack 3 x 52g', 'Hacendado'),
    'atun_aceite_oliva',
  );
});
test('atún en aceite de girasol → atun_aceite_girasol', () => {
  assert.equal(
    classifyTypeKey('Atún claro en aceite de girasol pack 3 x 80g', null),
    'atun_aceite_girasol',
  );
});
test('atún al natural → atun_natural', () => {
  assert.equal(
    classifyTypeKey('Atún claro al natural pack 3 x 52g', null),
    'atun_natural',
  );
});
test('atún en escabeche → atun_escabeche', () => {
  assert.equal(
    classifyTypeKey('Atún en escabeche 150g', null),
    'atun_escabeche',
  );
});
test('ventresca FORA (categoria própria)', () => {
  assert.equal(classifyTypeKey('Ventresca de atún en aceite 110g', null), null);
});
test('paté de atún FORA (format)', () => {
  assert.equal(classifyTypeKey('Paté de atún Hacendado 85g', 'Hacendado'), null);
});
test('bonito del norte FORA (não é atún)', () => {
  assert.equal(
    classifyTypeKey('Bonito del norte en aceite de oliva 85g', null),
    null,
  );
});
test('atún sem descriminante líquido → FORA (ambíguo)', () => {
  assert.equal(classifyTypeKey('Atún 80g', null), null);
});

console.log('\nS260 (ADR 0064) · classifyCafe piloto novo');
test('café molido → cafe_molido', () => {
  assert.equal(
    classifyTypeKey('Café molido natural Marcilla 250g', 'Marcilla'),
    'cafe_molido',
  );
});
test('café en grano → cafe_grano', () => {
  assert.equal(
    classifyTypeKey('Café en grano natural Marcilla 1kg', 'Marcilla'),
    'cafe_grano',
  );
});
test('café cápsulas Nespresso → cafe_capsulas', () => {
  assert.equal(
    classifyTypeKey('Café cápsulas Nespresso compatible intenso', null),
    'cafe_capsulas',
  );
});
test('café soluble → cafe_soluble', () => {
  assert.equal(
    classifyTypeKey('Café soluble descafeinado Nescafé 200g', 'Nescafé'),
    'cafe_soluble',
  );
});
test('café com leche FORA (bebida pronta)', () => {
  assert.equal(
    classifyTypeKey('Café con leche Nescafé 200ml', 'Nescafé'),
    null,
  );
});
test('café aromatizado FORA', () => {
  assert.equal(
    classifyTypeKey('Café aromatizado vainilla Marcilla 250g', 'Marcilla'),
    null,
  );
});
test('café sem formato explícito → FORA (ambíguo)', () => {
  assert.equal(classifyTypeKey('Café Marcilla 250g', 'Marcilla'), null);
});

console.log('\nS260 (ADR 0064) · variantCanon novos');
test('atún claro vs blanco → variants distintos', () => {
  const claro = variantCanon('Atún claro en aceite de oliva', 'atun_aceite_oliva', 52, 'GRAM');
  const blanco = variantCanon('Atún blanco en aceite de oliva', 'atun_aceite_oliva', 52, 'GRAM');
  assert.notEqual(claro, blanco);
});
test('atún baja en sal → axis separado', () => {
  const regular = variantCanon('Atún claro en aceite de oliva', 'atun_aceite_oliva', 52, 'GRAM');
  const bajaSal = variantCanon('Atún claro baja en sal en aceite de oliva', 'atun_aceite_oliva', 52, 'GRAM');
  assert.notEqual(regular, bajaSal);
});
test('café descafeinado vs regular → variants distintos', () => {
  const regular = variantCanon('Café molido natural Marcilla', 'cafe_molido', 250, 'GRAM');
  const descaf = variantCanon('Café molido descafeinado Marcilla', 'cafe_molido', 250, 'GRAM');
  assert.notEqual(regular, descaf);
});

console.log('\nS260b (ADR 0065) · classifyQuesoLonchas piloto novo');
test('queso lonchas edam → queso_lonchas', () => {
  assert.equal(
    classifyTypeKey('Queso edam lonchas Hacendado 200g', 'Hacendado'),
    'queso_lonchas',
  );
});
test('queso loncheado tipo sandwich → queso_lonchas', () => {
  assert.equal(
    classifyTypeKey('Queso loncheado tipo sandwich El Caserío 250g', 'El Caserío'),
    'queso_lonchas',
  );
});
test('queso rallado FORA', () => {
  assert.equal(
    classifyTypeKey('Queso rallado mozzarella Hacendado 150g', 'Hacendado'),
    null,
  );
});
test('queso crema FORA', () => {
  assert.equal(
    classifyTypeKey('Queso crema untar Philadelphia 200g', 'Philadelphia'),
    null,
  );
});
test('queso cuña / parmesano em cunha FORA', () => {
  assert.equal(
    classifyTypeKey('Queso parmesano cuña Reggiano 200g', null),
    null,
  );
});
test('queso fresco de Burgos FORA', () => {
  assert.equal(
    classifyTypeKey('Queso fresco de Burgos Hacendado 400g', 'Hacendado'),
    null,
  );
});

console.log('\nS260b (ADR 0065) · classifyPollo piloto novo');
test('pollo pechuga filete → pollo_pechuga', () => {
  assert.equal(
    classifyTypeKey('Pollo pechuga filete bandeja 500g', null),
    'pollo_pechuga',
  );
});
test('pollo muslos → pollo_muslos', () => {
  assert.equal(
    classifyTypeKey('Pollo muslos bandeja 600g', null),
    'pollo_muslos',
  );
});
test('pollo entero canal → pollo_entero', () => {
  assert.equal(
    classifyTypeKey('Pollo entero canal fresco 1.5kg', null),
    'pollo_entero',
  );
});
test('pollo alitas → pollo_alitas', () => {
  assert.equal(
    classifyTypeKey('Pollo alitas bandeja 500g', null),
    'pollo_alitas',
  );
});
test('pollo asado FORA (deli)', () => {
  assert.equal(classifyTypeKey('Pollo asado Hacendado', 'Hacendado'), null);
});
test('pollo empanado nugget FORA (ready-to-cook)', () => {
  assert.equal(
    classifyTypeKey('Pollo empanado nuggets bandeja 400g', null),
    null,
  );
});
test('pollo relleno FORA', () => {
  assert.equal(
    classifyTypeKey('Pollo relleno de jamón bandeja 500g', null),
    null,
  );
});

console.log('\nS260b (ADR 0065) · classifyPapelHigienico piloto novo');
test('papel higiénico 12 rollos → papel_higienico', () => {
  assert.equal(
    classifyTypeKey('Papel higiénico 3 capas Hacendado 12 rollos', 'Hacendado'),
    'papel_higienico',
  );
});
test('papel higiénico 4 capas → papel_higienico', () => {
  assert.equal(
    classifyTypeKey('Papel higiénico suave 4 capas Milbona 8 rollos', 'Milbona'),
    'papel_higienico',
  );
});
test('papel cocina FORA', () => {
  assert.equal(
    classifyTypeKey('Papel cocina súper absorbente Scottex 6 rollos', 'Scottex'),
    null,
  );
});
test('servilletas FORA', () => {
  assert.equal(
    classifyTypeKey('Papel servilletas blancas Hacendado 100 uds', 'Hacendado'),
    null,
  );
});
test('pañuelos FORA', () => {
  assert.equal(
    classifyTypeKey('Papel pañuelos bolsillo Kleenex 10 paquetes', 'Kleenex'),
    null,
  );
});

console.log('\nS260b (ADR 0065) · classifyVerdurasCongeladas piloto novo');
test('guisantes congelados → verdura_guisantes', () => {
  assert.equal(
    classifyTypeKey('Guisantes congelados finos Hacendado 1 kg', 'Hacendado'),
    'verdura_guisantes',
  );
});
test('judías verdes congeladas → verdura_judias', () => {
  assert.equal(
    classifyTypeKey('Judías verdes redondas congeladas Milbona 750 g', 'Milbona'),
    'verdura_judias',
  );
});
test('menestra congelada → verdura_menestra', () => {
  assert.equal(
    classifyTypeKey('Menestra de verduras congelada Dia 1 kg', 'Dia'),
    'verdura_menestra',
  );
});
test('verdura fresca (sem congelada) FORA', () => {
  assert.equal(
    classifyTypeKey('Guisantes frescos pelados 500 g', null),
    null,
  );
});
test('brócoli congelado → verdura_brocoli', () => {
  assert.equal(
    classifyTypeKey('Brócoli congelado floretes Hacendado 600 g', 'Hacendado'),
    'verdura_brocoli',
  );
});

console.log('\nS260b (ADR 0065) · classifyDetergente piloto novo');
test('detergente ropa líquido → detergente_ropa', () => {
  assert.equal(
    classifyTypeKey('Detergente ropa líquido Ariel 50 lavados', 'Ariel'),
    'detergente_ropa',
  );
});
test('detergente lavavajillas → detergente_lavavajillas', () => {
  assert.equal(
    classifyTypeKey('Detergente lavavajillas Fairy 90 cápsulas', 'Fairy'),
    'detergente_lavavajillas',
  );
});
test('detergente suelos → detergente_suelos', () => {
  assert.equal(
    classifyTypeKey('Detergente suelos Fregasuelos 1.5 L', null),
    'detergente_suelos',
  );
});
test('detergente lavadora cápsulas → detergente_ropa', () => {
  assert.equal(
    classifyTypeKey('Detergente lavadora cápsulas Ariel 40 uds', 'Ariel'),
    'detergente_ropa',
  );
});
test('detergente sem contexto ambíguo → FORA', () => {
  assert.equal(classifyTypeKey('Detergente Hacendado 2 L', 'Hacendado'), null);
});

console.log('\nS260b (ADR 0065) · variantCanon novos');
test('papel higiénico 3 capas vs 4 capas → variants distintos', () => {
  const c3 = variantCanon('Papel higiénico suave 3 capas Hacendado 12 rollos', 'papel_higienico', 12, 'UNIT');
  const c4 = variantCanon('Papel higiénico suave 4 capas Hacendado 12 rollos', 'papel_higienico', 12, 'UNIT');
  assert.notEqual(c3, c4);
});
test('pollo corral vs regular → variants distintos', () => {
  const regular = variantCanon('Pollo pechuga filete', 'pollo_pechuga', 500, 'GRAM');
  const corral = variantCanon('Pollo corral pechuga filete', 'pollo_pechuga', 500, 'GRAM');
  assert.notEqual(regular, corral);
});
test('detergente líquido vs cápsulas → variants distintos', () => {
  const liq = variantCanon('Detergente ropa líquido Ariel', 'detergente_ropa', 3, 'LITER');
  const cap = variantCanon('Detergente ropa cápsulas Ariel', 'detergente_ropa', 40, 'UNIT');
  assert.notEqual(liq, cap);
});

console.log('\nS260c (ADR 0066) · multipack size canonical');
test('Atún Isabel 6 x 52 g: name multipack → pack=6, não misturar com 52g', () => {
  const s = canonicalSize('Atún claro en aceite de girasol Isabel 6 x 52 g', 52, 'GRAM');
  assert.deepEqual(s, { value: 52, unit: 'g', pack: 6 });
});
test('Atún Isabel 3 x 52 g: name multipack → pack=3', () => {
  const s = canonicalSize('Atún claro en aceite de girasol Isabel 3 x 52 g', 52, 'GRAM');
  assert.deepEqual(s, { value: 52, unit: 'g', pack: 3 });
});
test('Café Dia Cafetería 2 x 250 g: pack=2', () => {
  const s = canonicalSize('Café molido Dia Cafetería 2 x 250 g', 250, 'GRAM');
  assert.deepEqual(s, { value: 250, unit: 'g', pack: 2 });
});
test('Yogur griego Danone 4 x 110 g: pack=4', () => {
  const s = canonicalSize('Yogur griego natural Danone 4 x 110 g', 110, 'GRAM');
  assert.deepEqual(s, { value: 110, unit: 'g', pack: 4 });
});
test('Atún claro Calvo 3 x 56 g: pack=3', () => {
  const s = canonicalSize('Atún claro al natural Calvo 3 x 56 g', 56, 'GRAM');
  assert.deepEqual(s, { value: 56, unit: 'g', pack: 3 });
});
test('sizeCanon distingue 52g (pack=1) vs 52g×6 (pack=6)', () => {
  const single = sizeCanon({ value: 52, unit: 'g', pack: 1 });
  const multi = sizeCanon({ value: 52, unit: 'g', pack: 6 });
  assert.equal(single, '52g');
  assert.equal(multi, '52g×6');
  assert.notEqual(single, multi);
});
test('S260c equivalentGroupKey separa single de multipack mesmo typeKey+size unidade', () => {
  const single = equivalentGroupKey(
    'atun_aceite_girasol',
    { value: 52, unit: 'g', pack: 1 },
    'Atún claro en aceite de girasol Isabel 52 g',
  );
  const multi = equivalentGroupKey(
    'atun_aceite_girasol',
    { value: 52, unit: 'g', pack: 6 },
    'Atún claro en aceite de girasol Isabel 6 x 52 g',
  );
  assert.notEqual(single, multi);
});

// ────────────────────────────────────────────────────────────
// Sprint 264 (ADR 0074) — +6 cats: harina, salchichas, yogur_bebible,
// galletas, cerveza, vino_tinto.
// ────────────────────────────────────────────────────────────

console.log('\nclassifyTypeKey — Sprint 264 harina');
test('harina trigo/integral/maiz cross-brand', () => {
  assert.equal(classifyTypeKey('Harina de trigo Hacendado'), 'harina');
  assert.equal(classifyTypeKey('Harina de trigo integral El Molino de Dia 1 Kg', 'El Molino de Dia'), 'harina');
  assert.equal(classifyTypeKey('Harina de maíz blanco precocida Hacendado'), 'harina');
  assert.equal(classifyTypeKey('Harina de garbanzo El Molino de Dia 500 g', 'El Molino de Dia'), 'harina');
});
test('harina OUT preparada/rebozar/tempura', () => {
  assert.equal(classifyTypeKey('Harina preparada para freír Hacendado'), null);
  assert.equal(classifyTypeKey('Harina mezcla para rebozar Yolanda'), null);
  assert.equal(classifyTypeKey('Harina tempura Hacendado'), null);
});
test('harina sem variante → FORA', () => {
  assert.equal(classifyTypeKey('Harina Hacendado'), null);
});
test('harina head-noun: panecillos NÃO vira harina', () => {
  assert.equal(classifyTypeKey('Panecillo harina integral 50% trigo Hacendado'), null);
});

console.log('\nclassifyTypeKey — Sprint 264 salchichas');
test('salchichas frankfurt/viena cross-brand', () => {
  assert.equal(classifyTypeKey('Salchichas cocidas estilo Frankfurt Campofrío'), 'salchichas');
  assert.equal(classifyTypeKey('Salchicha Viena Hacendado'), 'salchichas');
  assert.equal(classifyTypeKey('Salchichas bratwurst Hacendado'), 'salchichas');
});
test('salchichas OUT en salsa/guisada/pate', () => {
  assert.equal(classifyTypeKey('Salchicha en salsa de tomate Campofrío'), null);
  assert.equal(classifyTypeKey('Salchichas guisadas Litoral'), null);
  assert.equal(classifyTypeKey('Paté de salchicha La Piara'), null);
});
test('S264c salchichas variante OBRIGATÓRIA + al peso FORA', () => {
  // Boss fix 2: bare "Salchichas BIKAIN" sem variant → FORA.
  assert.equal(classifyTypeKey('Salchichas BIKAIN'), null);
  // "al peso" granel → FORA.
  assert.equal(classifyTypeKey('Salchichas al peso Hacendado'), null);
  // "Salchichas vacuno BIKAIN" + "Salchichas bockwurst Dia" → agrupa.
  assert.equal(classifyTypeKey('Salchichas vacuno BIKAIN'), 'salchichas');
  assert.equal(classifyTypeKey('Salchichas bockwurst Dia'), 'salchichas');
});
test('S264c cerveza rosé/maestra/excepcional FORA', () => {
  assert.equal(classifyTypeKey('Cerveza Mahou Maestra'), null);
  assert.equal(classifyTypeKey('Cerveza rosé Mahou'), null);
  assert.equal(classifyTypeKey('Cerveza rose Mahou'), null);
  assert.equal(classifyTypeKey('Cerveza excepcional Alhambra'), null);
  assert.equal(classifyTypeKey('Cerveza edición limitada Estrella'), null);
});
test('S264c harina Fritos bare (Froiz) é variante válida', () => {
  assert.equal(classifyTypeKey('Harina Fritos Froiz'), 'harina');
  assert.equal(classifyTypeKey('Harina frituras Hacendado'), 'harina');
});

console.log('\nclassifyTypeKey — Sprint 264 yogur_bebible (prioridade sobre yogur_natural)');
test('yogur líquido ANTES yogur natural', () => {
  assert.equal(classifyTypeKey('Yogur líquido natural Hacendado'), 'yogur_bebible');
  assert.equal(classifyTypeKey('Yogur líquido sabor fresa Dia Láctea 1 Kg'), 'yogur_bebible');
  assert.equal(classifyTypeKey('Yogur líquido piña y coco Hacendado 0% MG'), 'yogur_bebible');
});
test('yogur bebible não interfere com yogur natural plain', () => {
  assert.equal(classifyTypeKey('Yogur natural Hacendado'), 'yogur_natural');
  assert.equal(classifyTypeKey('Yogur griego Hacendado'), 'yogur_natural');
});

console.log('\nclassifyTypeKey — Sprint 264 galletas');
test('galletas maria/digestive/chocolate cross-brand', () => {
  assert.equal(classifyTypeKey('Galletas María dorada Hacendado'), 'galletas');
  assert.equal(classifyTypeKey('Galletas Digestive Hacendado'), 'galletas');
  assert.equal(classifyTypeKey('Galletas con chocolate Cuétara Campurrianas 417 g'), 'galletas');
  assert.equal(classifyTypeKey('Galletas caramelizadas Lotus Biscoff'), 'galletas');
});
test('galletas OUT cheesecake/tarta/cono', () => {
  assert.equal(classifyTypeKey('Cheesecake de galleta caramelizada Aldi'), null);
  assert.equal(classifyTypeKey('Tarta galleta Oreo'), null);
});
test('galletas sem variante requerida → FORA', () => {
  assert.equal(classifyTypeKey('Galletas Hacendado'), null);
});

console.log('\nclassifyTypeKey — Sprint 264 cerveza (S264b strict)');
test('cerveza clásica Heineken/Mahou aceita', () => {
  assert.equal(classifyTypeKey('Cerveza Heineken'), 'cerveza');
  assert.equal(classifyTypeKey('Cerveza Mahou'), 'cerveza');
});
test('S264b cerveza OUT especial/sin-alcohol/tostada/trigo/radler/negra/IPA', () => {
  // Boss fix 4: cerveza vira muito strict · só lager/rubia padrão.
  assert.equal(classifyTypeKey('Cerveza especial Mahou'), null);
  assert.equal(classifyTypeKey('Cerveza 0,0% sin alcohol tostada Mahou'), null);
  assert.equal(classifyTypeKey('Cerveza sin gluten 0,0% sin alcohol tostada Mahou'), null);
  assert.equal(classifyTypeKey('Cerveza negra Ambar'), null);
  assert.equal(classifyTypeKey('Cerveza tostada Alhambra'), null);
  assert.equal(classifyTypeKey('Cerveza de trigo Franziskaner'), null);
  assert.equal(classifyTypeKey('Cerveza IPA Guinness'), null);
  assert.equal(classifyTypeKey('Cerveza Radler Falke'), null);
  assert.equal(classifyTypeKey('Cerveza reserva 1925 Alhambra'), null);
});
test('cerveza OUT aromatizada/sabor/marcas premium (S264b)', () => {
  assert.equal(classifyTypeKey('Cerveza aromatizada Desperados'), null);
  assert.equal(classifyTypeKey('Cerveza sabor limón Falke'), null);
  assert.equal(classifyTypeKey('Cerveza Voll Damm'), null);
  assert.equal(classifyTypeKey('Cerveza Corona Extra'), null);
  assert.equal(classifyTypeKey('Cerveza 8.6 Belgian'), null);
});

// Sprint 264b: vino_tinto REMOVIDO do piloto (Boss VETO). Specs de vino
// deletados · marca/D.O. define produto não commodity.

console.log('\nclassifyTypeKey — Sprint 264 zumo (S264b sabor obrigatório)');
test('zumo com sabor fruta cross-brand', () => {
  assert.equal(classifyTypeKey('Zumo de naranja Hacendado'), 'zumo');
  assert.equal(classifyTypeKey('Zumo de manzana Hacendado'), 'zumo');
  assert.equal(classifyTypeKey('Zumo de naranja recién exprimido 1 L'), 'zumo');
  assert.equal(classifyTypeKey('Zumo tropical Granini'), 'zumo');
});
test('S264b zumo sem sabor detectado → FORA', () => {
  // Boss fix 5: sabor OBRIGATÓRIO. Nomes sem fruta explícita viram ambíguos.
  assert.equal(classifyTypeKey('Zumo Dia'), null);
  assert.equal(classifyTypeKey('Zumo con hierro ActivNutri'), null);
  assert.equal(classifyTypeKey('Zumo vitaminado Frutaria'), null);
});
test('zumo OUT néctar/gazpacho/smoothie', () => {
  assert.equal(classifyTypeKey('Néctar de naranja Don Simón'), null);
  assert.equal(classifyTypeKey('Gazpacho Hacendado'), null);
  assert.equal(classifyTypeKey('Smoothie tropical Alvalle'), null);
});

console.log('\nclassifyTypeKey — Sprint 264b harina frituras variante');
test('S264b harina especial frituras → variante distinta de trigo genérico', () => {
  assert.equal(classifyTypeKey('Harina semolosa de trigo Hacendado especial para fritos'), 'harina');
  assert.equal(classifyTypeKey('Harina especial frituras Hacendado'), 'harina');
  // Variant canon separa frituras de trigo puro
  const variant1 = variantCanon('Harina semolosa de trigo Hacendado especial para fritos', 'harina');
  const variant2 = variantCanon('Harina de trigo Hacendado', 'harina');
  assert.notEqual(variant1, variant2);
});

console.log('\ncanonicalSize — Sprint 264b name-first p/ cats novas');
test('cerveza: DIA packageSize=1000ml referência, name 33cl ganha', () => {
  const size = canonicalSize('Cerveza Mahou 33 cl', 1000, 'MILLILITER', 'cerveza');
  assert.equal(size.value, 330);
  assert.equal(size.unit, 'ml');
});
test('cerveza: pack 12×330 name-first', () => {
  const size = canonicalSize('Cerveza Mahou 12 x 330 ml', 1000, 'MILLILITER', 'cerveza');
  assert.equal(size.value, 330);
  assert.equal(size.pack, 12);
});
test('zumo: name-first', () => {
  const size = canonicalSize('Zumo de naranja Hacendado 200 ml', 1000, 'MILLILITER', 'zumo');
  assert.equal(size.value, 200);
});
test('leche legacy: DB-first preservado', () => {
  // Nome sem tamanho + DB tem → usa DB.
  const size = canonicalSize('Leche entera Hacendado brik', 1000, 'MILLILITER', 'leche-entera');
  assert.equal(size.value, 1000);
});

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
