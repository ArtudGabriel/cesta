#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 245d (Boss 2026-11-28) — diagnose "ovos ZERO grupos" pós S245c apply.
 *
 * Read-only. Dumpa todo produto HUEVOS ativo em prod:
 *   - name / brand / packageSize / packageUnit / super_slugs
 *   - classifyTypeKey output (deve ser "huevos")
 *   - canonicalSize output (huevos usa HUEVO_CANONICAL_SIZE fixo em match-equivalent.mjs)
 *   - variantCanon output (qty + grade + cría)
 *   - equivalentGroupKey computada
 *
 * Em seguida agrupa por equivalentGroupKey, lista cada grupo com membros e
 * destaca os que têm 2+ supers distintos (que é o DoD Boss: ≥1 grupo 2+ supers).
 *
 * Padrão replica S245c leche Hacendado diagnostic no match-equivalent.mjs L254-L272.
 *
 * Uso:
 *   node scripts/diagnose-huevos-equivalente.mjs
 *   node scripts/diagnose-huevos-equivalente.mjs --raw     # inclui produtos
 *                                                           # fora do piloto
 *                                                           # (classifyTypeKey=null)
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import { extractBrand } from './lib/brand-normalize.mjs';
import {
  canonicalSize,
  classifyTypeKey,
  equivalentGroupKey,
  huevoQty,
  sizeCanon,
  variantCanon,
} from './lib/equivalent-types.mjs';

const HUEVO_QTY_WHOLESALE_THRESHOLD = 30;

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

// Replica literal do match-equivalent.mjs — ovos têm size canonical fixo pra
// não dividir bucket por packageSize ambíguo entre supers.
const HUEVO_CANONICAL_SIZE = { value: 1, unit: 'un', pack: 1 };

// Espelha STORE_PRIVATE_LABEL do match-equivalent.mjs para que o diagnose
// reporte as mesmas métricas que o pipeline de produção.
const STORE_PRIVATE_LABEL = {
  mercadona: 'Hacendado',
  dia: 'Dia',
  carrefour: 'Carrefour',
  alcampo: 'Alcampo',
  eroski: 'Eroski',
  froiz: 'Froiz',
  lidl: 'Milbona',
  aldi: 'Milsani',
};

function inferPrivateLabel(brand, typeKey, superSlugs) {
  if (brand) return brand;
  if (typeKey !== 'huevos') return null;
  if (!Array.isArray(superSlugs) || superSlugs.length !== 1) return null;
  return STORE_PRIVATE_LABEL[superSlugs[0]] ?? null;
}

async function fetchHuevos(prisma) {
  // Igual à query do match-equivalent.mjs (canonicals + price ativo) + ILIKE
  // name '%huev%' para capturar tudo que parece ser ovo em qualquer idioma
  // (huevos / huevo / "ous" … não — scope ES).
  return prisma.$queryRawUnsafe(
    `
    SELECT p.id, p.name, p.brand, p.package_size, p.package_unit,
           p.equivalent_group_id,
           array_agg(DISTINCT s.slug) FILTER (WHERE s.slug IS NOT NULL) AS super_slugs
    FROM products p
    JOIN product_prices pp ON pp.product_id = p.id
      AND pp.is_available = true AND pp.deleted_at IS NULL
    JOIN supermarkets s ON s.id = pp.supermarket_id AND s.is_active = true
    WHERE p.deleted_at IS NULL
      AND p.canonical_product_id IS NULL
      AND LOWER(p.name) ILIKE '%huev%'
    GROUP BY p.id, p.name, p.brand, p.package_size, p.package_unit,
             p.equivalent_group_id, p.created_at
    ORDER BY p.name ASC, p.id ASC
    `,
  );
}

function enrich(row) {
  const extractedBrand = row.brand ?? extractBrand(row.name);
  let typeKey = classifyTypeKey(row.name, extractedBrand);
  let dropReason = null;
  // Replica match-equivalent.mjs: ovos sem packageUnit=UNIT caem fora.
  if (typeKey === 'huevos' && row.package_unit) {
    const u = String(row.package_unit).toUpperCase();
    if (u !== 'UNIT') {
      typeKey = null;
      dropReason = 'non-unit-pack';
    }
  }
  // Sprint 245d-b: qty mandatory + wholesale (>30) drop pra huevos.
  let qty = null;
  if (typeKey === 'huevos') {
    qty = huevoQty(row.name, row.package_size, row.package_unit);
    if (qty == null) {
      typeKey = null;
      dropReason = 'no-qty';
    } else if (qty > HUEVO_QTY_WHOLESALE_THRESHOLD) {
      typeKey = null;
      dropReason = 'wholesale';
    }
  }
  const brand = inferPrivateLabel(extractedBrand, typeKey, row.super_slugs) ?? extractedBrand;
  // Huevos: canonical size fixo (qty vai pro variantKey).
  let size;
  if (typeKey === 'huevos') {
    size = HUEVO_CANONICAL_SIZE;
  } else {
    size = canonicalSize(row.name, row.package_size, row.package_unit);
  }
  const variantKey = typeKey
    ? variantCanon(row.name, typeKey, row.package_size, row.package_unit)
    : variantCanon(row.name);
  const groupKey = typeKey
    ? equivalentGroupKey(typeKey, size, row.name, row.package_size, row.package_unit)
    : null;
  return { ...row, brand, typeKey, size, variantKey, groupKey, qty, dropReason };
}

