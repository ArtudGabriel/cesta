/**
 * Sprint 234 G3 recall fix — spec test FIXO cases Boss directive.
 *
 * Fixtures representam os casos canônicos: Coca-Cola Zero 2L /
 * Original 2L / 330ml, Milka 125g, leche entera 1L. Cada caso valida
 * extractBrand + parseSize + normalizeNameForMatch + sizeMatch.
 *
 * Rodar standalone com node (zero deps): node scripts/lib/brand-normalize.spec.mjs
 */
import assert from 'node:assert/strict';
import {
  extractBrand,
  parseSize,
  sizeMatch,
  sizeMatchEff,
  normalizeBrandForMatch,
  normalizeNameForMatch,
  extractVariants,
  variantMatch,
} from './brand-normalize.mjs';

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

console.log('extractBrand');
test('Coca-Cola variants', () => {
  assert.equal(extractBrand('Coca-Cola Zero Azucar 2L'), 'Coca-Cola');
  assert.equal(extractBrand('Coca Cola Original 2L'), 'Coca-Cola');
  assert.equal(extractBrand('refresco coca cola zero lata 330ml'), 'Coca-Cola');
});
test('Milka', () => {
  assert.equal(extractBrand('Chocolate Milka con leche 125g'), 'Milka');
  assert.equal(extractBrand('MILKA Oreo 100g'), 'Milka');
});
test('marca própria Mercadona Hacendado', () => {
  assert.equal(extractBrand('Leche entera Hacendado brik 1 L'), 'Hacendado');
});
test('marca Dia vs Dia Láctea desambiguation (longa primeiro)', () => {
  assert.equal(extractBrand('Leche semidesnatada Dia Láctea pack 6'), 'Dia Láctea');
  assert.equal(extractBrand('Galletas Dia 300g'), 'Dia');
});
test('zero match (produto sem marca conhecida)', () => {
  assert.equal(extractBrand('Naranja a granel'), null);
});

console.log('\nparseSize');
test('2L', () => {
  assert.deepEqual(parseSize('Coca-Cola Zero 2L'), { value: 2000, unit: 'ml', pack: 1 });
});
test('1,25 L (vírgula decimal europeia)', () => {
  assert.deepEqual(parseSize('Bezoya agua mineral 1,25 L'), { value: 1250, unit: 'ml', pack: 1 });
});
test('330 ml lata', () => {
  assert.deepEqual(parseSize('Coca-Cola Zero lata 330 ml'), { value: 330, unit: 'ml', pack: 1 });
});
test('12 x 330 ml multi-pack latas', () => {
  assert.deepEqual(parseSize('Coca-Cola Zero 12 x 330 ml'), { value: 330, unit: 'ml', pack: 12 });
});
test('pack 6 x 1 L multi-pack briks', () => {
  assert.deepEqual(parseSize('Leche pack 6 x 1 L'), { value: 1000, unit: 'ml', pack: 6 });
});
test('500 g / 500gr equivalentes', () => {
  assert.deepEqual(parseSize('Milka tableta 125g'), { value: 125, unit: 'g', pack: 1 });
  assert.deepEqual(parseSize('Queso curado 500 gr'), { value: 500, unit: 'g', pack: 1 });
});
test('1kg', () => {
  assert.deepEqual(parseSize('Azúcar blanco 1kg'), { value: 1000, unit: 'g', pack: 1 });
});
test('pack 6 (sem unit size)', () => {
  assert.deepEqual(parseSize('Yogur natural pack 6'), { value: 1, unit: 'un', pack: 6 });
});
test('nome sem size → null', () => {
  assert.equal(parseSize('Leche entera brick'), null);
});

console.log('\nsizeMatch');
test('2L == 2 L (exato)', () => {
  assert.equal(sizeMatch('Coca-Cola Zero 2L', 'Coca-Cola Original 2 L'), true);
});
test('2L != 1.5L', () => {
  assert.equal(sizeMatch('Coca-Cola Zero 2L', 'Coca-Cola Zero 1,5 L'), false);
});
test('330ml != 500ml', () => {
  assert.equal(sizeMatch('lata 330 ml', 'lata 500 ml'), false);
});
test('pack 6 x 1L == pack 6 x 1L', () => {
  assert.equal(sizeMatch('Leche pack 6 x 1 L', 'Leche 6 x 1 L'), true);
});
test('pack 6 x 1L != 1L single', () => {
  assert.equal(sizeMatch('Leche pack 6 x 1 L', 'Leche brik 1 L'), false);
});
test('12 x 330ml == 12 x 330ml', () => {
  assert.equal(sizeMatch('Coca Cola 12 x 330 ml', 'Coca-Cola pack 12 x 330 ml'), true);
});
test('sem size em alguma → false', () => {
  assert.equal(sizeMatch('Leche entera brik', 'Leche brik 1 L'), false);
});

