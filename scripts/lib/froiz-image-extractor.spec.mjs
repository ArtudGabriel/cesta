/**
 * Sprint 261b (ADR 0068) · spec froiz-image-extractor.
 */
import assert from 'node:assert/strict';
import {
  extractProductsFromHtml,
  normalizeNameLight,
  normalizeFroizImageUrl,
} from './froiz-image-extractor.mjs';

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

console.log('extractProductsFromHtml');

test('div.product com img.src + h3.name → par capturado', () => {
  const html = `
    <div class="product-grid">
      <div class="product">
        <a href="/p/leche"><img src="/images/leche.jpg"></a>
        <h3 class="name">Leche entera Hacendado 1 L</h3>
      </div>
    </div>`;
  const r = extractProductsFromHtml(html);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'Leche entera Hacendado 1 L');
  assert.equal(r[0].imageUrl, '/images/leche.jpg');
});

test('article.product variant funciona', () => {
  const html = `
    <article class="product">
      <img src="https://cdn.froiz.com/x/1.jpg" alt="Atún Isabel 52g">
      <h2 class="name">Atún Isabel 52g</h2>
    </article>`;
  const r = extractProductsFromHtml(html);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'Atún Isabel 52g');
});

test('fallback img alt como nome quando h2/h3.name ausente', () => {
  const html = `
    <div class="product">
      <img src="/images/x.jpg" alt="Pan de molde Froiz">
    </div>`;
  const r = extractProductsFromHtml(html);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'Pan de molde Froiz');
});

test('múltiplos cards na mesma categoria extrai todos', () => {
  const html = `
    <div class="product"><img src="/a.jpg"><h3 class="name">A</h3></div>
    <div class="product"><img src="/b.jpg"><h3 class="name">B</h3></div>
    <div class="product"><img src="/c.jpg"><h3 class="name">C</h3></div>`;
  const r = extractProductsFromHtml(html);
  assert.equal(r.length, 3);
  assert.deepEqual(
    r.map((x) => x.name),
    ['A', 'B', 'C'],
  );
});

test('product sem img.src é skipado (defensivo)', () => {
  const html = `
    <div class="product"><h3 class="name">Sem imagem</h3></div>`;
  const r = extractProductsFromHtml(html);
  assert.equal(r.length, 0);
});

test('product sem name é skipado', () => {
  const html = `
    <div class="product"><img src="/orphan.jpg"></div>`;
  const r = extractProductsFromHtml(html);
  assert.equal(r.length, 0);
});

test('html vazio → array vazio', () => {
  assert.deepEqual(extractProductsFromHtml(''), []);
  assert.deepEqual(extractProductsFromHtml(null), []);
});

test('Nuxt SSR real: img.imageDetail + a.name após', () => {
  const html = `
    <img src="https://froiz.com/cdn-cgi/imagedelivery/laxGYDNZyT04iZVpzPzryw/c0ad7136.jpg/desktop" class="imageDetail" data-v-eb0dc0be>
    </div></div></div>
    <div class="product-data" data-v-eb0dc0be>
      <div class="name name-height" data-v-eb0dc0be>
        <a href="#" class="name name-height" data-v-eb0dc0be>
          Galleta Milka ChocoWafer leche 150 g
        </a>
      </div>
    </div>`;
  const r = extractProductsFromHtml(html);
  assert.equal(r.length, 1);
  assert.equal(r[0].name, 'Galleta Milka ChocoWafer leche 150 g');
  assert.ok(r[0].imageUrl.endsWith('/desktop'));
});

console.log('\nnormalizeNameLight');

test('lowercase + strip diacrítico + collapse espaço', () => {
  assert.equal(normalizeNameLight('Atún   ISABEL  52g'), 'atun isabel 52g');
});

test('strip pontuação', () => {
  assert.equal(normalizeNameLight('Coca-Cola, Zero!'), 'coca cola zero');
});

console.log('\nnormalizeFroizImageUrl');

test('relative path recebe BASE', () => {
  assert.equal(
    normalizeFroizImageUrl('/images/x.jpg'),
    'https://supermercado.froiz.com/images/x.jpg',
  );
});

test('protocol-relative recebe https', () => {
  assert.equal(
    normalizeFroizImageUrl('//cdn.com/x.jpg'),
    'https://cdn.com/x.jpg',
  );
});

test('absoluto passa inalterado', () => {
  assert.equal(
    normalizeFroizImageUrl('https://cdn.com/x.jpg'),
    'https://cdn.com/x.jpg',
  );
});

test('vazio / não string → null', () => {
  assert.equal(normalizeFroizImageUrl(''), null);
  assert.equal(normalizeFroizImageUrl(null), null);
  assert.equal(normalizeFroizImageUrl(undefined), null);
});

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
