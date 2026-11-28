#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 252 (ADR 0056) — diagnostic read-only Mercadona price_instructions.
 *
 * Boss evidência prod (2026-11-28, pós gate 4 S249):
 *   Coca-Cola 4L         → DB current_price = 0.99   (pack ≈ 4.36€ no DIA)
 *   Coca-Cola zero 3.96L → DB current_price = 1.60   (pack ≈ 11.64€ no DIA)
 *   Leche Hacendado 6L   → DB current_price = 1.15   (pack 6 brick ≠ 1.15)
 *   Agua Bezoya 9L       → DB current_price = 0.75   (pack ≈ 4€ no Froiz)
 *   Aceite VE 3L         → DB current_price = 17.50  (pack CORRETO)
 *
 * Hipótese: adapter está lendo `price_instructions.unit_price` que pra
 * packs multi-un bebida/leite/agua Mercadona retorna preço POR LITRO
 * (bulk) em vez do preço do pack vendido.
 *
 * Script estratégia: walk completo do category tree Mercadona (patrón do
 * adapter S217), build name→product map, lookup de 10 nomes alvo,
 * dump raw `price_instructions` + DB current_price lado a lado.
 *
 * Read-only. Zero writes DB. Fetches Mercadona live (politeFetch com
 * jitter via adapter não disponível em .mjs; usa node fetch + sleep 1s).
 *
 *   node scripts/diagnose-mercadona-price-bulk.mjs
 *   node scripts/diagnose-mercadona-price-bulk.mjs --verbose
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

// Padrões ILIKE DB (BUG = Boss evidência, BASELINE = controle).
const TARGETS = [
  { label: 'BUG_SUSPECT', pattern: 'Refresco Coca-Cola%' },
  { label: 'BUG_SUSPECT', pattern: 'Coca-Cola zero%' },
  { label: 'BUG_SUSPECT', pattern: 'Leche entera%Hacendado%' },
  { label: 'BUG_SUSPECT', pattern: 'Agua mineral Bezoya%' },
  { label: 'BUG_SUSPECT', pattern: 'Aceite de oliva virgen extra Hacendado%' },
  { label: 'BASELINE', pattern: 'Pan%Hacendado%' },
  { label: 'BASELINE', pattern: 'Yogur natural%' },
  { label: 'BASELINE', pattern: 'Huevos%' },
  { label: 'BASELINE', pattern: 'Tomate frito%' },
  { label: 'BASELINE', pattern: 'Arroz largo%' },
];

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, '..', 'cesta-api', '.env'), 'utf8');
  const m = raw.match(/^DATABASE_URL=(.+)$/m);
  if (m) return m[1].replace(/^"|"$/g, '').trim();
  throw new Error('DATABASE_URL not found');
}

function parseArgs() {
  return {
    verbose: process.argv.includes('--verbose'),
    noApi: process.argv.includes('--no-api'),
  };
}