console.log('\nnormalizeNameForMatch');
test('Coca-Cola Zero 2L → "zero azucar"', () => {
  const n = normalizeNameForMatch('Coca-Cola Zero Azucar Botella 2 L', 'Coca-Cola');
  assert.match(n, /zero/);
  assert.match(n, /azucar/);
  assert.doesNotMatch(n, /coca/);
  assert.doesNotMatch(n, /cola/);
  assert.doesNotMatch(n, /\b2\b|\bl\b|botella/);
});
test('Leche entera Hacendado brik 1 L → "leche entera"', () => {
  const n = normalizeNameForMatch('Leche entera Hacendado brik 1 L', 'Hacendado');
  assert.equal(n, 'leche entera');
});
test('acentos removidos', () => {
  const n = normalizeNameForMatch('Azúcar blanco Azucarera 1 Kg', 'Azucarera');
  assert.match(n, /azucar blanco/);
  assert.doesNotMatch(n, /úca/);
});
test('multi-pack token removido', () => {
  const n = normalizeNameForMatch('Coca-Cola Zero 12 x 330 ml pack 12', 'Coca-Cola');
  assert.match(n, /zero/);
  assert.doesNotMatch(n, /12|330|pack/);
});

console.log('\nextractVariants / variantMatch (Sprint 235)');
test('Coca-Cola Zero ≠ Coca-Cola Original', () => {
  const vz = extractVariants('Coca-Cola Zero Azucar 2L');
  const vo = extractVariants('Coca-Cola Original 2L');
  assert.equal(vz.has('zero'), true);
  assert.equal(vo.has('original'), true);
  assert.equal(variantMatch(vz, vo), false);
});
test('Coca-Cola Zero == Coca-Cola Zero (ambos sides)', () => {
  const v1 = extractVariants('Coca-Cola Zero Azucar 2L');
  const v2 = extractVariants('Refresco Coca Cola zero sin azucar 2 L');
  assert.equal(variantMatch(v1, v2), true);
});
test('Milka avelã ≠ Milka classic', () => {
  const va = extractVariants('Chocolate Milka con avelana 125g');
  const vc = extractVariants('Chocolate Milka con leche 125g');
  assert.equal(va.has('avelana'), true);
  assert.equal(variantMatch(va, vc), false);
});
test("Lay's Horno ≠ Lay's regular (un lado so)", () => {
  const vh = extractVariants("Lay's Horno al punto de sal 150g");
  const vr = extractVariants("Lay's al punto de sal 150g");
  assert.equal(vh.has('horno'), true);
  assert.equal(vr.has('horno'), false);
  assert.equal(variantMatch(vh, vr), false);
});
test('Oreo golden ≠ Oreo original', () => {
  const vg = extractVariants('Mini galletas Oreo golden 160g');
  const vo = extractVariants('Mini galletas Oreo 160g');
  assert.equal(vg.has('golden'), true);
  assert.equal(variantMatch(vg, vo), false);
});
test('ambos sem variants → match (set vazio vs vazio)', () => {
  const v1 = extractVariants('Pan de molde integral 460g');
  const v2 = extractVariants('Pan molde integral 460 g');
  assert.equal(variantMatch(v1, v2), true);
});
test('Sprint 244: Nivea Black and White Invisible MEN ≠ MUJER', () => {
  const vm = extractVariants('Nivea Black and White Invisible Men 200ml');
  const vw = extractVariants('Nivea Black and White Invisible Mujer 200ml');
  assert.equal(vm.has('men'), true);
  assert.equal(vw.has('mujer'), true);
  assert.equal(variantMatch(vm, vw), false);
});
test('Sprint 244: Roll-on Nivea Men 50ml ≠ Roll-on Nivea 50ml', () => {
  const vm = extractVariants('Desodorante roll-on Nivea Men 50ml');
  const vr = extractVariants('Desodorante roll-on Nivea 50ml');
  assert.equal(vm.has('men'), true);
  assert.equal(vr.has('men'), false);
  assert.equal(variantMatch(vm, vr), false);
});
test('Sprint 244: hombre == men (sinonímia não normalizada, variant tokens distintos ≠ match)', () => {
  // Decisão explícita ADR 0044: os dois tokens ficam SEPARADOS no set
  // (não normalizamos). Match exato exige ambos lados usando mesmo token.
  const v1 = extractVariants('Gel baño Nivea Hombre 500ml');
  const v2 = extractVariants('Gel baño Nivea Men 500ml');
  assert.equal(v1.has('hombre'), true);
  assert.equal(v2.has('men'), true);
  assert.equal(variantMatch(v1, v2), false);
});
test('Sprint 244: kids/infantil/bebe discriminam público-alvo', () => {
  const vk = extractVariants('Pasta dientes Oral-B Kids fresa 75ml');
  const va = extractVariants('Pasta dientes Oral-B Pro Expert 75ml');
  assert.equal(vk.has('kids'), true);
  assert.equal(variantMatch(vk, va), false);
});

