/**
 * Sprint 263b · spec eroski-image-extractor.
 */
import assert from 'node:assert/strict';
import {
  extractTilesFromHtml,
  buildEroskiImageUrl,
  normalizeNameLight,
} from './eroski-image-extractor.mjs';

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

console.log('extractTilesFromHtml');

test('single tile SSR Eroski → par capturado', () => {
  const html = `
    <div class="product-tile">
      <a class="product-title-link" href="/p/leche"
         data-metrics="{&quot;event&quot;:&quot;view_item_list&quot;,&quot;ecommerce&quot;:{&quot;items&quot;:[{&quot;item_id&quot;:&quot;12345678&quot;,&quot;item_name&quot;:&quot;Leche entera EROSKI 1 L&quot;,&quot;price&quot;:1.05}]}}">
        Leche
      </a>
    </div>`;
  const r = extractTilesFromHtml(html);
  assert.equal(r.length, 1);
  assert.equal(r[0].externalId, '12345678');
  assert.equal(r[0].name, 'Leche entera EROSKI 1 L');
});

test('múltiplos tiles → múltiplos pares', () => {
  const html = `
    <a class="product-title-link"
       data-metrics="{&quot;ecommerce&quot;:{&quot;items&quot;:[{&quot;item_id&quot;:&quot;111&quot;,&quot;item_name&quot;:&quot;A&quot;}]}}"></a>
    <a class="product-title-link"
       data-metrics="{&quot;ecommerce&quot;:{&quot;items&quot;:[{&quot;item_id&quot;:&quot;222&quot;,&quot;item_name&quot;:&quot;B&quot;}]}}"></a>`;
  const r = extractTilesFromHtml(html);
  assert.equal(r.length, 2);
  assert.deepEqual(r.map((x) => x.externalId).sort(), ['111', '222']);
});

test('item_id numérico vira string', () => {
  const html = `<a class="product-title-link"
    data-metrics="{&quot;ecommerce&quot;:{&quot;items&quot;:[{&quot;item_id&quot;:999,&quot;item_name&quot;:&quot;X&quot;}]}}"></a>`;
  const r = extractTilesFromHtml(html);
  assert.equal(r[0].externalId, '999');
});

test('JSON inválido → skip, não crashar', () => {
  const html = `<a class="product-title-link" data-metrics="{not valid}"></a>`;
  assert.deepEqual(extractTilesFromHtml(html), []);
});

test('ecommerce.items vazio → skip', () => {
  const html = `<a class="product-title-link"
    data-metrics="{&quot;ecommerce&quot;:{&quot;items&quot;:[]}}"></a>`;
  assert.deepEqual(extractTilesFromHtml(html), []);
});

test('duplicata externalId → aparece 1x', () => {
  const html = `
    <a class="product-title-link"
       data-metrics="{&quot;ecommerce&quot;:{&quot;items&quot;:[{&quot;item_id&quot;:&quot;111&quot;,&quot;item_name&quot;:&quot;A&quot;}]}}"></a>
    <a class="product-title-link"
       data-metrics="{&quot;ecommerce&quot;:{&quot;items&quot;:[{&quot;item_id&quot;:&quot;111&quot;,&quot;item_name&quot;:&quot;A dup&quot;}]}}"></a>`;
  const r = extractTilesFromHtml(html);
  assert.equal(r.length, 1);
});

test('html vazio → []', () => {
  assert.deepEqual(extractTilesFromHtml(''), []);
  assert.deepEqual(extractTilesFromHtml(null), []);
});

test('tile sem item_name → skip', () => {
  const html = `<a class="product-title-link"
    data-metrics="{&quot;ecommerce&quot;:{&quot;items&quot;:[{&quot;item_id&quot;:&quot;111&quot;}]}}"></a>`;
  assert.deepEqual(extractTilesFromHtml(html), []);
});

console.log('\nbuildEroskiImageUrl');

test('id numérico → URL deterministic', () => {
  assert.equal(
    buildEroskiImageUrl('12345678'),
    'https://supermercado.eroski.es/images/12345678.jpg',
  );
});

test('id com espaço → trim + encode', () => {
  assert.equal(
    buildEroskiImageUrl('  abc 1  '),
    'https://supermercado.eroski.es/images/abc%201.jpg',
  );
});

test('id vazio/null → null', () => {
  assert.equal(buildEroskiImageUrl(''), null);
  assert.equal(buildEroskiImageUrl(null), null);
  assert.equal(buildEroskiImageUrl('   '), null);
});

console.log('\nnormalizeNameLight');

test('lower + strip acentos + punct', () => {
  assert.equal(
    normalizeNameLight('Leche Entera EROSKI, 1 L.'),
    'leche entera eroski 1 l',
  );
});

test('múltiplos espaços → 1', () => {
  assert.equal(normalizeNameLight('A   B   C'), 'a b c');
});

test('acentos espanhóis', () => {
  assert.equal(normalizeNameLight('Jamón Serrano Español'), 'jamon serrano espanol');
});

test('null/empty → ""', () => {
  assert.equal(normalizeNameLight(null), '');
  assert.equal(normalizeNameLight(''), '');
});

console.log(`\n${pass} pass · ${fail} fail`);
process.exit(fail > 0 ? 1 : 0);