function pickVariantAxes(variantKey) {
  const tokens = variantKey ? variantKey.split(',').filter(Boolean) : [];
  // Sprint 245d-b: aceita grade mixed (huevo_ml / huevo_lxl) além das pure.
  const grade = tokens.find((t) => /^huevo_(xl|lxl|l|ml|m|s)$/.test(t)) ?? null;
  const qty = tokens.find((t) => /^huevo_qty_\d+$/.test(t)) ?? null;
  const cria = tokens.find((t) =>
    /^huevo_(camperos|ecologicos|suelo|jaula)$/.test(t),
  ) ?? null;
  return { grade, qty, cria, raw: tokens };
}

function histogram(items) {
  const m = new Map();
  for (const it of items) {
    const k = it ?? '∅';
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

async function main() {
  const raw = process.argv.includes('--raw');
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(96));
    console.log('Sprint 245d (Boss 2026-11-28) — diagnose huevos equivalente');
    console.log('='.repeat(96));
    console.log('Read-only. Nada é escrito no DB.\n');

    const rows = await fetchHuevos(prisma);
    console.log(`Produtos ILIKE '%huev%' ativos (canonicals + price): ${rows.length}\n`);

    const enriched = rows.map(enrich);
    const insidePilot = enriched.filter((r) => r.typeKey === 'huevos');
    const outsidePilot = enriched.filter((r) => r.typeKey !== 'huevos');

    const dropReasonHist = new Map();
    for (const r of outsidePilot) {
      const key = r.dropReason ?? 'other';
      dropReasonHist.set(key, (dropReasonHist.get(key) ?? 0) + 1);
    }

    console.log('=== PIPELINE FUNNEL ===');
    console.log(`  Total:                 ${enriched.length}`);
    console.log(`  Dentro do piloto:      ${insidePilot.length} (typeKey=huevos + qty ∈ (0, ${HUEVO_QTY_WHOLESALE_THRESHOLD}])`);
    console.log(`  FORA do piloto:        ${outsidePilot.length}`);
    for (const [reason, n] of [...dropReasonHist.entries()].sort((a, b) => b[1] - a[1])) {
      console.log(`    - ${reason}: ${n}`);
    }

    if (raw && outsidePilot.length > 0) {
      console.log('\n=== FORA DO PILOTO (--raw) ===');
      for (const r of outsidePilot) {
        console.log(
          `  [${r.dropReason ?? 'other'}] "${r.name}" [${r.brand ?? '∅'}] pkg=${r.package_size}/${r.package_unit} qty=${r.qty ?? '∅'} supers=${(r.super_slugs ?? []).join(',')}`,
        );
      }
    }

    // ────────────────────────────────────────────────────────────
    // Distribuição por supermercado
    // ────────────────────────────────────────────────────────────
    console.log('\n=== DISTRIBUIÇÃO POR SUPERMERCADO (dentro piloto) ===');
    const perSuper = new Map();
    for (const r of insidePilot) {
      for (const s of r.super_slugs ?? []) {
        if (!perSuper.has(s)) perSuper.set(s, []);
        perSuper.get(s).push(r);
      }
    }
    for (const [s, members] of [...perSuper.entries()].sort()) {
      console.log(`  ${s}: ${members.length} produtos`);
    }

    // ────────────────────────────────────────────────────────────
    // Dump completo (padrão leche S245c)
    // ────────────────────────────────────────────────────────────
    console.log('\n=== DUMP COMPLETO (dentro piloto · ordem por grupo) ===');
    const grouped = new Map();
    for (const r of insidePilot) {
      if (!grouped.has(r.groupKey)) grouped.set(r.groupKey, []);
      grouped.get(r.groupKey).push(r);
    }
    const groupsSorted = [...grouped.entries()].sort(
      (a, b) => b[1].length - a[1].length,
    );

    for (const [groupKey, members] of groupsSorted) {
      const supers = new Set();
      const brands = new Set();
      for (const m of members) {
        for (const s of m.super_slugs ?? []) supers.add(s);
        if (m.brand) brands.add(m.brand.toLowerCase());
      }
      const sampleAxes = pickVariantAxes(members[0].variantKey);
      console.log('-'.repeat(96));
      console.log(
        `[groupKey=${groupKey}] members=${members.length} supers=${supers.size}(${[...supers].join(',')}) brands=${brands.size}`,
      );
      console.log(
        `  axes: grade=${sampleAxes.grade ?? '∅'} qty=${sampleAxes.qty ?? '∅'} cria=${sampleAxes.cria ?? '∅'}`,
      );
      for (const m of members) {
        const axes = pickVariantAxes(m.variantKey);
        console.log(
          `  → "${m.name}" [${m.brand ?? '∅'}] pkg=${m.package_size}/${m.package_unit} supers=${(m.super_slugs ?? []).join(',')} grade=${axes.grade ?? '∅'} qty=${axes.qty ?? '∅'} cria=${axes.cria ?? '∅'} variant=${m.variantKey || '∅'}`,
        );
      }
    }

    // ────────────────────────────────────────────────────────────
    // Métricas DoD
    // ────────────────────────────────────────────────────────────
    console.log('\n=== MÉTRICAS DoD ===');
    const groupsGE2Members = groupsSorted.filter(([, v]) => v.length >= 2).length;
    const groupsGE2Supers = groupsSorted.filter(([, v]) => {
      const s = new Set();
      for (const m of v) for (const sl of m.super_slugs ?? []) s.add(sl);
      return s.size >= 2;
    }).length;
    const groupsGE2SupersGE2Brands = groupsSorted.filter(([, v]) => {
      const s = new Set();
      const b = new Set();
      for (const m of v) {
        for (const sl of m.super_slugs ?? []) s.add(sl);
        if (m.brand) b.add(m.brand.toLowerCase());
      }
      return s.size >= 2 && b.size >= 2;
    }).length;
    console.log(`  Grupos únicos:                        ${groupsSorted.length}`);
    console.log(`  Grupos com ≥2 members:                ${groupsGE2Members}`);
    console.log(`  Grupos com ≥2 supers distintos:       ${groupsGE2Supers}`);
    console.log(`  Grupos com ≥2 supers E ≥2 brands:     ${groupsGE2SupersGE2Brands}  ← alvo DoD Boss`);

    // ────────────────────────────────────────────────────────────
    // Histograms pra apontar root cause
    // ────────────────────────────────────────────────────────────
    console.log('\n=== HISTOGRAMS AXES (dentro piloto) ===');
    const grades = insidePilot.map((r) => pickVariantAxes(r.variantKey).grade);
    const qtys = insidePilot.map((r) => pickVariantAxes(r.variantKey).qty);
    const crias = insidePilot.map((r) => pickVariantAxes(r.variantKey).cria);
    console.log('  grade:'); for (const [k, n] of histogram(grades)) console.log(`    ${k}: ${n}`);
    console.log('  qty:');   for (const [k, n] of histogram(qtys))   console.log(`    ${k}: ${n}`);
    console.log('  cria:');  for (const [k, n] of histogram(crias))  console.log(`    ${k}: ${n}`);

    // ────────────────────────────────────────────────────────────
    // Cross-table grade × super (pra ver se o mesmo grade existe em 2+ supers
    // mas não bateu qty/cría)
    // ────────────────────────────────────────────────────────────
    console.log('\n=== CROSS-TABLE grade × super (dentro piloto) ===');
    const gradesSet = [...new Set(grades)].sort();
    const supersSet = [...new Set([...perSuper.keys()])].sort();
    const header = ['grade\\super', ...supersSet].join(' | ');
    console.log('  ' + header);
    for (const g of gradesSet) {
      const row = [g ?? '∅'];
      for (const s of supersSet) {
        const n = insidePilot.filter(
          (r) => (pickVariantAxes(r.variantKey).grade ?? null) === g
            && (r.super_slugs ?? []).includes(s),
        ).length;
        row.push(String(n));
      }
      console.log('  ' + row.join(' | '));
    }

    // ────────────────────────────────────────────────────────────
    // Pares cross-super com mesma grade mas groupKey diferente
    // (expõe variantKey axes que estão separando o que deveria agrupar)
    // ────────────────────────────────────────────────────────────
    console.log('\n=== DIAGNOSTIC: pares cross-super mesma grade+qty+cría mas groupKey distinta ===');
    let suspect = 0;
    for (let i = 0; i < insidePilot.length; i += 1) {
      for (let j = i + 1; j < insidePilot.length; j += 1) {
        const a = insidePilot[i];
        const b = insidePilot[j];
        const aSupers = new Set(a.super_slugs ?? []);
        const bSupers = new Set(b.super_slugs ?? []);
        const aOnly = [...aSupers].filter((s) => !bSupers.has(s));
        const bOnly = [...bSupers].filter((s) => !aSupers.has(s));
        if (aOnly.length === 0 && bOnly.length === 0) continue; // mesmo super
        const axA = pickVariantAxes(a.variantKey);
        const axB = pickVariantAxes(b.variantKey);
        if (axA.grade === axB.grade && axA.qty === axB.qty && axA.cria === axB.cria) {
          if (a.groupKey !== b.groupKey) {
            suspect += 1;
            if (suspect <= 30) {
              console.log(
                `  [axes iguais · groupKey ≠] "${a.name}" (${[...aSupers].join(',')}) vs "${b.name}" (${[...bSupers].join(',')})`,
              );
              console.log(
                `    A key=${a.groupKey}\n    B key=${b.groupKey}`,
              );
            }
          }
        }
      }
    }
    console.log(`  Pares suspeitos totais: ${suspect} (mostrando até 30)`);

    console.log('\nFim diagnose. Nada escrito no DB.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