console.log('\nvariant zero cafeina / sin cafeina — Sprint 248c-b Boss VETO 2026-11-28');
test('"Refresco Coca-Cola zero azucar" (Mercadona) == "Coca-Cola zero azucar 12 x 330 ml" (DIA) — ambos zero sem cafeína', () => {
  const vm = extractVariants('Refresco Coca-Cola zero azucar');
  const vd = extractVariants('Coca-Cola zero azucar 12 x 330 ml');
  assert.equal(vm.has('zero'), true);
  assert.equal(vm.has('zero cafeina'), false);
  assert.equal(vd.has('zero'), true);
  assert.equal(vd.has('zero cafeina'), false);
  assert.equal(variantMatch(vm, vd), true);
});
test('"Refresco Coca-Cola zero azucar zero cafeina" == "Coca-Cola zero zero 12 x 330 ml"', () => {
  // DIA às vezes abrevia "zero zero" (zero cafeina sobre zero azucar).
  // Boss Kickoff cita esse nome; tokens matching exige "zero cafeina" em
  // ambos — DIA "zero zero" não tem literal "zero cafeina" então não
  // bate. Test valida intenção: tokens EXATOS, não sinonímia.
  const vm = extractVariants('Refresco Coca-Cola zero azucar zero cafeina');
  const vd = extractVariants('Coca-Cola zero zero 12 x 330 ml');
  assert.equal(vm.has('zero cafeina'), true);
  assert.equal(vd.has('zero cafeina'), false);
  assert.equal(variantMatch(vm, vd), false);
});
test('"Refresco Coca-Cola zero azucar" (Mercadona) ≠ "Refresco Coca-Cola zero azucar zero cafeina" (cluster 4 do dry-run c unia)', () => {
  const vZero = extractVariants('Refresco Coca-Cola zero azucar');
  const vZeroCaf = extractVariants('Refresco Coca-Cola zero azucar zero cafeina');
  assert.equal(vZero.has('zero'), true);
  assert.equal(vZero.has('zero cafeina'), false);
  assert.equal(vZeroCaf.has('zero'), true);
  assert.equal(vZeroCaf.has('zero cafeina'), true);
  assert.equal(variantMatch(vZero, vZeroCaf), false);
});
test('"Coca-Cola zero azucar 12 x 330 ml" (DIA) ≠ "Coca-Cola zero azucar zero cafeina 12 x 330 ml" (DIA)', () => {
  const vZero = extractVariants('Coca-Cola zero azucar 12 x 330 ml');
  const vZeroCaf = extractVariants('Coca-Cola zero azucar zero cafeina 12 x 330 ml');
  assert.equal(variantMatch(vZero, vZeroCaf), false);
});
test('"sin cafeina" / "zero cafeina" SEPARADOS (precedente S244 hombre vs men)', () => {
  // Boss decision: tokens literais distintos — sinonímia não normalizada.
  const vSin = extractVariants('Coca-Cola sin cafeina 2 L');
  const vZero = extractVariants('Refresco Coca-Cola zero cafeina');
  assert.equal(vSin.has('sin cafeina'), true);
  assert.equal(vZero.has('zero cafeina'), true);
  assert.equal(variantMatch(vSin, vZero), false);
});
test('"cafeína" acentuada normaliza (NFD strip)', () => {
  const v = extractVariants('Refresco Coca-Cola zero cafeína');
  assert.equal(v.has('zero cafeina'), true);
});

console.log('\nnormalizeBrandForMatch — Sprint 248c RC2 (Boss bug #11)');
test('"COCA COLA" (LIDL · sem hífen) == "Coca-Cola" (DIA canônico)', () => {
  const a = normalizeBrandForMatch('COCA COLA');
  const b = normalizeBrandForMatch('Coca-Cola');
  assert.equal(a, b);
  assert.equal(a, 'cocacola');
});
test('"Coca Cola" (uma palavra) == "Coca-Cola"', () => {
  assert.equal(
    normalizeBrandForMatch('Coca Cola'),
    normalizeBrandForMatch('Coca-Cola'),
  );
});
test('"Dia Láctea" (com acento) == "dia lactea" (sem)', () => {
  assert.equal(
    normalizeBrandForMatch('Dia Láctea'),
    normalizeBrandForMatch('dia lactea'),
  );
  assert.equal(normalizeBrandForMatch('Dia Láctea'), 'dialactea');
});
test('"Dia" vs "Dia Láctea" permanecem DIFERENTES', () => {
  assert.notEqual(
    normalizeBrandForMatch('Dia'),
    normalizeBrandForMatch('Dia Láctea'),
  );
});
test('null/empty → null', () => {
  assert.equal(normalizeBrandForMatch(null), null);
  assert.equal(normalizeBrandForMatch(''), null);
  assert.equal(normalizeBrandForMatch('   '), null);
});

