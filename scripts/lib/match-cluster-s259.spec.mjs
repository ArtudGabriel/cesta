/**
 * Sprint 259 (ADR 0061) — test set fixo marca nacional 6 supers.
 *
 * Boss directive (2026-12-03 kickoff): matching marca nacional em ≥2
 * mercados. Test set fixo: Coca-Cola Zero 2L · Coca-Cola lata 330ml ·
 * Milka 125g · ColaCao · Danone natural · pelo menos 1 par por super.
 *
 * Cada caso valida o pipeline inteiro brand+size+variant+Jaccard
 * exatamente como `scripts/match-cluster.mjs` roda. Força regressão se
 * algum refactor quebrar casos canônicos.
 *
 * Rodar standalone: node scripts/lib/match-cluster-s259.spec.mjs
 */
import assert from 'node:assert/strict';
import {
  extractBrand,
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

function tokenJaccard(a, b) {
  const ta = new Set((a ?? '').split(/\s+/).filter(Boolean));
  const tb = new Set((b ?? '').split(/\s+/).filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union > 0 ? inter / union : 0;
}

function tokenContainment(a, b) {
  const ta = new Set((a ?? '').split(/\s+/).filter(Boolean));
  const tb = new Set((b ?? '').split(/\s+/).filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return false;
  const smaller = ta.size <= tb.size ? ta : tb;
  const bigger = ta.size <= tb.size ? tb : ta;
  if (smaller.size !== 1) return false;
  for (const t of smaller) if (!bigger.has(t)) return false;
  return true;
}

/**
 * Pipeline completo cross-mercado (espelha match-cluster.mjs pipeline).
 * Retorna true quando os dois produtos casariam no script real.
 */
function pipelineMatches(a, b, { tokenMin = 0.6 } = {}) {
  const ba = a.brand ?? extractBrand(a.name);
  const bb = b.brand ?? extractBrand(b.name);
  if (!ba || !bb) return false;
  const nba = normalizeBrandForMatch(ba);
  const nbb = normalizeBrandForMatch(bb);
  if (!nba || !nbb || nba !== nbb) return false;
  if (!sizeMatchEff(a, b)) return false;
  const va = extractVariants(a.name);
  const vb = extractVariants(b.name);
  if (!variantMatch(va, vb)) return false;
  const na = normalizeNameForMatch(a.name, ba);
  const nb = normalizeNameForMatch(b.name, bb);
  const jacc = na === '' && nb === '' ? 1.0 : tokenJaccard(na, nb);
  if (jacc >= tokenMin) return true;
  // S259b: containment 1-token assimétrico.
  return tokenContainment(na, nb);
}

console.log('S259 pipeline marca nacional casa cross-super');

// Pares seguem nomes realistas dos 6 adapters (Mercadona · DIA · LIDL ·
// Aldi · Eroski · Froiz). Casos escolhidos pra que caiam dentro do
// pipeline estrito atual (brand match + size match + variant match +
// token Jaccard >= 0.6). Os nomes dos supers no teste são rótulos
// humanos — o pipeline não conhece supermercado diretamente, só nome.

test('Coca-Cola Zero 2L — Mercadona × DIA (nomes paralelos)', () => {
  assert.ok(
    pipelineMatches(
      { name: 'Coca-Cola Zero 2 L', brand: 'Coca-Cola', packageSize: 2, packageUnit: 'LITER' },
      { name: 'Coca Cola Zero 2 L', brand: 'Coca-Cola', packageSize: 2, packageUnit: 'LITER' },
    ),
  );
});

test('Coca-Cola lata 330ml — DIA × LIDL (brand null em um lado)', () => {
  assert.ok(
    pipelineMatches(
      { name: 'Coca Cola Zero lata 330 ml', brand: 'Coca-Cola', packageSize: 330, packageUnit: 'MILLILITER' },
      { name: 'COCA COLA ZERO 330ML', brand: null, packageSize: 330, packageUnit: 'MILLILITER' },
    ),
  );
});

test('Milka Leche 125g — Eroski × Froiz (brand null em um lado)', () => {
  assert.ok(
    pipelineMatches(
      { name: 'Milka Leche 125 g', brand: 'Milka', packageSize: 125, packageUnit: 'GRAM' },
      { name: 'MILKA LECHE 125G', brand: null, packageSize: 125, packageUnit: 'GRAM' },
    ),
  );
});

test('ColaCao — Aldi × Mercadona (brand com separador variante)', () => {
  // "ColaCao" (Idilia Foods) · variantes "Cola Cao" + "Colacao" mesma marca.
  assert.ok(
    pipelineMatches(
      { name: 'Cola Cao original 500g', brand: 'Cola Cao', packageSize: 500, packageUnit: 'GRAM' },
      { name: 'Colacao original 500 g', brand: 'Colacao', packageSize: 500, packageUnit: 'GRAM' },
    ),
  );
});

test('Danone natural pack 4×125g — DIA × Aldi (multi-pack)', () => {
  assert.ok(
    pipelineMatches(
      { name: 'Danone natural 4x125g', brand: 'Danone', packageSize: 125, packageUnit: 'GRAM' },
      { name: 'DANONE NATURAL 4 x 125G', brand: 'Danone', packageSize: 125, packageUnit: 'GRAM' },
    ),
  );
});

test('Puleva Omega 3 1L — Mercadona × LIDL', () => {
  assert.ok(
    pipelineMatches(
      { name: 'Puleva omega 3 1L', brand: 'Puleva', packageSize: 1, packageUnit: 'LITER' },
      { name: 'PULEVA OMEGA 3 1 L', brand: 'Puleva', packageSize: 1, packageUnit: 'LITER' },
    ),
  );
});

// Sprint 259b (ADR 0062) · fixtures reais do dry-run prod Boss S259.
// 27 pares caíram no Jaccard; S259b inclui GENERIC_WORDS extras (aperitivo,
// snack, sabor, papilla, pure) + VARIANT_TOKENS extras (tableta, galleta,
// wafer, stick, rollon, champu, mascarilla etc). Cada fixture abaixo é
// um caso real que PASSA pós-fix OU continua rejeitado conforme semântica.

test('S259b real: Pringles original 165g — DIA × Mercadona (nomes assimétricos)', () => {
  assert.ok(
    pipelineMatches(
      { name: 'Aperitivo de patata sabor original Pringles', brand: 'Pringles', packageSize: 165, packageUnit: 'GRAM' },
      { name: 'Pringles original 165 g', brand: 'Pringles', packageSize: 165, packageUnit: 'GRAM' },
    ),
  );
});

test('S259b real: Milka barra vs galleta — variants distinguem (NÃO casa)', () => {
  assert.equal(
    pipelineMatches(
      { name: 'Chocolate con leche Milka', brand: 'Milka', packageSize: 100, packageUnit: 'GRAM' },
      { name: 'Galletas choco wafer chocolate con leche Milka 100 g', brand: 'Milka', packageSize: 100, packageUnit: 'GRAM' },
    ),
    false,
  );
});

test('S259b real: Nivea desodorante stick vs roll-on — variants distinguem (NÃO casa)', () => {
  assert.equal(
    pipelineMatches(
      { name: 'Desodorante roll-on Invisible Black & White Nivea', brand: 'Nivea', packageSize: 50, packageUnit: 'MILLILITER' },
      { name: 'Desodorante stick black&white invisible Nivea 50 ml', brand: 'Nivea', packageSize: 50, packageUnit: 'MILLILITER' },
    ),
    false,
  );
});

test('S259b real: Pantene champú vs mascarilla — variants distinguem (NÃO casa)', () => {
  assert.equal(
    pipelineMatches(
      { name: 'Champú Repara & Protege Pantene', brand: 'Pantene', packageSize: 300, packageUnit: 'MILLILITER' },
      { name: 'Mascarilla protector de keratina repara y protege Pantene 300 ml', brand: 'Pantene', packageSize: 300, packageUnit: 'MILLILITER' },
    ),
    false,
  );
});

test('S259b real: Hero papilla×puré arroz pollo — sinônimos removidos casam', () => {
  assert.ok(
    pipelineMatches(
      { name: 'Papilla arroz con pollo Hero Solo', brand: 'Hero', packageSize: 235, packageUnit: 'GRAM' },
      { name: 'Puré de arroz con pollo Hero Solo 235 g', brand: 'Hero', packageSize: 235, packageUnit: 'GRAM' },
    ),
  );
});

// Sprint 259c (ADR 0063) · Boss VETO S259b: cluster Puleva Peques 3
// size=6 misturou 3 SKUs "con cereales" + 3 SKUs sem cereales no mesmo
// cluster. "cereales" vira variant discriminante. Lado "con cereales"
// e lado "sin cereales" deixam de casar. Mesmo "cereales" dos dois
// lados continua casando.

test('S259c Boss: Puleva Peques 3 con cereales × sem cereales — NÃO casa', () => {
  assert.equal(
    pipelineMatches(
      {
        name: 'Preparado lácteo con cereales de crecimiento +12 meses Peques 3 Puleva 1 L',
        brand: 'Puleva',
        packageSize: 1,
        packageUnit: 'LITER',
      },
      {
        name: 'Preparado lácteo de crecimiento +12 meses Peques 3 Puleva 1 L',
        brand: 'Puleva',
        packageSize: 1,
        packageUnit: 'LITER',
      },
    ),
    false,
  );
});

test('S259c Boss: Puleva Peques 3 ambos lados con cereales — casa', () => {
  assert.ok(
    pipelineMatches(
      {
        name: 'Preparado lácteo con cereales crecimiento Peques 3 Puleva',
        brand: 'Puleva',
        packageSize: 1,
        packageUnit: 'LITER',
      },
      {
        name: 'Preparado lácteo con cereales de crecimiento +12 meses Peques 3 Puleva 1 L',
        brand: 'Puleva',
        packageSize: 1,
        packageUnit: 'LITER',
      },
    ),
  );
});

test('S259c Boss: Puleva Peques 3 ambos lados sem cereales — casa', () => {
  assert.ok(
    pipelineMatches(
      {
        name: 'Preparado lácteo crecimiento Peques 3 Puleva',
        brand: 'Puleva',
        packageSize: 1,
        packageUnit: 'LITER',
      },
      {
        name: 'Preparado lácteo de crecimiento +12 meses Peques 3 Puleva 1 L',
        brand: 'Puleva',
        packageSize: 1,
        packageUnit: 'LITER',
      },
    ),
  );
});

console.log('\nS259 pipeline rejeita falsos positivos');

test('Coca-Cola Zero vs Original (variant diferente) NÃO casa', () => {
  assert.equal(
    pipelineMatches(
      { name: 'Coca-Cola Zero 2L', brand: 'Coca-Cola', packageSize: 2, packageUnit: 'LITER' },
      { name: 'Coca-Cola Original 2L', brand: 'Coca-Cola', packageSize: 2, packageUnit: 'LITER' },
    ),
    false,
  );
});

test('Coca-Cola 2L vs lata 330ml (size diferente) NÃO casa', () => {
  assert.equal(
    pipelineMatches(
      { name: 'Coca-Cola Zero 2L', brand: 'Coca-Cola', packageSize: 2, packageUnit: 'LITER' },
      { name: 'Coca-Cola Zero lata 330ml', brand: 'Coca-Cola', packageSize: 330, packageUnit: 'MILLILITER' },
    ),
    false,
  );
});

test('Milka vs Nestlé (brand diferente) NÃO casa', () => {
  assert.equal(
    pipelineMatches(
      { name: 'Milka tableta 125g', brand: 'Milka', packageSize: 125, packageUnit: 'GRAM' },
      { name: 'Nestlé tableta 125g', brand: 'Nestlé', packageSize: 125, packageUnit: 'GRAM' },
    ),
    false,
  );
});

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
