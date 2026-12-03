#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 263b — Eroski hotlink fallback (análogo ADR 0070 DIA).
 *
 * S263b populate escreveu sourceImageUrl pra 117+ Eroski via scrape
 * sitemap+data-metrics (ADR 0072). Primeira execução do workflow
 * backfill-images.yml revelou: Eroski CDN retorna HTTP 403 ao baixar
 * `supermercado.eroski.es/images/*.jpg` a partir de IP GitHub Actions
 * runner (mesmo padrão DIA S263 · datacenter block).
 *
 * `curl -I` do IP residencial / browser usuário = 200 OK. Mesma
 * decisão ADR 0070: hotlink direto `imageUrl = sourceImageUrl`.
 * Browser do usuário baixa do Eroski CDN em si · zero R2 · zero
 * backfill queue.
 *
 * Tradeoff mesmo DIA: Eroski pode mudar CDN. scanAndBackfill não
 * sobrescreve managed-only (StorageService.isManagedUrl trata só R2) ·
 * requer re-fix se cair.
 *
 * Uso:
 *   node scripts/hotlink-eroski-images.mjs            # dry-run
 *   node scripts/hotlink-eroski-images.mjs --apply    # grava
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
  return { apply: args.includes('--apply') };
}

async function main() {
  const { apply } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(72));
    console.log('Sprint 263b — Eroski hotlink fallback (imageUrl = sourceImageUrl)');
    console.log('='.repeat(72));
    console.log(`Mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);

    if (apply) {
      const nowUtc = new Date().toISOString();
      console.log('\n⚠️  Boss guard: snapshot Neon ANTES de continuar.');
      console.log(`   PITR timestamp (cole no PR): ${nowUtc}`);
      console.log(`   Rollback SQL: UPDATE products SET image_url = NULL,`);
      console.log(`     image_fail_count = 5, image_last_error = 'http-403'`);
      console.log(`     WHERE image_url LIKE 'https://supermercado.eroski.es/images/%'`);
      console.log(`       AND updated_at > '${nowUtc}';`);
    }

    const rows = await prisma.$queryRaw`
      SELECT pr.id, pr.name, pr.source_image_url
      FROM products pr
      JOIN product_prices pp ON pp.product_id = pr.id AND pp.deleted_at IS NULL
      JOIN supermarkets s ON s.id = pp.supermarket_id AND s.slug = 'eroski'
      WHERE pr.deleted_at IS NULL
        AND pr.image_url IS NULL
        AND pr.source_image_url IS NOT NULL
      GROUP BY pr.id, pr.name, pr.source_image_url
      ORDER BY pr.created_at ASC
    `;

    console.log(`\nCandidatos Eroski hotlink: ${rows.length}`);

    const sample = Math.min(10, rows.length);
    console.log(`\nSample ${sample}/${rows.length}:`);
    console.log('-'.repeat(72));
    for (const r of rows.slice(0, sample)) {
      console.log(`  "${r.name}"`);
      console.log(`     → ${r.source_image_url}`);
    }

    if (!apply) {
      console.log('\n--dry-run: nenhuma mudança gravada. Para aplicar: --apply');
      return;
    }

    console.log('\n[APPLY] UPDATE Product.imageUrl = sourceImageUrl + reset fail state...');
    let updated = 0;
    for (const r of rows) {
      await prisma.product.update({
        where: { id: r.id },
        data: {
          imageUrl: r.source_image_url,
          imageAttemptedAt: new Date(),
          imageFailCount: 0,
          imageLastError: null,
        },
      });
      updated += 1;
      if (updated % 100 === 0) {
        console.log(`   progress: ${updated}/${rows.length}`);
      }
    }
    console.log(`\n✅ ${updated} produtos Eroski com hotlink imageUrl aplicado.`);
    console.log('Audit: node scripts/audit-image-coverage.mjs');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('[hotlink-eroski-images] fatal:', e);
  process.exit(1);
});
