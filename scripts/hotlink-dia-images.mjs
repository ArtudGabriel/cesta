#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 263 (ADR 0070) — DIA hotlink fallback.
 *
 * S262 drenagem revelou 2308 produtos DIA com HTTP 403 ao baixar do
 * CDN `www.dia.es/product_images` quando origem é IP datacenter
 * (GitHub Actions runner). Render, Cloudflare Workers e outros
 * data-center IPs mostram o mesmo padrão. iPhone Safari / browser
 * residencial = 200 OK (CDN só bloqueia range datacenter).
 *
 * Decisão Boss 2026-12-03 (S263 nota Sprints):
 *   Fallback `imageUrl = sourceImageUrl` direto (hotlink · zero
 *   custo · browser do usuário baixa do DIA CDN em si · R2 não
 *   envolvido). Alternativa #1 (Render worker) também data-center
 *   → provavelmente bloqueado também. Hotlink é defacto.
 *
 * Esse script copia `sourceImageUrl` para `imageUrl` nos produtos
 * DIA com `image_url = null AND source_image_url IS NOT NULL`.
 * Não baixa bytes · não toca R2. Browser carrega direto.
 *
 * Tradeoff conhecido: DIA pode mudar o CDN ou desativar hotlinking
 * no futuro. Nesse caso scanAndBackfill não sobrescreve
 * (StorageService.isManagedUrl trata só R2) · requer re-fix. Risco
 * baixo + custo zero > alternativas.
 *
 * Uso:
 *   node scripts/hotlink-dia-images.mjs            # dry-run
 *   node scripts/hotlink-dia-images.mjs --apply    # grava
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
    console.log('Sprint 263 (ADR 0070) — DIA hotlink fallback (imageUrl = sourceImageUrl)');
    console.log('='.repeat(72));
    console.log(`Mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);

    if (apply) {
      const nowUtc = new Date().toISOString();
      console.log('\n⚠️  Boss guard: snapshot Neon ANTES de continuar.');
      console.log(`   PITR timestamp (cole no PR): ${nowUtc}`);
      console.log(`   Rollback SQL: UPDATE products SET image_url = NULL,`);
      console.log(`     image_fail_count = 5, image_last_error = 'http-403'`);
      console.log(`     WHERE image_url LIKE 'https://www.dia.es/product_images/%'`);
      console.log(`       AND updated_at > '${nowUtc}';`);
    }

    // Candidates: DIA ativos, imageUrl=null, sourceImageUrl non-null.
    // Inclui produtos no backoff (failCount=5 pós bump 403): o 403 era
    // download datacenter · hotlink via browser residencial funciona.
    // Reviewer S263 (nit L107): query sem user input, mas usar tagged
    // `$queryRaw` evita o "Unsafe" mesmo com SQL literal.
    const rows = await prisma.$queryRaw`
      SELECT pr.id, pr.name, pr.source_image_url
      FROM products pr
      JOIN product_prices pp ON pp.product_id = pr.id AND pp.deleted_at IS NULL
      JOIN supermarkets s ON s.id = pp.supermarket_id AND s.slug = 'dia'
      WHERE pr.deleted_at IS NULL
        AND pr.image_url IS NULL
        AND pr.source_image_url IS NOT NULL
      GROUP BY pr.id, pr.name, pr.source_image_url
      ORDER BY pr.created_at ASC
    `;

    console.log(`\nCandidatos DIA hotlink: ${rows.length}`);

    const sample = Math.min(10, rows.length);
    console.log(`\nSample ${sample}/${rows.length}:`);
    console.log('-'.repeat(72));
    for (const r of rows.slice(0, sample)) {
      console.log(`  "${r.name}"`);
      console.log(`     → ${r.source_image_url}`);
    }

    if (!apply) {
      console.log('\n--dry-run: nenhuma mudança gravada. Para aplicar: --apply');
      console.log('\nProjeção pós-apply: DIA 70.8% → ~99.7% (2308/8024 → 7993/8024)');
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
      if (updated % 200 === 0) {
        console.log(`   progress: ${updated}/${rows.length}`);
      }
    }
    console.log(`\n✅ ${updated} produtos DIA com hotlink imageUrl aplicado.`);
    console.log('Audit: node scripts/audit-image-coverage.mjs');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error('[hotlink-dia-images] fatal:', e);
  process.exit(1);
});
