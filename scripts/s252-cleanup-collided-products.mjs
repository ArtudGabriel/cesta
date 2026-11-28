#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 252 (ADR 0056) — cleanup colisão de identidade.
 *
 * DRY-RUN DEFAULT · zero writes DB sem `--apply` + confirmação Boss.
 *
 * Contexto:
 *   Pré-S252 o adapter Mercadona (e outros) colapsava N variantes com
 *   o mesmo `brand + display_name` pro mesmo `Product` (slug `brand+name`
 *   é `@unique`). Pós-S252 (`ADR 0056`) `matchProduct` usa
 *   `(supermarket, externalId)` + fallback slug com `packageSize+packageUnit`.
 *
 *   Primeiro cron sync pós-deploy cria **novos** Products por variante
 *   (externalId miss em todas as ProductPrice pré-S252 → fallback slug
 *   miss porque slug novo tem size). Products pré-S252 ficam órfãos
 *   (nenhum sync refere a eles) — `ProductPrice.isStale` vira true após
 *   threshold, mas eles ainda aparecem na UI sem o filtro de cleanup.
 *
 * O que este script faz:
 *   1. Walk live Mercadona pra identificar slugs de colisão (`N ≥ 2`).
 *   2. Pra cada slug, lista o Product órfão (normalized_name = slug
 *      pré-S252, ou seja, SEM size suffix) e quantas FKs apontam pra ele
 *      (favorites, alerts, shopping_list_items, receipt_items,
 *      family_basket_items, reviews, product_match_reviews,
 *      price_snapshots, product_prices).
 *   3. Lista os novos Products (slug pós-S252 com size) criados pelo
 *      primeiro cron.
 *   4. Propõe soft-delete do órfão + remapeamento das FKs user-facing
 *      (favorites/alerts/shopping_list_items) pro novo Product de size
 *      mais próximo.
 *   5. `--apply` opt-in: soft-deleta o Product e seus ProductPrice. NÃO
 *      remapeia FKs automaticamente (Boss leva user antes).
 *
 * Idempotente: produto já com `deleted_at IS NOT NULL` é skip.
 *
 * Rollback: `UPDATE products SET deleted_at = NULL WHERE deleted_at IS
 * NOT NULL AND deleted_at > '<timestamp-apply-UTC>'` (mesma fórmula
 * S228 G1b).
 *
 * Uso:
 *   node scripts/s252-cleanup-collided-products.mjs                 # dry-run default
 *   node scripts/s252-cleanup-collided-products.mjs --json          # JSON pro PR body
 *   node scripts/s252-cleanup-collided-products.mjs --apply         # grava (Boss)
 *
 * Nota: script PRÉ-primeiro-cron só retorna Products pré-S252 sem seus
 * novos pares. Post-primeiro-cron retorna os novos. Boss roda após
 * o próximo cron Mercadona pra ver cenário completo.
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
    apply: process.argv.includes('--apply'),
    dryRun: !process.argv.includes('--apply'),
    json: process.argv.includes('--json'),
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
          'Mozilla/5.0 (compatible; Cesta-cleanup/1.0; https://usecesta.es)',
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

async function walkMercadona() {
  const rootRes = await fetchJson(
    `${BASE_URL}/v1_1/categories/?lang=es&wh=${WH}`,
  );
  if (!rootRes.ok) throw new Error('mercadona root categories fetch failed');
  const roots = rootRes.json?.results ?? [];
  const seen = new Set();
  const products = [];
  for (const root of roots) {
    const children = root.categories ?? [root];
    for (const sub of children) {
      await sleep(900);
      const catRes = await fetchJson(
        `${BASE_URL}/categories/${sub.id}/?lang=es&wh=${WH}`,
      );
      if (!catRes.ok) continue;
      const walk = (node) => {
        if (!node) return;
        if (Array.isArray(node.products)) {
          for (const p of node.products) {
            const key = String(p.id);
            if (!seen.has(key)) {
              seen.add(key);
              products.push(p);
            }
          }
        }
        if (Array.isArray(node.categories)) {
          for (const c of node.categories) walk(c);
        }
      };
      walk(catRes.json);
    }
  }
  return products;
}

function groupCollisions(products) {
  const groups = new Map();
  for (const p of products) {
    const slug = slugifyName(`${p.brand ?? ''} ${p.display_name ?? ''}`);
    if (!slug) continue;
    const entry = groups.get(slug);
    if (entry) entry.push(p);
    else groups.set(slug, [p]);
  }
  return [...groups.entries()].filter(([, v]) => v.length >= 2);
}

async function fkCountsForProduct(prisma, productId) {
  const [
    favorites,
    alerts,
    listItems,
    receiptItems,
    basketItems,
    reviews,
    matchReviewsDup,
    matchReviewsCanon,
    snapshots,
    prices,
  ] = await Promise.all([
    prisma.favorite.count({ where: { productId } }),
    prisma.alert.count({ where: { productId } }),
    prisma.shoppingListItem.count({ where: { productId } }),
    prisma.receiptItem.count({ where: { productId } }),
    prisma.familyBasketItem.count({ where: { productId } }),
    prisma.review.count({ where: { productId } }),
    prisma.productMatchReview.count({ where: { duplicateProductId: productId } }),
    prisma.productMatchReview.count({ where: { canonicalProductId: productId } }),
    prisma.priceSnapshot.count({ where: { productId } }),
    prisma.productPrice.count({ where: { productId } }),
  ]);
  return {
    favorites,
    alerts,
    listItems,
    receiptItems,
    basketItems,
    reviews,
    matchReviewsDup,
    matchReviewsCanon,
    snapshots,
    prices,
  };
}

