#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 249 (Boss 2026-11-28) — diagnose read-only das 5 categorias piloto
 * novas: arroz, pasta, azucar, yogur_natural, tomate_frito. Padrão idêntico
 * ao scripts/diagnose-huevos-equivalente.mjs (S245d), porém GENÉRICO porque
 * o classifier dessas cats ainda nem existe — o diagnose precisa rodar
 * ANTES pra ver o universo cru de produtos e desenhar os guards.
 *
 * Read-only. Nada é escrito no DB.
 *
 * Pipeline por categoria:
 *   1. ILIKE query sobre canonical products com price ativo.
 *   2. Dump: name / brand (DB ou extractBrand fallback) / packageSize /
 *      packageUnit / super_slugs.
 *   3. Histogram: supers, packageUnit, brand coverage, size value histogram.
 *   4. Amostra top-N nomes (ordem alfabética) com flag --raw pra dump total.
 *
 * Uso:
 *   node scripts/diagnose-s249-cats.mjs                       # todas 5 cats
 *   node scripts/diagnose-s249-cats.mjs --cat=arroz           # só 1 cat
 *   node scripts/diagnose-s249-cats.mjs --cat=arroz,pasta     # subset
 *   node scripts/diagnose-s249-cats.mjs --raw                 # dump total
 *   node scripts/diagnose-s249-cats.mjs --limit=50            # top-N amostra
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { extractBrand } from './lib/brand-normalize.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require_ = createRequire(
  resolve(__dirname, '..', 'cesta-api', 'package.json'),
);
const { PrismaClient } = require_('@prisma/client');

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, '..', 'cesta-api', '.env'), 'utf8');
  const m = raw.match(/^DATABASE_URL=(.+)$/m);
  if (m) return m[1].replace(/^"|"$/g, '').trim();
  throw new Error('DATABASE_URL not found');
}

function parseArgs() {
  const args = process.argv.slice(2);
  const getStr = (name, def) => {
    const prefix = `--${name}=`;
    const found = args.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : def;
  };
  const getInt = (name, def) => {
    const v = getStr(name, null);
    if (v == null) return def;
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : def;
  };
  const catsStr = getStr('cat', 'arroz,pasta,azucar,yogur,tomate');
  return {
    cats: catsStr.split(',').map((s) => s.trim()).filter(Boolean),
    raw: args.includes('--raw'),
    limit: getInt('limit', 80),
  };
}

// Head-noun exploratório por cat. Boss pediu: nome COMEÇA com termo
// (arroz / pasta / azucar / yogur / tomate). Mas diagnose é intencionalmente
// MAIS largo que o classifier futuro — queremos VER o universo cru antes de
// desenhar os guards. Por isso ILIKE prefixo-flexível + OR de sinônimos
// documentados (pasta: espaguetis/macarrones/fideos/tallarines/penne/etc).
//
// Regex head é só pra classificar "parece começar com cat" no dump; a query
// SQL usa ILIKE largo com OR.
const CAT_SPECS = {
  arroz: {
    ilike: ["LOWER(p.name) ILIKE 'arroz%'"],
    label: 'ARROZ',
  },
  pasta: {
    // Pasta italiana: pasta + nomes-tipo. Exclui "pasta de dientes",
    // "pasta queso" via drop no classifier (não no SQL — queremos ver).
    ilike: [
      "LOWER(p.name) ILIKE 'pasta%'",
      "LOWER(p.name) ILIKE 'espagueti%'",
      "LOWER(p.name) ILIKE 'espaguetis%'",
      "LOWER(p.name) ILIKE 'macarron%'",
      "LOWER(p.name) ILIKE 'macarrones%'",
      "LOWER(p.name) ILIKE 'fideos%'",
      "LOWER(p.name) ILIKE 'tallarin%'",
      "LOWER(p.name) ILIKE 'penne%'",
      "LOWER(p.name) ILIKE 'fusilli%'",
      "LOWER(p.name) ILIKE 'rigatoni%'",
      "LOWER(p.name) ILIKE 'spaghetti%'",
    ],
    label: 'PASTA',
  },
  azucar: {
    // UTF8: cobre com e sem acento. Spanish DB tipicamente preserva.
    ilike: [
      "LOWER(p.name) ILIKE 'azucar%'",
      "LOWER(p.name) ILIKE 'azúcar%'",
    ],
    label: 'AZUCAR',
  },
  yogur: {
    ilike: [
      "LOWER(p.name) ILIKE 'yogur%'",
      "LOWER(p.name) ILIKE 'yogurt%'",
    ],
    label: 'YOGUR',
  },
  tomate: {
    ilike: ["LOWER(p.name) ILIKE 'tomate%'"],
    label: 'TOMATE',
  },
};