async function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function fetchJson(url, attempt = 1) {
  try {
    const res = await fetch(url, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; Cesta-diagnose/1.0; https://usecesta.es)',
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

async function walkMercadonaProducts(verbose) {
  const rootRes = await fetchJson(
    `${BASE_URL}/v1_1/categories/?lang=es&wh=${WH}`,
  );
  if (!rootRes.ok) {
    console.error(`FAIL: /v1_1/categories/ status=${rootRes.status}`);
    return [];
  }
  const roots = rootRes.json?.results ?? [];
  console.log(`Root categories: ${roots.length}`);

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
      if (!catRes.ok) {
        if (verbose) console.log(`  cat ${sub.id} ${sub.name} → ${catRes.status}`);
        continue;
      }
      // DFS products
      const walk = (node) => {
        if (!node) return;
        if (Array.isArray(node.products)) {
          for (const p of node.products) {
            products.push({ ...p, _cat: sub.name });
          }
        }
        if (Array.isArray(node.categories)) {
          for (const c of node.categories) walk(c);
        }
      };
      walk(catRes.json);
      if (verbose && catCount % 10 === 0) {
        console.log(`  … ${catCount} cats, ${products.length} products`);
      }
    }
  }
  console.log(`Walked ${catCount} categories, collected ${products.length} products`);
  return products;
}

async function pickDbRow(prisma, pattern) {
  const rows = await prisma.$queryRawUnsafe(
    `
    SELECT p.id, p.name, p.brand, p.package_size, p.package_unit,
           pp.current_price, pp.updated_at AS price_updated_at
    FROM products p
    JOIN product_prices pp ON pp.product_id = p.id
    JOIN supermarkets s ON s.id = pp.supermarket_id
    WHERE s.slug = 'mercadona'
      AND p.deleted_at IS NULL
      AND pp.deleted_at IS NULL
      AND p.name ILIKE $1
    ORDER BY p.name
    LIMIT 1
    `,
    pattern,
  );
  return rows[0] ?? null;
}

function findApiMatch(apiProducts, dbName) {
  if (!dbName) return null;
  const norm = (s) => (s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const target = norm(dbName);
  // Exact normalized match first
  let exact = apiProducts.find((p) => norm(p.display_name) === target);
  if (exact) return exact;
  // Prefix match (DB might have truncated/extra tokens)
  const firstThree = target.split(/\s+/).slice(0, 4).join(' ');
  return apiProducts.find((p) => norm(p.display_name).startsWith(firstThree)) ?? null;
}

async function main() {
  const { verbose, noApi } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(80));
    console.log('Sprint 252 — diagnose Mercadona price_instructions (read-only)');
    console.log('='.repeat(80));
    console.log(`DB: ${process.env.DATABASE_URL.replace(/:[^:@/]+@/, ':***@')}`);
    console.log('');

    const apiProducts = noApi ? [] : await walkMercadonaProducts(verbose);
    console.log('');

    const results = [];
    for (const { label, pattern } of TARGETS) {
      const db = await pickDbRow(prisma, pattern);
      if (!db) {
        console.log(`[${label}] ${pattern} — SEM MATCH no DB`);
        continue;
      }
      const api = findApiMatch(apiProducts, db.name);
      if (!api) {
        console.log(
          `[${label}] ${db.name} (DB €${db.current_price}) — SEM MATCH na API`,
        );
        continue;
      }
      const instr = api.price_instructions ?? {};
      const row = {
        label,
        db_name: db.name,
        api_name: api.display_name,
        api_id: api.id,
        db_current_price: Number(db.current_price),
        db_package_size: Number(db.package_size),
        db_package_unit: db.package_unit,
        api_unit_price: instr.unit_price ?? null,
        api_bulk_price: instr.bulk_price ?? null,
        api_unit_size: instr.unit_size ?? null,
        api_size_format: instr.size_format ?? null,
        api_reference_format: instr.reference_format ?? null,
        api_reference_price: instr.reference_price ?? null,
        api_total_units: instr.total_units ?? null,
        api_packaging: api.packaging ?? null,
      };
      results.push(row);
    }

    console.log('='.repeat(80));
    console.log('Tabela comparativa');
    console.log('='.repeat(80));
    for (const r of results) {
      const diff =
        r.api_unit_price != null && Math.abs(Number(r.api_unit_price) - r.db_current_price) < 0.005
          ? 'DB==API.unit_price'
          : r.api_bulk_price != null && Math.abs(parseFloat(r.api_bulk_price) - r.db_current_price) < 0.005
            ? 'DB==API.bulk_price (!!!)'
            : 'other';
      console.log(
        `\n[${r.label}] ${r.db_name}` +
          `\n  DB:  €${r.db_current_price}  ${r.db_package_size} ${r.db_package_unit}` +
          `\n  API id=${r.api_id}  name="${r.api_name}"` +
          `\n       unit_price=${r.api_unit_price}  bulk_price=${r.api_bulk_price}` +
          `  unit_size=${r.api_unit_size}  total_units=${r.api_total_units ?? '-'}` +
          `\n       size_format=${JSON.stringify(r.api_size_format)}` +
          `  reference=${JSON.stringify(r.api_reference_format)} @ ${r.api_reference_price ?? '-'}` +
          `\n       packaging=${JSON.stringify(r.api_packaging)}` +
          `\n  → ${diff}`,
      );
    }

    console.log('\n' + '='.repeat(80));
    console.log('Conclusão');
    console.log('='.repeat(80));
    const bugCount = results.filter((r) =>
      r.api_bulk_price != null &&
      Math.abs(parseFloat(r.api_bulk_price) - r.db_current_price) < 0.005,
    ).length;
    console.log(
      `Bugs confirmados (DB.current_price == API.bulk_price): ${bugCount} / ${results.length}`,
    );
    const correctCount = results.filter((r) =>
      r.api_unit_price != null &&
      Math.abs(Number(r.api_unit_price) - r.db_current_price) < 0.005,
    ).length;
    console.log(
      `Corretos (DB.current_price == API.unit_price): ${correctCount} / ${results.length}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
