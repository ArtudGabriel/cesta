#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 252 (ADR 0056) — audit identity collision read-only.
 *
 * Objetivo: dado o bug reescopo S252 (colisão `matchProduct` colapsa N
 * variantes com mesmo `brand + display_name` pro mesmo Product), contar
 * quantos Products no DB estão recebendo preços de >1 variante nativa
 * do adapter. Produz por supermercado + lista dos 30 piores grupos pro
 * PR body.
 *
 * Read-only · zero writes DB · fetches Mercadona live.
 *
 *   node scripts/audit-identity-collision.mjs           # Mercadona + output human
 *   node scripts/audit-identity-collision.mjs --json    # JSON (markdown table-ready)
 *
 * Nota de escopo: script audita Mercadona agora (onde Boss identificou
 * evidência e onde temos walker direto na API). DIA/LIDL/Aldi/Eroski/
 * Froiz podem ter o mesmo padrão em menor grau; ficam como follow-up
 * pós ADR aprovado (scripts/audit-identity-collision-<slug>.mjs ou flag
 * `--adapter <slug>`). Em todos os casos o fix (identidade por
 * externalId) é o mesmo — é o audit que precisa adapter-specific.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require_ = createRequire(
  resolve(__dirname, '..', 'cesta-api', 'package.json'),
);
const { PrismaClient } = require_('@prisma/client');

const BASE_URL = 'https://tienda.mercadona.es/api';
const WH = 'mad1';

function parseArgs() {
  return {
    json: process.argv.includes('--json'),
    verbose: process.argv.includes('--verbose'),
  };
}

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, '..', 'cesta-api', '.env'), 'utf8');
  const m = raw.match(/^DATABASE_URL=(.+)$/m);
  if (m) return m[1].replace(/^"|"$/g, '').trim();
  throw new Error('DATABASE_URL not found');
}

function slugifyName(text) {
  return (text ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url, attempt = 1) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; Cesta-audit/1.0; https://usecesta.es)',
        Accept: 'application/json',
        'Accept-Language': 'es-ES,es;q=0.9',
        Referer: 'https://tienda.mercadona.es/',
      },
    });
    if (!res.ok) {
      if (attempt < 3 && (res.status === 429 || res.status >= 500)) {
        await sleep(2000 * attempt);
        return fetchJson(url, attempt + 1);
      }
      return { ok: false, status: res.status };
    }
    return { ok: true, status: res.status, json: await res.json() };
  } catch (e) {
    return { ok: false, status: 0, error: String(e) };
  }
}

async function walkMercadonaProducts() {
  const rootRes = await fetchJson(
    `${BASE_URL}/v1_1/categories/?lang=es&wh=${WH}`,
  );
  if (!rootRes.ok) {
    throw new Error(`/v1_1/categories/ failed status=${rootRes.status}`);
  }
  const roots = rootRes.json?.results ?? [];
  const products = [];
  let catCount = 0;
  for (const root of roots) {
    const children = root.categories ?? [root];
    for (const sub of children) {
      await sleep(900);
      const catRes = await fetchJson(
        `${BASE_URL}/categories/${sub.id}/?lang=es&wh=${WH}`,
      );
      catCount += 1;
      if (!catRes.ok) continue;
      const walk = (node) => {
        if (!node) return;
        if (Array.isArray(node.products)) {
          for (const p of node.products) products.push(p);
        }
        if (Array.isArray(node.categories)) {
          for (const c of node.categories) walk(c);
        }
      };
      walk(catRes.json);
    }
  }
  // Dedup: um produto pode aparecer em categorias múltiplas (ex: refresco
  // em "Refresco de cola" e "Bebidas sin alcohol"). Mantém só primeira ocorrência.
  const seen = new Set();
  const dedup = [];
  for (const p of products) {
    const key = String(p.id);
    if (seen.has(key)) continue;
    seen.add(key);
    dedup.push(p);
  }
  return { products: dedup, catCount };
}

