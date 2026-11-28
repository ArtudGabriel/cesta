#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 248b (Boss QA audit prod 2026-11-28 · #11 cross-market marca
 * nacional recall).
 *
 * Boss decisão: Milka / Coca-Cola / Coca-Cola Zero / Coca-Cola 330ml são
 * MESMO PRODUTO (marca nacional idêntica cross-super) e deveriam estar
 * linkados via `canonicalProductId` pelo `match-cluster.mjs` (S232/S234).
 * QA reportou que isso não acontece em prod — dia:16, mercadona:2, lidl:1
 * produtos existem mas nenhum cluster formou.
 *
 * Este script é **read-only**: nada escrito no DB. Puxa todos os produtos
 * ILIKE '%coca%' OR '%milka%' ativos canonicals, dumpa os campos de cada
 * um e, pra cada PAR cross-super, roda as mesmas fases do match-cluster
 * reportando em qual gate o par morre:
 *   - brand_match: `extractBrand(name)` igual em ambos lados?
 *   - size_match: `effectiveSize` (name OR DB pkg/unit) igual?
 *   - variant_match: `extractVariants(name)` set igual (Zero vs Original)?
 *   - token_jacc: `normalizeNameForMatch` + Jaccard >= 0.6?
 *
 * Output: tabela 1 linha por par com causa+valor. Cola em PR comment pra
 * Boss decidir patch.
 *
 * Uso: `node scripts/diagnose-coca-milka-cluster.mjs`.
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  extractBrand,
  effectiveSize,
  extractVariants,
  normalizeBrandForMatch,
  normalizeNameForMatch,
  sizeMatchEff,
  variantMatch,
} from './lib/brand-normalize.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require_ = createRequire(
  resolve(__dirname, '..', 'cesta-api', 'package.json'),
);
const { PrismaClient } = require_('@prisma/client');

const TOKEN_MIN = 0.6;

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, '..', 'cesta-api', '.env'), 'utf8');
  const m = raw.match(/^DATABASE_URL=(.+)$/m);
  if (m) return m[1].replace(/^"|"$/g, '').trim();
  throw new Error('DATABASE_URL not found');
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

// Sprint 248c: mirror match-cluster sizeMatchEff (unit + value + pack,
// OU multipack-total quando um lado tem pack=1).
function sizeEq(sa, sb) {
  if (!sa || !sb) return false;
  if (sa.unit !== sb.unit) return false;
  if (sa.value === sb.value && sa.pack === sb.pack) return true;
  if (sa.pack === 1 && sb.pack > 1 && sa.value === sb.value * sb.pack) return true;
  if (sb.pack === 1 && sa.pack > 1 && sb.value === sa.value * sa.pack) return true;
  return false;
}

async function fetchCocaMilka(prisma) {
  return prisma.$queryRawUnsafe(
    `
    SELECT p.id, p.name, p.brand, p.normalized_name, p.ean,
           p.package_size, p.package_unit, p.canonical_product_id,
           array_agg(DISTINCT s.slug) FILTER (WHERE s.slug IS NOT NULL) AS super_slugs
    FROM products p
    JOIN product_prices pp ON pp.product_id = p.id
      AND pp.is_available = true AND pp.deleted_at IS NULL
    JOIN supermarkets s ON s.id = pp.supermarket_id AND s.is_active = true
    WHERE p.deleted_at IS NULL
      AND (LOWER(p.name) ILIKE '%coca%' OR LOWER(p.name) ILIKE '%milka%')
    GROUP BY p.id, p.name, p.brand, p.normalized_name, p.ean,
             p.package_size, p.package_unit, p.canonical_product_id, p.created_at
    ORDER BY p.name ASC, p.id ASC
    `,
  );
}

function enrich(row) {
  const brand = row.brand ?? extractBrand(row.name);
  const size = effectiveSize(row.name, row.package_size, row.package_unit);
  const variants = extractVariants(row.name);
  const norm = normalizeNameForMatch(row.name, brand);
  return { ...row, brandEff: brand, sizeEff: size, variants, norm };
}

function analyzePair(a, b) {
  // Sprint 248c: compara brands normalizados (strip hyphen/space/accent).
  const nbA = normalizeBrandForMatch(a.brandEff);
  const nbB = normalizeBrandForMatch(b.brandEff);
  const brandEq = Boolean(nbA && nbB && nbA === nbB);
  const sizeOk = sizeEq(a.sizeEff, b.sizeEff);
  const variantOk = variantMatch(a.variants, b.variants);
  // Sprint 248c RC3: ambos norms vazios = Jaccard 1.0 (match idêntico
  // via brand+size+variant).
  const jacc = a.norm === '' && b.norm === '' ? 1.0 : tokenJaccard(a.norm, b.norm);
  const jaccOk = jacc >= TOKEN_MIN;
  const fails = [];
  if (!brandEq) {
    fails.push(`brand(a=${a.brandEff ?? '∅'}|b=${b.brandEff ?? '∅'})`);
  }
  if (!sizeOk) {
    const sa = a.sizeEff
      ? `${a.sizeEff.value}${a.sizeEff.unit}×${a.sizeEff.pack}`
      : '∅';
    const sb = b.sizeEff
      ? `${b.sizeEff.value}${b.sizeEff.unit}×${b.sizeEff.pack}`
      : '∅';
    fails.push(`size(a=${sa}|b=${sb})`);
  }
  if (!variantOk) {
    const va = [...a.variants].sort().join(',') || '∅';
    const vb = [...b.variants].sort().join(',') || '∅';
    fails.push(`variant(a=${va}|b=${vb})`);
  }
  if (!jaccOk) {
    fails.push(`jacc=${jacc.toFixed(2)}(a="${a.norm}"|b="${b.norm}")`);
  }
  return { fails, jacc };
}