async function fetchCat(prisma, cat) {
  const spec = CAT_SPECS[cat];
  if (!spec) throw new Error(`Cat desconhecida: ${cat}`);
  const where = spec.ilike.join(' OR ');
  const sql = `
    SELECT p.id, p.name, p.brand, p.package_size, p.package_unit,
           p.equivalent_group_id,
           array_agg(DISTINCT s.slug) FILTER (WHERE s.slug IS NOT NULL) AS super_slugs
    FROM products p
    JOIN product_prices pp ON pp.product_id = p.id
      AND pp.is_available = true AND pp.deleted_at IS NULL
    JOIN supermarkets s ON s.id = pp.supermarket_id AND s.is_active = true
    WHERE p.deleted_at IS NULL
      AND p.canonical_product_id IS NULL
      AND (${where})
    GROUP BY p.id, p.name, p.brand, p.package_size, p.package_unit,
             p.equivalent_group_id, p.created_at
    ORDER BY p.name ASC, p.id ASC
  `;
  return prisma.$queryRawUnsafe(sql);
}

function histogram(items) {
  const m = new Map();
  for (const it of items) {
    const k = it ?? '∅';
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

function printHistogram(label, items) {
  console.log(`  ${label}:`);
  for (const [k, n] of histogram(items)) {
    console.log(`    ${k}: ${n}`);
  }
}

async function runCat(prisma, cat, { raw, limit }) {
  const spec = CAT_SPECS[cat];
  console.log('='.repeat(96));
  console.log(`[${spec.label}] diagnose read-only · S249 Boss`);
  console.log('='.repeat(96));

  const rows = await fetchCat(prisma, cat);
  console.log(`Total produtos ILIKE: ${rows.length}\n`);

  if (rows.length === 0) {
    console.log('(zero produtos — categoria não presente em prod)');
    return;
  }

  const enriched = rows.map((r) => ({
    ...r,
    effBrand: r.brand ?? extractBrand(r.name) ?? null,
  }));

  // ────────────────────────────────────────────────
  // Distribuição por super
  // ────────────────────────────────────────────────
  console.log('=== DISTRIBUIÇÃO POR SUPERMERCADO ===');
  const perSuper = new Map();
  for (const r of enriched) {
    for (const s of r.super_slugs ?? []) {
      if (!perSuper.has(s)) perSuper.set(s, 0);
      perSuper.set(s, perSuper.get(s) + 1);
    }
  }
  for (const [s, n] of [...perSuper.entries()].sort((a, b) => b[1] - a[1])) {
    console.log(`  ${s}: ${n}`);
  }

  // ────────────────────────────────────────────────
  // Histograms
  // ────────────────────────────────────────────────
  console.log('\n=== HISTOGRAMS ===');
  printHistogram(
    'packageUnit',
    enriched.map((r) => (r.package_unit ? String(r.package_unit).toUpperCase() : null)),
  );
  printHistogram(
    'brand (DB ou extractBrand)',
    enriched.map((r) => r.effBrand),
  );
  printHistogram(
    'packageSize bucket',
    enriched.map((r) => {
      const v = r.package_size == null ? null : Number(r.package_size);
      if (v == null || !Number.isFinite(v)) return '∅';
      if (v <= 0.5) return '≤0.5';
      if (v <= 1) return '≤1';
      if (v <= 2) return '≤2';
      if (v <= 5) return '≤5';
      return '>5';
    }),
  );

  // ────────────────────────────────────────────────
  // Brand coverage (null %)
  // ────────────────────────────────────────────────
  const nullBrand = enriched.filter((r) => !r.effBrand).length;
  console.log(
    `\n  brand=null após extractBrand: ${nullBrand}/${enriched.length} (${((nullBrand / enriched.length) * 100).toFixed(1)}%)`,
  );

  // ────────────────────────────────────────────────
  // Amostra / dump
  // ────────────────────────────────────────────────
  const sampleSize = raw ? enriched.length : Math.min(limit, enriched.length);
  console.log(`\n=== ${raw ? 'DUMP COMPLETO' : `AMOSTRA top-${sampleSize}`} ===`);
  for (const r of enriched.slice(0, sampleSize)) {
    const pkg = `pkg=${r.package_size ?? '∅'}/${r.package_unit ?? '∅'}`;
    const supers = (r.super_slugs ?? []).join(',') || '∅';
    console.log(`  "${r.name}" [${r.effBrand ?? '∅'}] ${pkg} supers=${supers}`);
  }

  // ────────────────────────────────────────────────
  // Cross-super pairs potencial (brute: pares com brand distinta e supers
  // disjuntos — serve pra ver se há candidatos a grupo cross-super antes
  // do classifier existir).
  // ────────────────────────────────────────────────
  console.log('\n=== POTENCIAL CROSS-SUPER (brute: brand ≠ + supers disjuntos) ===');
  const supersIndex = new Map();
  for (const r of enriched) {
    for (const s of r.super_slugs ?? []) {
      if (!supersIndex.has(s)) supersIndex.set(s, []);
      supersIndex.get(s).push(r);
    }
  }
  const supers = [...supersIndex.keys()].sort();
  console.log(`  Supers com produtos: ${supers.length} (${supers.join(',')})`);
  console.log(`  (histogram mostra onde cat existe ou não — gaps = adapter sem produto)`);
}

async function main() {
  const { cats, raw, limit } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('\nSprint 249 (Boss 2026-11-28) — diagnose 5 cats piloto novo');
    console.log(`Cats: ${cats.join(', ')} · raw=${raw} · limit=${limit}\n`);
    for (const cat of cats) {
      await runCat(prisma, cat, { raw, limit });
      console.log('\n');
    }
    console.log('Fim diagnose. Nada escrito no DB.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