console.log('\nsizeMatchEff — Sprint 255 (ADR 0058) pack-strict');
// Boss S252 relink prod (PITR 2026-11-30T14:38:55Z) desfez 13 pares
// pack×unidade criados pela simetria S248c. ADR 0058 reverte simetria:
// pack casa só com pack mesma contagem + unit; unidade casa só com
// unidade. Fixtures obrigatórios ADR 0058 §Definition of Done.
test('ADR 0058: "Refresco Coca-Cola 2,5 L" (pack=null) × "Coca-Cola 2 × 1,25 L" → no-match', () => {
  const a = { name: 'Refresco Coca-Cola 2,5 L', packageSize: 2.5, packageUnit: 'LITER' };
  const b = { name: 'Coca-Cola 2 x 1,25 L', packageSize: 1.25, packageUnit: 'LITER' };
  assert.equal(sizeMatchEff(a, b), false);
});
test('ADR 0058: "Coca-Cola Zero 330 ml" (pack=null) × "Coca-Cola Zero 12 × 330 ml" → no-match', () => {
  const a = { name: 'Coca-Cola Zero 330 ml', packageSize: 330, packageUnit: 'MILLILITER' };
  const b = { name: 'Coca-Cola Zero 12 x 330 ml', packageSize: 330, packageUnit: 'MILLILITER' };
  assert.equal(sizeMatchEff(a, b), false);
});
test('ADR 0058: "Coca-Cola Zero 12 × 330 ml" DIA × "Coca-Cola Zero 12 × 330 ml" Mercadona → match', () => {
  // Ambos packs explícitos + packCount + size unitário iguais → canônico.
  const a = { name: 'Coca-Cola Zero 12 x 330 ml', packageSize: 330, packageUnit: 'MILLILITER' };
  const b = { name: 'Coca-Cola Zero 12 x 330 ml', packageSize: 330, packageUnit: 'MILLILITER' };
  assert.equal(sizeMatchEff(a, b), true);
});
test('S252 regression: Mercadona pkg=3.96L (DB volume total, pack=null) × DIA "12 x 330 ml" (pack=12) → no-match (pré-S255 matched)', () => {
  // Esse par representa o falso positivo S248c. Mercadona grava volume
  // total do pack (3.96L) mas sem packCount; DIA explicita "12 x 330".
  // Pack-strict: um lado tem pack=null/1, outro pack=12 → sizes value
  // diferentes (3960 vs 330) → no-match.
  const a = { name: 'Refresco Coca-Cola zero azúcar', packageSize: 3.96, packageUnit: 'LITER' };
  const b = { name: 'Coca-Cola zero 12 x 330 ml', packageSize: 330, packageUnit: 'MILLILITER' };
  assert.equal(sizeMatchEff(a, b), false);
});
test('canonical unidade: "2 L" (pack=1) == "2 L" (pack=1) continua match', () => {
  const a = { name: 'Coca-Cola 2 L', packageSize: 2, packageUnit: 'LITER' };
  const b = { name: 'Pepsi 2 L', packageSize: 2, packageUnit: 'LITER' };
  assert.equal(sizeMatchEff(a, b), true);
});
test('ambos pack>1 com counts diferentes NÃO casam', () => {
  const a = { name: 'Produto 2 x 500 g', packageSize: 500, packageUnit: 'GRAM' };
  const b = { name: 'Produto 4 x 250 g', packageSize: 250, packageUnit: 'GRAM' };
  assert.equal(sizeMatchEff(a, b), false);
});
test('units diferentes NÃO casam (ml != g)', () => {
  const a = { name: 'A', packageSize: 1000, packageUnit: 'GRAM' };
  const b = { name: 'B 10 x 100 ml', packageSize: 100, packageUnit: 'MILLILITER' };
  assert.equal(sizeMatchEff(a, b), false);
});
test('size null em algum lado → false', () => {
  const a = { name: 'sem size', packageSize: null, packageUnit: null };
  const b = { name: 'Coca 2 L', packageSize: 2, packageUnit: 'LITER' };
  assert.equal(sizeMatchEff(a, b), false);
});

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
