#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 263b — Eroski sourceImageUrl via sitemap + data-metrics scrape.
 *
 * Contexto: S261 (ADR 0067) landed um skeleton deterministic baseado em
 * `ProductPrice.external_id` (S252 ADR 0056). Em prod 2026-12-03 audit
 * mostra 746/746 Eroski sem external_id em product_prices · deterministic
 * path não cobre nenhum. S263b substitui o skeleton por scrape live do
 * sitemap + extração de data-metrics (adapter pattern S124 ADR 0029) +
 * match por normalizedName · depois constrói URL deterministic
 * `${ROOT}/images/${item_id}.jpg` conforme adapter.
 *
 * Pattern Eroski:
 *   1. GET sitemap.xml via bareFetch (UA + Accept apenas) · CDN Eroski
 *      filtra XHR-like headers em IPs datacenter.
 *   2. Filter leaves `>= MIN_CATEGORY_SEGMENTS` depth (adapter default 3).
 *   3. Sample N leaves (flag --sample=N · default 20 pra validar extractor).
 *   4. politeFetch HTML de cada categoria (1-3s jitter · UA rotation) ·
 *      extrai tiles via `.product-title-link[data-metrics]` → `{externalId, name}`.
 *   5. Match normalizeNameLight(tile.name) contra `Product.normalizedName`
 *      dos produtos Eroski candidatos (sem sourceImageUrl + sem imageUrl +
 *      canonicalProductId NULL).
 *   6. Constrói `imageUrl = ${ROOT}/images/${externalId}.jpg`.
 *   7. Dry-run imprime sample 20 matches · --apply grava sourceImageUrl.
 *
 * Boss guards:
 *   - Migration ADITIVA (apenas UPDATE sourceImageUrl non-null).
 *   - Dry-run default · --apply opt-in.
 *   - Polite fetch jitter 1000-3000ms (mesmo do adapter · evita banir IP).
 *   - PITR Neon timestamp impresso no --apply.
 *   - Idempotente: só preenche WHERE source_image_url IS NULL.
 *
 * Uso:
 *   node scripts/populate-source-image-url-eroski.mjs             # dry 20 cats
 *   node scripts/populate-source-image-url-eroski.mjs --sample=50
 *   node scripts/populate-source-image-url-eroski.mjs --sample=300 --apply
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  extractTilesFromHtml,
  buildEroskiImageUrl,
  normalizeNameLight,
} from './lib/eroski-image-extractor.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require_ = createRequire(
  resolve(__dirname, '..', 'cesta-api', 'package.json'),
);
const { PrismaClient } = require_('@prisma/client');

const EROSKI_ROOT = 'https://supermercado.eroski.es';
const SITEMAP_URL = `${EROSKI_ROOT}/sitemap.xml`;
const CATEGORY_PATH_PREFIX = '/es/supermercado/';
const MIN_CATEGORY_SEGMENTS = 3;
const UA =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = resolve(__dirname, '..', 'cesta-api', '.env');
  const raw = readFileSync(envPath, 'utf8');
  const match = raw.match(/^DATABASE_URL=(.+)$/m);
  if (match) return match[1].replace(/^"|"$/g, '').trim();
  throw new Error('DATABASE_URL not found');
}

function parseArgs() {
  const args = process.argv.slice(2);
  const getInt = (name, def) => {
    const prefix = `--${name}=`;
    const found = args.find((a) => a.startsWith(prefix));
    if (!found) return def;
    const n = Number.parseInt(found.slice(prefix.length), 10);
    return Number.isFinite(n) && n > 0 ? n : def;
  };
  return {
    apply: args.includes('--apply'),
    sample: getInt('sample', 20),
  };
}

async function bareFetch(url, accept) {
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: accept,
      'Accept-Language': 'es-ES,es;q=0.9',
    },
  });
  if (!res.ok) {
    console.log(`   [bareFetch ${res.status}] ${url}`);
    return null;
  }
  return res.text();
}

