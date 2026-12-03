/**
 * Sprint 261b (ADR 0068) — Froiz image extractor isolado em util testável.
 *
 * Pattern igual ao `FroizAdapter.fetchProducts` (cesta-api adapter S141/
 * S221 · ADR 0030 · pattern sitemap+html-cards): HTML da categoria lista
 * `.product` cards, cada card tem um `<img src="...">` com a foto do
 * produto. Script `populate-source-image-url-froiz.mjs` vai carregar o
 * HTML da categoria em Cheerio-equivalent e passar pro extractor.
 *
 * Isolado em util pra:
 *   - Spec unit sem fetch real (HTML mock string).
 *   - Garantir paridade de extração com adapter em TypeScript.
 *   - Reaproveitar o regex de match entre nome do card e nome no DB.
 *
 * API:
 *   extractProductsFromHtml(html) → Array<{ name, imageUrl }>
 *   normalizeNameLight(name)      → string (lower · strip punct · 1 space)
 *
 * Normalização leve espelha `catalog-sync` match por normalized name sem
 * tocar no SQL · zero mutação externa.
 */

/**
 * Extrai pares (name, imageUrl) do HTML de categoria Froiz.
 *
 * Pattern Nuxt SSR observado 2026-12-03:
 *   <img src="https://froiz.com/cdn-cgi/imagedelivery/.../desktop"
 *        class="imageDetail" data-v-xxxx>
 *   ... </div></div></div> <div class="product-data" data-v-xxxx>
 *     <div class="name name-height" ...>
 *       <a href="#" class="name name-height" ...>
 *         Galleta Milka ChocoWafer leche 150 g
 *       </a>
 *     </div>
 *   ...
 *
 * Esta impl usa regex (não Cheerio) pra ficar dep-free e testável fora
 * do cesta-api. Estratégia:
 *   1. Localiza cada `<img ... class="imageDetail" ... src="URL">`.
 *   2. Busca texto do nome em até ~800 chars após o img, dentro do
 *      primeiro `<a ... class="name ... ">...</a>`.
 *
 * Fallback pros HTML mock mais simples (spec): continua suportando
 * `<div class="product"><img><h3.name>` legacy.
 */
export function extractProductsFromHtml(html) {
  if (typeof html !== 'string' || html.length === 0) return [];

  const results = [];
  const seen = new Set();

  // Pattern Froiz real (Nuxt SSR): img.imageDetail + nome em <a class="name"> depois.
  const imgDetailRe =
    /<img[^>]+src="([^"]+)"[^>]*class="[^"]*\bimageDetail\b[^"]*"[^>]*>([\s\S]{0,1200})/gi;
  let m;
  while ((m = imgDetailRe.exec(html)) !== null) {
    const src = m[1];
    const after = m[2];
    const nameMatch =
      /<a[^>]*class="[^"]*\bname\b[^"]*"[^>]*>([\s\S]*?)<\/a>/i.exec(after) ||
      /<(?:div|span)[^>]*class="[^"]*\bname\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|span)>/i.exec(after);
    if (!nameMatch) continue;
    const name = nameMatch[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const key = `${name}|${src}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({ name, imageUrl: src });
  }

  // Legacy pattern (spec mock): div.product/article.product.
  if (results.length === 0) {
    const productBlockRe =
      /<(?:div|article)[^>]*class="[^"]*\bproduct\b[^"]*"[^>]*>([\s\S]*?)<\/(?:div|article)>/gi;
    let p;
    while ((p = productBlockRe.exec(html)) !== null) {
      const block = p[1];
      const imgMatch = /<img[^>]+src="([^"]+)"/i.exec(block);
      const imageUrl = imgMatch ? imgMatch[1] : null;
      const nameMatch =
        /<h[23][^>]*class="[^"]*\bname\b[^"]*"[^>]*>([^<]+)<\/h[23]>/i.exec(block) ||
        /<(?:span|a)[^>]*class="[^"]*\bname\b[^"]*"[^>]*>([^<]+)<\/(?:span|a)>/i.exec(block) ||
        /<img[^>]+alt="([^"]+)"/i.exec(block);
      const name = nameMatch ? nameMatch[1].trim() : null;
      if (!name || !imageUrl) continue;
      results.push({ name, imageUrl });
    }
  }

  return results;
}

/**
 * Normalização leve pra match: lower · strip diacríticos · remove
 * pontuação · collapse whitespace. Match por este valor contra
 * `Product.normalizedName` do DB (campo auto-gerado em S116).
 */
export function normalizeNameLight(name) {
  if (typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[.,;:!?/\\()\[\]"'`’_®™]/g, ' ')
    .replace(/-+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * URL absoluta Froiz: adapter grava src como vem (relativo OR absoluto).
 * Normaliza prefixando com BASE quando não tem host.
 */
const FROIZ_BASE = 'https://supermercado.froiz.com';
export function normalizeFroizImageUrl(src) {
  if (typeof src !== 'string' || src.length === 0) return null;
  const trimmed = src.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (trimmed.startsWith('//')) return `https:${trimmed}`;
  if (trimmed.startsWith('/')) return `${FROIZ_BASE}${trimmed}`;
  return `${FROIZ_BASE}/${trimmed}`;
}