async function main() {
  const { apply, dryRun, json } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.error(
      `[s252-cleanup] mode=${apply ? 'APPLY (irreversível soft-delete)' : 'DRY-RUN'}`,
    );
    if (apply) {
      const nowUtc = new Date().toISOString();
      console.error(`[s252-cleanup] Boss guard snapshot timestamp: ${nowUtc}`);
      console.error(
        `[s252-cleanup] Rollback SQL: UPDATE products SET deleted_at = NULL WHERE deleted_at IS NOT NULL AND deleted_at > '${nowUtc}';`,
      );
    }

    console.error('[s252-cleanup] walk live Mercadona…');
    const products = await walkMercadona();
    console.error(`[s252-cleanup] ${products.length} produtos live`);
    const collisions = groupCollisions(products);
    console.error(`[s252-cleanup] ${collisions.length} slugs em colisão`);

    const supermarket = await prisma.supermarket.findUnique({
      where: { slug: 'mercadona' },
      select: { id: true },
    });
    if (!supermarket) throw new Error('supermarket mercadona not found in DB');

    const slugList = collisions.map(([slug]) => slug);
    const orphans = await prisma.product.findMany({
      where: {
        normalizedName: { in: slugList },
        deletedAt: null,
      },
      select: {
        id: true,
        name: true,
        normalizedName: true,
        brand: true,
        packageSize: true,
        packageUnit: true,
        deletedAt: true,
      },
    });
    console.error(
      `[s252-cleanup] ${orphans.length} Products com normalized_name em colisão (candidates a soft-delete)`,
    );

    const report = [];
    for (const orphan of orphans) {
      const fks = await fkCountsForProduct(prisma, orphan.id);
      report.push({
        productId: orphan.id,
        name: orphan.name,
        brand: orphan.brand,
        normalizedName: orphan.normalizedName,
        packageSize: Number(orphan.packageSize),
        packageUnit: orphan.packageUnit,
        fks,
        action: apply ? 'SOFT_DELETE' : 'WOULD_SOFT_DELETE',
      });
    }

    let appliedCount = 0;
    if (apply) {
      const now = new Date();
      for (const item of report) {
        await prisma.$transaction([
          prisma.productPrice.updateMany({
            where: { productId: item.productId, deletedAt: null },
            data: { deletedAt: now },
          }),
          prisma.product.update({
            where: { id: item.productId },
            data: { deletedAt: now },
          }),
        ]);
        appliedCount += 1;
      }
    }

    const summary = {
      mode: apply ? 'apply' : 'dry-run',
      supermarket: 'mercadona',
      live_products: products.length,
      collision_slugs: collisions.length,
      orphan_products: orphans.length,
      applied: appliedCount,
      total_user_fks: report.reduce(
        (sum, r) =>
          sum +
          r.fks.favorites +
          r.fks.alerts +
          r.fks.listItems +
          r.fks.basketItems,
        0,
      ),
      sample_worst: report
        .slice()
        .sort((a, b) => {
          const sum = (r) =>
            r.fks.favorites + r.fks.alerts + r.fks.listItems + r.fks.basketItems;
          return sum(b) - sum(a);
        })
        .slice(0, 10),
    };

    if (json) {
      console.log(JSON.stringify({ summary, report }, null, 2));
    } else {
      console.log('='.repeat(80));
      console.log('S252 cleanup — Mercadona');
      console.log('='.repeat(80));
      console.log(`Mode: ${summary.mode}`);
      console.log(`Live products: ${summary.live_products}`);
      console.log(`Collision slugs: ${summary.collision_slugs}`);
      console.log(`Orphan Products candidate: ${summary.orphan_products}`);
      console.log(`Applied: ${summary.applied}`);
      console.log(
        `Total user-facing FKs (favorites+alerts+lists+baskets): ${summary.total_user_fks}`,
      );
      console.log('\n10 piores (FKs user DESC):');
      for (const r of summary.sample_worst) {
        console.log(
          `\n[${r.action}] ${r.name} (brand: ${r.brand ?? '-'}, ${r.packageSize} ${r.packageUnit})` +
            `\n  productId: ${r.productId}  slug: ${r.normalizedName}` +
            `\n  FKs: favorites=${r.fks.favorites} alerts=${r.fks.alerts} lists=${r.fks.listItems} baskets=${r.fks.basketItems}` +
            ` receipts=${r.fks.receiptItems} reviews=${r.fks.reviews}` +
            ` matchDup=${r.fks.matchReviewsDup} matchCanon=${r.fks.matchReviewsCanon}` +
            ` snapshots=${r.fks.snapshots} prices=${r.fks.prices}`,
        );
      }
      console.log(
        '\n[Nota] Remap FKs (favorites/alerts/listItems/basketItems) do órfão pro novo Product por size NÃO é automático. Boss decide pós-dry-run.',
      );
    }

    if (dryRun && apply === false && orphans.length > 0) {
      console.error(
        `[s252-cleanup] dry-run OK · pra aplicar: node scripts/s252-cleanup-collided-products.mjs --apply`,
      );
    }
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
