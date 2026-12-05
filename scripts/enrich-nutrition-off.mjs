#!/usr/bin/env node
/**
 * Sprint 273 (D11 ADR 0088) — enriquecimento nutricional via Open Food Facts.
 * Sprint 274 (ADR 0090) — drenagem prod + coverage per-super.
 * Sprint 277 (ADR 0094) — OFF name-search STRICT fallback pro EAN gap.
 *
 * Uso:
 *   node scripts/enrich-nutrition-off.mjs                        # dry-run EAN limit=200
 *   node scripts/enrich-nutrition-off.mjs --limit=50             # dry-run EAN limit=50
 *   node scripts/enrich-nutrition-off.mjs --apply                # grava EAN path (Dev autoriz.)
 *   node scripts/enrich-nutrition-off.mjs --coverage             # só snapshot, zero fetch
 *   node scripts/enrich-nutrition-off.mjs --name-search          # dry-run name-search sample=30
 *   node scripts/enrich-nutrition-off.mjs --name-search --apply  # grava name-search (Boss OK)
 *
 * Padrão [[feedback-image-enrichment-no-ok]]: EAN-path enriquecimento
 * nutricional entra na mesma categoria de fotos — Dev roda --apply sem OK.
 *
 * EXCEÇÃO Sprint 277 (ADR 0094): `--name-search --apply` REQUER OK Boss.
 * STRICT match reduz risco, mas dado saúde errado é pior que vazio.
 * Boss confere sample dry-run antes de autorizar apply.
 *
 * Coverage snapshot (S274): inclui `perSuper[]` com totalCanonicalActive,
 * withNutrition, pct por supermarket. Produto conta em cada super onde
 * tem price disponível (não deduplicado entre supers).
 *
 * Script conecta direto no Prisma Client; não precisa server rodando.
 */

// S274: usa createRequire pra resolver @prisma/client via cesta-api/node_modules
// (padrão herdado dos scripts audit-* — repo root não tem node_modules).
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require_ = createRequire(
  resolve(__dirname, '..', 'cesta-api', 'package.json'),
);
const { PrismaClient } = require_('@prisma/client');

