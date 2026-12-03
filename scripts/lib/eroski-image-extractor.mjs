/**
 * Sprint 263b — Eroski image extractor isolado em util testável.
 *
 * Pattern igual ao `EroskiAdapter.extractFromCategory` (cesta-api adapter
 * S124+ · ADR 0029 · pattern sitemap+html-data-metrics): cada tile de
 * categoria tem `<a class="product-title-link" data-metrics="{...}">`
 * onde `data-metrics` é JSON ecommerce com `items[0].item_id` + `item_name`.
 * Script `populate-source-image-url-eroski.mjs` carrega o HTML da
 * categoria e passa pro extractor.
 *
 * Isolado em util pra:
 *   - Spec unit sem fetch real (HTML mock string).
 *   - Paridade de extração com adapter em TypeScript.
 *   - Reaproveitar regex de match entre nome do tile e nome no DB.
 *
 * API:
 *   extractTilesFromHtml(html)       → Array<{ externalId, name }>
 *   buildEroskiImageUrl(externalId)  → `${ROOT}/images/${externalId}.jpg`
 *   normalizeNameLight(name)         → string (lower · strip punct · 1 space)
 *
 * Match por `Product.normalizedName` do DB (campo auto-gerado em S116).
 */

const EROSKI_ROOT = 'https://supermercado.eroski.es';

function decodeHtmlEntities(str) {
  return str
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Extrai pares (externalId, name) do HTML de categoria Eroski.
 *
 * Pattern Eroski SSR 2026-11-27 (ADR 0029):
 *   <a class="product-title-link" href="..."
 *      data-metrics="{&quot;event&quot;:&quot;view_item_list&quot;,
 *                     &quot;ecommerce&quot;:{
 *                       &quot;items&quot;:[{
 *                         &quot;item_id&quot;:&quot;12345678&quot;,
 *                         &quot;item_name&quot;:&quot;Leche Eroski 1L&quot;
 *                       }]
 *                     }}">
 *
 * Esta impl usa regex (não Cheerio) pra ficar dep-free e testável fora
 * do cesta-api.
 */
export function extractTilesFromHtml(html) {
  if (typeof html !== 'string' || html.length === 0) return [];
  const results = [];
  const seen = new Set();
  const linkRe =
    /<a\b[^>]*class="[^"]*\bproduct-title-link\b[^"]*"[^>]*data-metrics="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = linkRe.exec(html)) !== null) {
    const raw = decodeHtmlEntities(m[1]);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    const item = parsed?.ecommerce?.items?.[0];
    if (!item) continue;
    const externalId = item.item_id != null ? String(item.item_id) : null;
    const name = typeof item.item_name === 'string' ? item.item_name.trim() : null;
    if (!externalId || !name) continue;
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    results.push({ externalId, name });
  }
  return results;
}

/**
 * URL deterministic Eroski: adapter grava `${ROOT}/images/${id}.jpg`.
 * ADR 0029 S124 · imageUrl sempre derivado do externalId.
 */
export function buildEroskiImageUrl(externalId) {
  if (typeof externalId !== 'string') return null;
  const trimmed = externalId.trim();
  if (trimmed.length === 0) return null;
  return `${EROSKI_ROOT}/images/${encodeURIComponent(trimmed)}.jpg`;
}

/**
 * Normalização leve pra match: lower · strip diacríticos · remove
 * pontuação · collapse whitespace. Igual à de froiz-image-extractor.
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
