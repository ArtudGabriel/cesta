#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 261 (ADR 0067) — Eroski sourceImageUrl deterministic populate.
 *
 * Adapter Eroski (cesta-api/src/modules/catalog-sync/adapters/eroski.adapter.ts
 * linha 331) constrói `imageUrl = ${ROOT}/images/${externalId}.jpg` sempre.
 * Produtos Eroski criados pré-S224 (ou syncs que falharam) ficaram com
 * `sourceImageUrl=NULL` no DB · audit S261 mostra 745/746 Eroski sem
 * sinal.
 *
 * Esse script reconstrói sourceImageUrl pros produtos Eroski
 * canonicais ativos sem sourceImageUrl, usando o mesmo pattern do
 * adapter. Depois o backfill queue (BackfillImagesService.scanAndBackfill)
 * baixa cada URL · faz upload R2 · atualiza Product.imageUrl.
 *
 * Boss guards:
 *   - Migration ADITIVA (apenas UPDATE em coluna existente).
 *   - PITR Neon antes --apply.
 *   - Dry-run default · amostra 20 nomes.
 *   - Idempotente: só preenche WHERE source_image_url IS NULL.
 *
 * Uso:
 *   node scripts/populate-source-image-url-eroski.mjs           # dry-run
 *   node scripts/populate-source-image-url-eroski.mjs --apply   # grava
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

const EROSKI_ROOT = 'https://supermercado.eroski.es';

export function buildEroskiImageUrl(externalId) {
  if (!externalId || typeof externalId !== 'string') return null;
  const trimmed = externalId.trim();
  if (trimmed.length === 0) return null;
  // adapter grava externalId cru (ex: "12345678"). URL = ROOT/images/{id}.jpg.
  return `${EROSKI_ROOT}/images/${encodeURIComponent(trimmed)}.jpg`;
}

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
  return {
    apply: args.includes('--apply'),
    sample: args.includes('--sample=')
      ? Number(args.find((a) => a.startsWith('--sample=')).slice(9))
      : 20,
  };
}

async function main() {
  const { apply, sample } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(72));
    console.log('Sprint 261 (ADR 0067) — populate sourceImageUrl Eroski deterministic');
    console.log('='.repeat(72));
    console.log(`Mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);

    if (apply) {
      const nowUtc = new Date().toISOString();
      console.log('\n⚠️  Boss guard: snapshot Neon ANTES de continuar.');
      console.log(`   PITR timestamp (cole no PR): ${nowUtc}`);
      console.log(`   Rollback SQL: UPDATE products SET source_image_url = NULL`);
      console.log(`     WHERE source_image_url LIKE 'https://supermercado.eroski.es/%'`);
      console.log(`       AND image_url IS NULL AND updated_at > '${nowUtc}';`);
    }

    // Candidates: produtos canonicais ativos Eroski sem sourceImageUrl ·
    // externalId vem de ProductPrice.external_id (S252 ADR 0056).
    const rows = await prisma.$queryRawUnsafe(`
      SELECT p.id, p.name, pp.external_id, p.source_image_url
      FROM products p
      JOIN product_prices pp ON pp.product_id = p.id
        AND pp.is_available = true AND pp.deleted_at IS NULL
      JOIN supermarkets s ON s.id = pp.supermarket_id
        AND s.slug = 'eroski'
      WHERE p.deleted_at IS NULL
        AND p.canonical_product_id IS NULL
        AND p.source_image_url IS NULL
        AND p.image_url IS NULL
        AND pp.external_id IS NOT NULL
      ORDER BY p.created_at ASC
    `);

    console.log(`\nCandidatos Eroski sem sourceImageUrl + externalId: ${rows.length}`);

    const toUpdate = [];
    for (const r of rows) {
      const url = buildEroskiImageUrl(r.external_id);
      if (!url) continue;
      toUpdate.push({ id: r.id, name: r.name, externalId: r.external_id, url });
    }
    console.log(`URLs construídas (externalId válido): ${toUpdate.length}`);

    if (toUpdate.length === 0) {
      console.log('\n⚠️  Nenhum candidato Eroski com externalId (ProductPrice.external_id).');
      console.log('   Depende: re-sync adapter Eroski prod (S252 ADR 0056 persiste');
      console.log('   external_id em product_prices). Boss triggera syncManualAll após merge.');
      console.log('   Script fica pronto pra ser rodado pós re-sync.');
    }

    const sampleCount = Math.min(sample, toUpdate.length);
    console.log(`\nSample ${sampleCount}/${toUpdate.length} (QA verifica pattern):`);
    console.log('-'.repeat(72));
    for (const t of toUpdate.slice(0, sampleCount)) {
      console.log(`  "${t.name}"`);
      console.log(`     externalId=${t.externalId}`);
      console.log(`     url=${t.url}`);
    }

    if (!apply) {
      console.log('\n--dry-run: nenhuma mudança gravada. Para aplicar: --apply');
      return;
    }

    console.log('\n[APPLY] UPDATE Product.sourceImageUrl por id...');
    let updated = 0;
    for (const t of toUpdate) {
      await prisma.product.update({
        where: { id: t.id },
        data: { sourceImageUrl: t.url },
      });
      updated += 1;
    }
    console.log(`\n✅ ${updated} produtos Eroski atualizados com sourceImageUrl.`);
    console.log('Depois: rode BackfillImagesService.scanAndBackfill(limit) pra baixar+R2 upload.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('[populate-source-image-url-eroski] fatal:', e);
  process.exit(1);
});