async function politeFetch(url) {
  const jitter = 1000 + Math.floor(Math.random() * 2000);
  await new Promise((r) => setTimeout(r, jitter));
  const res = await fetch(url, {
    headers: {
      'User-Agent': UA,
      Accept: 'text/html,application/xhtml+xml',
      'Accept-Language': 'es-ES,es;q=0.9',
      Referer: EROSKI_ROOT + '/',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.text();
}

async function fetchSitemapCategories(limit) {
  console.log(`\n[1/4] GET ${SITEMAP_URL} ...`);
  let xml = await bareFetch(SITEMAP_URL, 'application/xml, text/xml');
  if (!xml || !xml.includes('<loc>')) {
    console.log('   sitemap.xml inválido · tentando robots.txt fallback');
    const robots = await bareFetch(`${EROSKI_ROOT}/robots.txt`, 'text/plain');
    if (robots) {
      const m = robots.match(/^Sitemap:\s*(\S+)/im);
      if (m && m[1] !== SITEMAP_URL) {
        console.log(`   fallback sitemap: ${m[1]}`);
        xml = await bareFetch(m[1], 'application/xml, text/xml');
      }
    }
  }
  if (!xml) throw new Error('Eroski sitemap null após fallback');
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  console.log(`   total <loc>: ${locs.length}`);
  const leaves = locs.filter((u) => {
    if (!u.includes(CATEGORY_PATH_PREFIX)) return false;
    const tail = u.split(CATEGORY_PATH_PREFIX)[1] || '';
    const segments = tail.split('/').filter(Boolean);
    return segments.length >= MIN_CATEGORY_SEGMENTS;
  });
  console.log(`   leaves depth >=${MIN_CATEGORY_SEGMENTS}: ${leaves.length}`);
  return leaves.slice(0, limit);
}

async function main() {
  const { apply, sample } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(72));
    console.log('Sprint 263b — populate sourceImageUrl Eroski via sitemap + data-metrics');
    console.log('='.repeat(72));
    console.log(`Mode: ${apply ? 'APPLY' : 'DRY-RUN'}  ·  Sample categorias: ${sample}`);
    if (apply) {
      const nowUtc = new Date().toISOString();
      console.log('\n⚠️  Boss guard: snapshot Neon ANTES de continuar.');
      console.log(`   PITR timestamp (cole no PR): ${nowUtc}`);
      console.log(
        `   Rollback SQL: UPDATE products SET source_image_url = NULL`,
      );
      console.log(
        `     WHERE source_image_url LIKE 'https://supermercado.eroski.es/images/%'`,
      );
      console.log(
        `       AND image_url IS NULL AND updated_at > '${nowUtc}';`,
      );
    }

    console.log(
      '\n[2/4] Fetch Eroski candidates (sem sourceImageUrl + sem imageUrl)...',
    );
    const rows = await prisma.$queryRawUnsafe(`
      SELECT p.id, p.name, p.normalized_name
      FROM products p
      JOIN product_prices pp ON pp.product_id = p.id
        AND pp.is_available = true AND pp.deleted_at IS NULL
      JOIN supermarkets s ON s.id = pp.supermarket_id AND s.slug = 'eroski'
      WHERE p.deleted_at IS NULL
        AND p.canonical_product_id IS NULL
        AND p.source_image_url IS NULL
        AND p.image_url IS NULL
      GROUP BY p.id, p.name, p.normalized_name
    `);
    console.log(`   Eroski dead candidates: ${rows.length}`);

    const byNorm = new Map();
    for (const r of rows) {
      const key = normalizeNameLight(r.normalized_name ?? r.name);
      if (!key) continue;
      if (!byNorm.has(key)) byNorm.set(key, []);
      byNorm.get(key).push(r);
    }

    const categories = await fetchSitemapCategories(sample);
    console.log(`   amostra categorias usadas: ${categories.length}`);

    console.log('\n[3/4] Scrape categorias + extract tiles + match DB...');
    const matched = [];
    const mismatched = [];
    let totalTiles = 0;
    let fetchFail = 0;
    for (const catUrl of categories) {
      let html;
      try {
        html = await politeFetch(catUrl);
      } catch (e) {
        fetchFail += 1;
        console.log(`   [skip] ${catUrl} — ${e.message}`);
        continue;
      }
      const tiles = extractTilesFromHtml(html);
      totalTiles += tiles.length;
      for (const tile of tiles) {
        const url = buildEroskiImageUrl(tile.externalId);
        if (!url) continue;
        const key = normalizeNameLight(tile.name);
        const dbList = byNorm.get(key);
        if (!dbList || dbList.length === 0) {
          mismatched.push({ tileName: tile.name, url });
          continue;
        }
        for (const p of dbList) {
          matched.push({
            id: p.id,
            dbName: p.name,
            tileName: tile.name,
            externalId: tile.externalId,
            url,
          });
        }
      }
    }
    console.log(`   tiles extracted: ${totalTiles}`);
    console.log(`   fetch fail: ${fetchFail}/${categories.length}`);
    console.log(`   matched DB: ${matched.length}`);
    console.log(`   unmatched tiles: ${mismatched.length}`);

    const sampleShow = Math.min(20, matched.length);
    console.log(`\nSample ${sampleShow}/${matched.length} matched (QA verifica URL):`);
    console.log('-'.repeat(72));
    for (const m of matched.slice(0, sampleShow)) {
      console.log(`  DB name:  "${m.dbName}"`);
      console.log(`  Tile:     "${m.tileName}" (externalId=${m.externalId})`);
      console.log(`  Image:    ${m.url}`);
    }

    if (!apply) {
      console.log('\n--dry-run: nenhuma mudança gravada. Para aplicar: --apply');
      return;
    }

    console.log('\n[4/4] UPDATE Product.sourceImageUrl...');
    let updated = 0;
    const seenIds = new Set();
    for (const m of matched) {
      if (seenIds.has(m.id)) continue;
      seenIds.add(m.id);
      await prisma.product.update({
        where: { id: m.id },
        data: { sourceImageUrl: m.url },
      });
      updated += 1;
    }
    console.log(`\n✅ ${updated} produtos Eroski atualizados com sourceImageUrl.`);
    console.log('Depois: Dev triggera workflow backfill-images.yml pra baixar+R2 upload.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('[populate-source-image-url-eroski] fatal:', e);
  process.exit(1);
});
