#!/usr/bin/env node
/**
 * Sprint 273 (D11 ADR 0088) — enriquecimento nutricional via Open Food Facts.
 *
 * Uso:
 *   node scripts/enrich-nutrition-off.mjs                # dry-run limit=200
 *   node scripts/enrich-nutrition-off.mjs --limit=50     # dry-run limit=50
 *   node scripts/enrich-nutrition-off.mjs --apply        # grava (Boss only)
 *   node scripts/enrich-nutrition-off.mjs --coverage     # só snapshot, zero fetch
 *
 * Padrão [[feedback-dryrun-dev-apply-boss]]: dry-run = Dev; --apply = Boss OK user.
 * Script conecta direto no Prisma Client; não precisa server rodando.
 */

import { PrismaClient } from '@prisma/client';

const OFF_BASE = 'https://world.openfoodfacts.org/api/v2/product';
const OFF_TIMEOUT_MS = 10_000;
const MIN_JITTER_MS = 500;
const MAX_JITTER_MS = 1500;
const IDENTIFIED_UA = 'Cesta/1.0 (contact: dev@usecesta.es) OFF-nutrition-enrich';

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
  return {
    totalCanonicalActive: total,
    withNutrition,
    withEan,
    withNutritionAndEan,
    pct: Number(pct.toFixed(2)),
    pctOfEan: Number(pctOfEan.toFixed(2)),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const coverageOnly = args.includes('--coverage');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const limit = limitArg
    ? Number.parseInt(limitArg.split('=')[1], 10)
    : 200;
  if (!Number.isFinite(limit) || limit <= 0 || limit > 5000) {
    console.error('limit deve estar entre 1 e 5000');
    process.exit(1);
  }

  const prisma = new PrismaClient();
  try {
    const before = await coverageSnapshot(prisma);
    console.log('=== Coverage antes ===');
    console.log(JSON.stringify(before, null, 2));
    if (coverageOnly) return;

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
