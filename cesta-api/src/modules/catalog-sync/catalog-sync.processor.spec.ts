import { readFileSync } from 'fs';
import { resolve } from 'path';

// Sprint 271 (ADR 0082): regressão — ambos processors precisam rodar com
// concurrency=1. 3 oomKilled consecutivos em 3min 2026-12-04 15:43-46Z
// confirmaram que 3 adapters paralelos (3000+ raw products cada) estouram
// o teto 512Mi do Render free tier. Qualquer PR que suba de novo quebra
// este spec antes do deploy.
//
// Sprint 269b (ADR 0089): regressão — processor usa MASTER_SCHEDULE e
// podaia schedulers legados per-slug no boot. Garante que o master cron
// grouping (ADR 0089) continua ativo.
//
// Verificamos via source scan em vez de import runtime pra evitar o grafo
// transitório de módulos ESM (web-push, @nestjs/bullmq) que não roda sob
// Jest CJS default.
describe('CatalogSync processors (S271 ADR 0082 + S269b ADR 0089)', () => {
  const source = readFileSync(
    resolve(__dirname, 'catalog-sync.processor.ts'),
    'utf8',
  );

  describe('concurrency guard (S271 ADR 0082)', () => {
    it('CatalogSyncProcessor (cron) withCronOnlyOptions concurrency=1', () => {
      expect(source).toMatch(
        /withCronOnlyOptions\(\s*\{\s*concurrency:\s*1\s*\}\s*\)/,
      );
    });

    it('CatalogSyncManualProcessor withBandwidthOptions concurrency=1', () => {
      expect(source).toMatch(
        /withBandwidthOptions\(\s*\{\s*concurrency:\s*1\s*\}\s*\)/,
      );
    });

    it('não existe concurrency >= 2 em @Processor (regressão)', () => {
      expect(source).not.toMatch(/concurrency:\s*[2-9]\d*/);
    });
  });

  describe('S269b ADR 0089 master cron consolidation', () => {
    it('processor itera MASTER_SCHEDULE pra registrar repeatables (não FULL_SCHEDULE)', () => {
      expect(source).toMatch(/for\s*\(\s*const\s+entry\s+of\s+MASTER_SCHEDULE\s*\)/);
      expect(source).not.toMatch(/for\s*\(\s*const\s+entry\s+of\s+activeSchedule\(\)\s*\)/);
    });

    it('scheduleCrons poda LEGACY_PER_SLUG_SCHEDULER_IDS (zero disparo duplicado pós-deploy)', () => {
      expect(source).toMatch(/LEGACY_PER_SLUG_SCHEDULER_IDS/);
      expect(source).toMatch(/removeJobScheduler/);
    });

    it('CatalogSyncJob interface aceita supermarketSlugs (plural, grouped)', () => {
      expect(source).toMatch(/supermarketSlugs\?:\s*ReadonlyArray<string>/);
    });

    it('resolveSlugs preserva backward-compat single supermarketSlug (manual trigger)', () => {
      expect(source).toMatch(/if\s*\(\s*data\.supermarketSlug\s*\)/);
    });

    it('master cron continue-on-error: falha de 1 slug não aborta restante (somente throw se TODOS falham)', () => {
      expect(source).toMatch(/failures\.length\s*===\s*slugs\.length/);
    });
  });
});