const OFF_BASE = 'https://world.openfoodfacts.org/api/v2/product';
const OFF_SEARCH_BASE = 'https://world.openfoodfacts.org/cgi/search.pl';
const OFF_TIMEOUT_MS = 10_000;
const MIN_JITTER_MS = 500;
const MAX_JITTER_MS = 1500;
const IDENTIFIED_UA = 'Cesta/1.0 (contact: dev@usecesta.es) OFF-nutrition-enrich';
// S277 (ADR 0094): STRICT match helpers inlined (script standalone sem
// transpile · unit testados via cesta-api/src/modules/catalog-sync/utils/
// off-name-search.spec.ts).
const STOPWORDS = new Set([
  'de', 'del', 'la', 'las', 'el', 'los', 'y', 'o', 'con', 'sin', 'para',
  'por', 'pack', 'marca', 'ml', 'g', 'kg', 'l',
]);

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function randomInt(min, max) {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function offNumber(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function mapOffToNutrition(nutriments) {
  if (!nutriments) return null;
  const mapped = {
    calories: offNumber(nutriments['energy-kcal_100g']),
    protein: offNumber(nutriments.proteins_100g),
    carbs: offNumber(nutriments.carbohydrates_100g),
    sugar: offNumber(nutriments.sugars_100g),
    fat: offNumber(nutriments.fat_100g),
    saturatedFat: offNumber(nutriments['saturated-fat_100g']),
    fiber: offNumber(nutriments.fiber_100g),
    salt: offNumber(nutriments.salt_100g),
  };
  const hasAny = Object.values(mapped).some((v) => v != null);
  return hasAny ? mapped : null;
}

async function fetchOffByEan(ean) {
  const url = `${OFF_BASE}/${encodeURIComponent(ean)}.json`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': IDENTIFIED_UA, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const body = await res.json();
    if (body.status !== 1 || !body.product) return null;
    return body.product;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function coverageSnapshot(prisma) {
  const baseFilter = {
    deletedAt: null,
    canonicalProductId: null,
    prices: { some: { isAvailable: true, deletedAt: null } },
  };
  const [total, withNutrition, withEan, withNutritionAndEan] =
    await Promise.all([
      prisma.product.count({ where: baseFilter }),
      prisma.product.count({
        where: { ...baseFilter, calories: { not: null } },
      }),
      prisma.product.count({ where: { ...baseFilter, ean: { not: null } } }),
      prisma.product.count({
        where: {
          ...baseFilter,
          ean: { not: null },
          calories: { not: null },
        },
      }),
    ]);
  const pct = total > 0 ? (withNutrition / total) * 100 : 0;
  const pctOfEan = withEan > 0 ? (withNutritionAndEan / withEan) * 100 : 0;

  // Sprint 274: per-supermarket breakdown. Mesmo filtro base (canonical
  // ativo), mas conta via join ProductPrice → Supermarket. Produto conta
  // em cada super onde tem price disponível (deduplicado por product+super).
  // Supermarket model não tem deletedAt/isActive no Prisma Client
  // (schema sem soft-delete nem flag). Super "inativo" é detectado via zero
  // prices disponíveis — contagem per-super naturalmente retorna 0.
  const supers = await prisma.supermarket.findMany({
    select: { id: true, slug: true, name: true },
    orderBy: { slug: 'asc' },
  });
  const perSuper = [];
  for (const s of supers) {
    const supFilter = {
      ...baseFilter,
      prices: {
        some: {
          supermarketId: s.id,
          isAvailable: true,
          deletedAt: null,
        },
      },
    };
    const [sTotal, sWithNutrition, sWithEan] = await Promise.all([
      prisma.product.count({ where: supFilter }),
      prisma.product.count({
        where: { ...supFilter, calories: { not: null } },
      }),
      prisma.product.count({
        where: { ...supFilter, ean: { not: null } },
      }),
    ]);
    perSuper.push({
      slug: s.slug,
      name: s.name,
      total: sTotal,
      withNutrition: sWithNutrition,
      withEan: sWithEan,
      pct: sTotal > 0 ? Number(((sWithNutrition / sTotal) * 100).toFixed(2)) : 0,
      pctOfEan:
        sWithEan > 0
          ? Number(
              (
                (await prisma.product.count({
                  where: {
                    ...supFilter,
                    ean: { not: null },
                    calories: { not: null },
                  },
                }) /
                  sWithEan) *
                100
              ).toFixed(2),
            )
          : 0,
    });
  }

  return {
    totalCanonicalActive: total,
    withNutrition,
    withEan,
    withNutritionAndEan,
    pct: Number(pct.toFixed(2)),
    pctOfEan: Number(pctOfEan.toFixed(2)),
    perSuper,
  };
}

// S277 (ADR 0094) STRICT match helpers (duplica utils/off-name-search.ts pra
// script standalone · mantém unit tests como fonte de verdade dos invariantes).

function normalize(s) {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function significantTokens(name, top = 3) {
  const out = [];
  for (const raw of normalize(name).split(' ')) {
    if (raw.length < 3) continue;
    if (STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw)) continue;
    out.push(raw);
    if (out.length >= top) break;
  }
  return out;
}

function parseOffQuantity(qty) {
  if (!qty || typeof qty !== 'string') return null;
  const normalized = qty.toLowerCase().replace(',', '.').trim();
  const mul = normalized.match(/^(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*(kg|g|l|ml|cl|uds?|u)\b/);
  if (mul) return canonToSize(Number.parseFloat(mul[1]) * Number.parseFloat(mul[2]), mul[3]);
  const single = normalized.match(/^(\d+(?:\.\d+)?)\s*(kg|g|l|ml|cl|uds?|u)\b/);
  if (single) return canonToSize(Number.parseFloat(single[1]), single[2]);
  return null;
}

function canonToSize(v, u) {
  if (!Number.isFinite(v) || v <= 0) return { grams: null, mls: null, units: null };
  switch (u) {
    case 'kg': return { grams: v * 1000, mls: null, units: null };
    case 'g':  return { grams: v, mls: null, units: null };
    case 'l':  return { grams: null, mls: v * 1000, units: null };
    case 'ml': return { grams: null, mls: v, units: null };
    case 'cl': return { grams: null, mls: v * 10, units: null };
    case 'u': case 'ud': case 'uds': return { grams: null, mls: null, units: v };
    default:   return { grams: null, mls: null, units: null };
  }
}

function productToSize(size, unit) {
  if (size == null || !Number.isFinite(size) || size <= 0) return { grams: null, mls: null, units: null };
  switch (unit) {
    case 'GRAM':       return { grams: size, mls: null, units: null };
    case 'LITER':      return { grams: null, mls: size * 1000, units: null };
    case 'MILLILITER': return { grams: null, mls: size, units: null };
    case 'UNIT':       return { grams: null, mls: null, units: size };
    default:           return { grams: null, mls: null, units: null };
  }
}

function sizeMatch(product, offQty) {
  const o = parseOffQuantity(offQty);
  const p = productToSize(product.packageSize, product.packageUnit);
  if (!o) return { ok: false, delta: null };
  if (p.grams != null && o.grams != null) {
    const d = ((o.grams - p.grams) / p.grams) * 100;
    return { ok: Math.abs(d) <= 10, delta: d };
  }
  if (p.mls != null && o.mls != null) {
    const d = ((o.mls - p.mls) / p.mls) * 100;
    return { ok: Math.abs(d) <= 10, delta: d };
  }
  if (p.units != null && o.units != null) {
    const d = ((o.units - p.units) / p.units) * 100;
    return { ok: Math.abs(d) <= 10, delta: d };
  }
  return { ok: false, delta: null };
}

function brandMatch(pBrand, offBrands) {
  if (!pBrand || !offBrands) return false;
  const p = normalize(pBrand);
  const toks = offBrands.split(',').map(normalize).filter((t) => t.length > 0);
  if (toks.length === 0) return false;
  return toks.some((t) => t === p || t.includes(p) || p.includes(t));
}

function tokensMatch(pName, off, topN = 3) {
  const toks = significantTokens(pName, topN);
  if (toks.length === 0) return false;
  const offName = normalize(off.product_name_es ?? off.product_name ?? '');
  if (!offName) return false;
  return toks.every((t) => offName.includes(t));
}

function pickStrictMatch(input, results) {
  for (const off of results) {
    const b = brandMatch(input.brand, off.brands);
    const t = tokensMatch(input.name, off);
    const s = sizeMatch(input, off.quantity);
    if (b && t && s.ok) return { match: off, score: { brand: b, tokens: t, size: s.ok, sizeDelta: s.delta } };
  }
  return null;
}

async function fetchOffSearch(brand, name) {
  const terms = `${brand ?? ''} ${name}`.trim();
  const params = new URLSearchParams({
    search_terms: terms,
    search_simple: '1',
    action: 'process',
    json: '1',
    page_size: '10',
  });
  const url = `${OFF_SEARCH_BASE}?${params}`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      headers: { 'User-Agent': IDENTIFIED_UA, Accept: 'application/json' },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function runNameSearch(prisma, { apply, sample }) {
  console.log(
    `\n=== Name-Search STRICT ${apply ? 'APPLY' : 'DRY-RUN'} (sample=${sample}) ===`,
  );
  if (apply) {
    console.log(
      '[WARN] --name-search --apply requer OK Boss (ADR 0094). STRICT match ≠ zero false-positive.',
    );
  }

  // Candidatos: canonical ativos, sem calories, SEM EAN (gap S274 ADR 0090).
  // Prioriza brand+packageSize populados (STRICT exige ambos).
  const candidates = await prisma.product.findMany({
    where: {
      deletedAt: null,
      canonicalProductId: null,
      ean: null,
      calories: null,
      brand: { not: null },
      packageSize: { not: null },
      prices: { some: { isAvailable: true, deletedAt: null } },
    },
    select: {
      id: true,
      name: true,
      brand: true,
      packageSize: true,
      packageUnit: true,
    },
    take: sample,
    orderBy: { updatedAt: 'desc' },
  });

  console.log(`Candidatos: ${candidates.length}`);

  const stats = { scanned: 0, searched: 0, matched: 0, updated: 0, errored: 0 };
  const samples = [];

  for (const p of candidates) {
    stats.scanned += 1;
    await sleep(randomInt(MIN_JITTER_MS, MAX_JITTER_MS));
    const body = await fetchOffSearch(p.brand, p.name);
    if (!body || !Array.isArray(body.products)) continue;
    stats.searched += 1;
    const match = pickStrictMatch(p, body.products);
    if (!match) continue;
    stats.matched += 1;
    const mapped = mapOffToNutrition(match.match.nutriments);
    if (!mapped) continue;
    samples.push({
      productId: p.id,
      productName: p.name,
      productBrand: p.brand,
      productSize: `${p.packageSize} ${p.packageUnit}`,
      offCode: match.match.code,
      offName: match.match.product_name_es ?? match.match.product_name,
      offBrand: match.match.brands,
      offQuantity: match.match.quantity,
      sizeDelta: match.score.sizeDelta,
      mapped,
    });
    if (!apply) continue;
    try {
      await prisma.product.update({
        where: { id: p.id },
        data: {
          calories: mapped.calories,
          protein: mapped.protein,
          carbs: mapped.carbs,
          sugar: mapped.sugar,
          fat: mapped.fat,
          saturatedFat: mapped.saturatedFat,
          fiber: mapped.fiber,
          salt: mapped.salt,
          nutritionPer: 100,
        },
      });
      stats.updated += 1;
    } catch (err) {
      stats.errored += 1;
      console.warn(`update ${p.id} erro: ${err.message ?? err}`);
    }
  }

  console.log('\n=== Stats ===');
  console.log(JSON.stringify(stats, null, 2));
  console.log('\n=== Samples (Boss confere antes de --apply) ===');
  console.log(JSON.stringify(samples, null, 2));

  return { stats, samples };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const coverageOnly = args.includes('--coverage');
  const nameSearch = args.includes('--name-search');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const sampleArg = args.find((a) => a.startsWith('--sample='));
  const limit = limitArg
    ? Number.parseInt(limitArg.split('=')[1], 10)
    : 200;
  const sample = sampleArg
    ? Number.parseInt(sampleArg.split('=')[1], 10)
    : 30;
  if (!Number.isFinite(limit) || limit <= 0 || limit > 5000) {
    console.error('limit deve estar entre 1 e 5000');
    process.exit(1);
  }
  if (!Number.isFinite(sample) || sample <= 0 || sample > 500) {
    console.error('sample deve estar entre 1 e 500');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const before = await coverageSnapshot(prisma);
    console.log('=== Coverage antes ===');
    console.log(JSON.stringify(before, null, 2));
    if (coverageOnly) return;

    // S277 (ADR 0094): name-search STRICT mode (EAN gap fallback).
    if (nameSearch) {
      await runNameSearch(prisma, { apply, sample });
      if (apply) {
        const after = await coverageSnapshot(prisma);
        console.log('\n=== Coverage depois ===');
        console.log(JSON.stringify(after, null, 2));
      }
      return;
    }

    const candidates = await prisma.product.findMany({
      where: {
        deletedAt: null,
        canonicalProductId: null,
        ean: { not: null },
        calories: null,
        prices: { some: { isAvailable: true, deletedAt: null } },
      },
      select: { id: true, ean: true, name: true },
      take: limit,
      orderBy: { updatedAt: 'desc' },
    });

    const stats = {
      scanned: candidates.length,
      fetched: 0,
      mapped: 0,
      updated: 0,
      errored: 0,
      missingAtOff: 0,
    };

    console.log(
      `\n=== Enrichment ${apply ? 'APPLY' : 'DRY-RUN'} (limit=${limit}) ===`,
    );
    console.log(`Candidatos: ${candidates.length}`);

    for (const p of candidates) {
      await sleep(randomInt(MIN_JITTER_MS, MAX_JITTER_MS));
      const off = await fetchOffByEan(p.ean);
      if (!off) {
        stats.missingAtOff += 1;
        continue;
      }
      stats.fetched += 1;
      const mapped = mapOffToNutrition(off.nutriments);
      if (!mapped) continue;
      stats.mapped += 1;
      if (!apply) continue;
      try {
        await prisma.product.update({
          where: { id: p.id },
          data: {
            calories: mapped.calories,
            protein: mapped.protein,
            carbs: mapped.carbs,
            sugar: mapped.sugar,
            fat: mapped.fat,
            saturatedFat: mapped.saturatedFat,
            fiber: mapped.fiber,
            salt: mapped.salt,
            nutritionPer: 100,
          },
        });
        stats.updated += 1;
      } catch (err) {
        stats.errored += 1;
        console.warn(`update ${p.id} erro: ${err.message ?? err}`);
      }
    }

    console.log('\n=== Stats ===');
    console.log(JSON.stringify(stats, null, 2));

    if (apply) {
      const after = await coverageSnapshot(prisma);
      console.log('\n=== Coverage depois ===');
      console.log(JSON.stringify(after, null, 2));
      console.log(
        `\nRollback SQL: UPDATE products SET calories=NULL, protein=NULL, carbs=NULL, sugar=NULL, fat=NULL, saturated_fat=NULL, fiber=NULL, salt=NULL, nutrition_per=NULL WHERE id IN (...) -- somente ids atualizados nesta corrida`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
