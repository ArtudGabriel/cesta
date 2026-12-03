#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 261b (ADR 0068) — Froiz sourceImageUrl via sitemap + scraping.
 *
 * Adapter Froiz (ADR 0030 S221 · pattern sitemap+html-cards) extrai
 * img src do HTML da categoria. Diferente de Eroski (URL deterministic
 * `${ROOT}/images/${externalId}.jpg`), Froiz não tem padrão derivável
 * do externalId · precisa scrape real.
 *
 * Esse script:
 *   1. GET sitemap.xml do Froiz · parse <loc> URLs.
 *   2. Filtra categorias leaf (depth 3/4) · amostra top-N (sample flag).
 *   3. Pra cada categoria: fetchar HTML (polite · jitter) · extrair
 *      cards via `scripts/lib/froiz-image-extractor.mjs`.
 *   4. Match cada card.name normalizado contra Product.normalizedName
 *      do DB (supermarket=froiz, canonicalProductId NULL).
 *   5. Dry-run imprime tabela match-rate · --apply grava sourceImageUrl.
 *
 * Boss guards:
 *   - Migration ADITIVA (apenas UPDATE sourceImageUrl non-null).
 *   - Dry-run default · --apply opt-in.
 *   - --sample=N limita categorias (default 20 pra validar extractor).
 *   - Polite fetch jitter 500-1500ms por request (evita banir IP).
 *   - PITR Neon timestamp impresso.
 *
 * Uso:
 *   node scripts/populate-source-image-url-froiz.mjs             # dry 20
 *   node scripts/populate-source-image-url-froiz.mjs --sample=50
 *   node scripts/populate-source-image-url-froiz.mjs --apply
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  extractProductsFromHtml,
  normalizeNameLight,
  normalizeFroizImageUrl,
} from './lib/froiz-image-extractor.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require_ = createRequire(
  resolve(__dirname, '..', 'cesta-api', 'package.json'),
);
const { PrismaClient } = require_('@prisma/client');

const FROIZ_BASE = 'https://supermercado.froiz.com';
const SITEMAP_URL = `${FROIZ_BASE}/sitemap.xml`;
const USER_AGENT =
  'Mozilla/5.0 (compatible; CestaBot/1.0; +https://cesta-web.vercel.app/about)';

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

async function politeFetch(url) {
  const jitter = 500 + Math.floor(Math.random() * 1000);
  await new Promise((r) => setTimeout(r, jitter));
  const res = await fetch(url, {
    headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xml' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url}`);
  return res.text();
}

async function fetchSitemapCategories(limit) {
  console.log(`\n[1/4] GET ${SITEMAP_URL} ...`);
  const xml = await politeFetch(SITEMAP_URL);
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  console.log(`   total <loc>: ${locs.length}`);
  // leaf depth 3/4 — adapter pattern
  const leaves = locs.filter((url) => {
    const path = url.replace(FROIZ_BASE, '').replace(/^\/+/, '');
    const depth = path.split('/').filter(Boolean).length;
    return depth >= 3 && depth <= 4;
  });
  console.log(`   leaves depth 3/4: ${leaves.length}`);
  return leaves.slice(0, limit);
}

async function main() {
  const { apply, sample } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(72));
    console.log('Sprint 261b (ADR 0068) — populate sourceImageUrl Froiz via sitemap');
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
        `     WHERE source_image_url LIKE 'https://supermercado.froiz.com/%'`,
      );
      console.log(
        `       AND image_url IS NULL AND updated_at > '${nowUtc}';`,
      );
    }

    // Produtos Froiz sem sourceImageUrl + sem imageUrl (dead bucket).
    console.log('\n[2/4] Fetch Froiz candidates (sem sourceImageUrl + sem imageUrl)...');
    const rows = await prisma.$queryRawUnsafe(`
      SELECT p.id, p.name, p.normalized_name
      FROM products p
      JOIN product_prices pp ON pp.product_id = p.id
        AND pp.is_available = true AND pp.deleted_at IS NULL
      JOIN supermarkets s ON s.id = pp.supermarket_id AND s.slug = 'froiz'
      WHERE p.deleted_at IS NULL
        AND p.canonical_product_id IS NULL
        AND p.source_image_url IS NULL
        AND p.image_url IS NULL
      GROUP BY p.id, p.name, p.normalized_name
    `);
    console.log(`   Froiz dead: ${rows.length}`);
    const byNorm = new Map();
    for (const r of rows) {
      const key = normalizeNameLight(r.normalized_name ?? r.name);
      if (!key) continue;
      if (!byNorm.has(key)) byNorm.set(key, []);
      byNorm.get(key).push(r);
    }

    const categories = await fetchSitemapCategories(sample);
    console.log(`   amostra categorias: ${categories.length}`);

    console.log('\n[3/4] Scrape categorias + extract cards + match DB...');
    const matched = [];
    const mismatched = [];
    let totalCards = 0;
    for (const catUrl of categories) {
      let html;
      try {
        html = await politeFetch(catUrl);
      } catch (e) {
        console.log(`   [skip] ${catUrl} — ${e.message}`);
        continue;
      }
      const cards = extractProductsFromHtml(html);
      totalCards += cards.length;
      for (const card of cards) {
        const url = normalizeFroizImageUrl(card.imageUrl);
        if (!url) continue;
        const key = normalizeNameLight(card.name);
        const dbList = byNorm.get(key);
        if (!dbList || dbList.length === 0) {
          mismatched.push({ cardName: card.name, url });
          continue;
        }
        for (const p of dbList) {
          matched.push({
            id: p.id,
            name: p.name,
            cardName: card.name,
            url,
          });
        }
      }
    }
    console.log(`   cards extracted: ${totalCards}`);
    console.log(`   matched DB: ${matched.length}`);
    console.log(`   unmatched cards: ${mismatched.length}`);

    const sampleShow = Math.min(20, matched.length);
    console.log(`\nSample ${sampleShow}/${matched.length} matched (QA verifica URL):`);
    console.log('-'.repeat(72));
    for (const m of matched.slice(0, sampleShow)) {
      console.log(`  DB name:  "${m.name}"`);
      console.log(`  Card:     "${m.cardName}"`);
      console.log(`  Image:    ${m.url}`);
    }

    if (!apply) {
      console.log('\n--dry-run: nenhuma mudança gravada. Para aplicar: --apply');
      return;
    }

    console.log('\n[4/4] UPDATE Product.sourceImageUrl...');
    let updated = 0;
    for (const m of matched) {
      await prisma.product.update({
        where: { id: m.id },
        data: { sourceImageUrl: m.url },
      });
      updated += 1;
    }
    console.log(`\n✅ ${updated} produtos Froiz atualizados com sourceImageUrl.`);
    console.log('Depois: Boss triggera BackfillImagesService.scanAndBackfill(limit).');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('[populate-source-image-url-froiz] fatal:', e);
  process.exit(1);
});