function crossSuper(a, b) {
  const aSet = new Set(a.super_slugs ?? []);
  const bSet = new Set(b.super_slugs ?? []);
  for (const s of aSet) if (bSet.has(s)) return false;
  return (aSet.size > 0 && bSet.size > 0);
}

async function main() {
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(96));
    console.log('Sprint 248b (Boss 2026-11-28) — diagnose coca/milka cross-market cluster');
    console.log('='.repeat(96));
    console.log('Read-only. Nada é escrito no DB.\n');

    const rows = await fetchCocaMilka(prisma);
    console.log(`Produtos ILIKE '%coca%' OR '%milka%' ativos (canonicals + prices): ${rows.length}\n`);

    const enriched = rows.map(enrich);

    // Distribuição por supermercado
    console.log('=== DISTRIBUIÇÃO POR SUPERMERCADO ===');
    const perSuper = new Map();
    for (const r of enriched) {
      for (const s of r.super_slugs ?? []) {
        if (!perSuper.has(s)) perSuper.set(s, []);
        perSuper.get(s).push(r);
      }
    }
    for (const [s, members] of [...perSuper.entries()].sort()) {
      console.log(`  ${s}: ${members.length} produtos`);
    }

    // Dump campos
    console.log('\n=== DUMP COMPLETO ===');
    for (const r of enriched) {
      const szStr = r.sizeEff
        ? `${r.sizeEff.value}${r.sizeEff.unit}×${r.sizeEff.pack}`
        : '∅';
      const vars = [...r.variants].sort().join(',') || '∅';
      console.log(
        `  [${r.id.slice(0, 8)}] "${r.name}"`,
      );
      console.log(
        `    brand=${r.brandEff ?? '∅'} (db=${r.brand ?? '∅'}) pkg=${r.package_size}/${r.package_unit} sizeEff=${szStr} variants=${vars} canonical=${r.canonical_product_id ?? 'SELF'}`,
      );
      console.log(
        `    norm="${r.norm}" supers=${(r.super_slugs ?? []).join(',')}`,
      );
    }

    // Análise cross-super por par
    console.log('\n=== CROSS-SUPER PAIR ANALYSIS ===');
    const pairs = [];
    for (let i = 0; i < enriched.length; i += 1) {
      for (let j = i + 1; j < enriched.length; j += 1) {
        const a = enriched[i];
        const b = enriched[j];
        if (!crossSuper(a, b)) continue;
        pairs.push({ a, b, ...analyzePair(a, b) });
      }
    }
    console.log(`Pares cross-super candidatos: ${pairs.length}\n`);

    const passCount = pairs.filter((p) => p.fails.length === 0).length;
    const failByGate = new Map();
    for (const p of pairs) {
      for (const f of p.fails) {
        const key = f.split('(')[0];
        failByGate.set(key, (failByGate.get(key) ?? 0) + 1);
      }
    }

    console.log(`Pares que PASSARIAM todos gates: ${passCount}`);
    console.log(`Pares que FALHAM em pelo menos 1 gate: ${pairs.length - passCount}`);
    if (failByGate.size > 0) {
      console.log('\nHistograma de falhas por gate:');
      for (const [gate, n] of [...failByGate.entries()].sort((a, b) => b[1] - a[1])) {
        console.log(`  ${gate}: ${n} par(es)`);
      }
    }

    // Detalhe por par (até 50)
    console.log('\n=== DETALHE PAIRS (primeiros 50) ===');
    for (const p of pairs.slice(0, 50)) {
      const status = p.fails.length === 0 ? 'PASS' : `FAIL ${p.fails.join(' · ')}`;
      console.log(
        `  "${p.a.name.slice(0, 48)}" (${(p.a.super_slugs ?? []).join(',')}) × "${p.b.name.slice(0, 48)}" (${(p.b.super_slugs ?? []).join(',')})`,
      );
      console.log(`    → ${status}`);
    }

    // Reagrupamento: pares que passariam
    if (passCount > 0) {
      console.log('\n=== PAIRS que PASSARIAM TODOS GATES (match-cluster deveria linkar) ===');
      for (const p of pairs.filter((x) => x.fails.length === 0)) {
        console.log(`  "${p.a.name}" × "${p.b.name}" (jacc=${p.jacc.toFixed(2)})`);
      }
    }

    console.log('\nFim diagnose. Nada escrito no DB.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