async function auditMercadona(prisma) {
  console.error('[audit-mercadona] walking live mad1 category tree…');
  const { products, catCount } = await walkMercadonaProducts();
  console.error(
    `[audit-mercadona] ${catCount} cats, ${products.length} raw products`,
  );

  const groups = new Map();
  for (const p of products) {
    const brand = p.brand ?? '';
    const name = p.display_name ?? '';
    const slug = slugifyName(`${brand} ${name}`);
    if (!slug) continue;
    const entry = groups.get(slug);
    if (entry) {
      entry.push(p);
    } else {
      groups.set(slug, [p]);
    }
  }

  const collisionSlugs = [...groups.entries()].filter(([, v]) => v.length >= 2);
  console.error(
    `[audit-mercadona] distinct slugs=${groups.size}; collision slugs (N>=2)=${collisionSlugs.length}`,
  );

  // Find DB Product rows for each colliding slug (that actually have a
  // Mercadona ProductPrice row — else collision is latent, not realized).
  const slugList = collisionSlugs.map(([slug]) => slug);
  const rows =
    slugList.length === 0
      ? []
      : await prisma.$queryRawUnsafe(
          `
          SELECT p.id, p.name, p.brand, p.normalized_name,
                 p.package_size::float AS package_size,
                 p.package_unit,
                 pp.current_price::float AS current_price,
                 pp.last_synced_at
          FROM products p
          JOIN product_prices pp ON pp.product_id = p.id
          JOIN supermarkets s ON s.id = pp.supermarket_id
          WHERE s.slug = 'mercadona'
            AND p.deleted_at IS NULL
            AND pp.deleted_at IS NULL
            AND p.normalized_name = ANY($1)
          `,
          slugList,
        );

  const byNormalized = new Map(rows.map((r) => [r.normalized_name, r]));

  const realized = collisionSlugs
    .map(([slug, variants]) => {
      const db = byNormalized.get(slug);
      if (!db) return null;
      const variantSummary = variants
        .map((v) => {
          const pi = v.price_instructions ?? {};
          return {
            id: v.id,
            size: pi.unit_size,
            size_format: pi.size_format,
            unit_price: pi.unit_price,
            is_pack: pi.is_pack,
          };
        })
        .sort((a, b) => Number(a.size ?? 0) - Number(b.size ?? 0));
      return {
        supermarket: 'mercadona',
        slug,
        db_name: db.name,
        db_brand: db.brand,
        db_package_size: db.package_size,
        db_package_unit: db.package_unit,
        db_current_price: db.current_price,
        db_last_synced: db.last_synced_at,
        variant_count: variants.length,
        variants: variantSummary,
      };
    })
    .filter(Boolean);

  realized.sort((a, b) => b.variant_count - a.variant_count);

  return {
    supermarket: 'mercadona',
    raw_products: products.length,
    distinct_slugs: groups.size,
    collision_slugs: collisionSlugs.length,
    realized_collisions: realized.length,
    worst: realized.slice(0, 30),
  };
}

function renderHuman(audit) {
  console.log('='.repeat(80));
  console.log('S252 audit — identity collision (read-only)');
  console.log('='.repeat(80));
  console.log(`Supermercado: ${audit.supermarket}`);
  console.log(`Raw products (live catálogo): ${audit.raw_products}`);
  console.log(`Distinct slugs (brand + display_name): ${audit.distinct_slugs}`);
  console.log(
    `Collision slugs (N variantes >= 2 no mesmo slug): ${audit.collision_slugs}`,
  );
  console.log(
    `Collision slugs ATIVOS no DB (Product com Mercadona price): ${audit.realized_collisions}`,
  );
  console.log('');
  console.log(`30 piores (variant_count DESC):`);
  for (const r of audit.worst) {
    console.log(
      `\n[N=${r.variant_count}] ${r.db_name} (brand: ${r.db_brand ?? '-'})` +
        `\n  DB: ${r.db_package_size} ${r.db_package_unit} @ €${r.db_current_price}  (last_sync ${r.db_last_synced?.toISOString?.() ?? r.db_last_synced})` +
        `\n  variantes live API:`,
    );
    for (const v of r.variants) {
      console.log(
        `    id=${v.id}  size=${v.size} ${v.size_format}  unit_price=${v.unit_price}  pack=${v.is_pack}`,
      );
    }
  }
  console.log('\n' + '='.repeat(80));
}

function renderJson(audit) {
  console.log(JSON.stringify(audit, null, 2));
}

async function main() {
  const { json, verbose } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();
  try {
    const audit = await auditMercadona(prisma);
    if (json) renderJson(audit);
    else renderHuman(audit);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
