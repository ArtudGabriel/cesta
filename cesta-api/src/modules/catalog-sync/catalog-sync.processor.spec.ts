import { readFileSync } from 'fs';
import { resolve } from 'path';

// Sprint 271 (ADR 0082): regressão — ambos processors precisam rodar com
// concurrency=1. 3 oomKilled consecutivos em 3min 2026-12-04 15:43-46Z
// confirmaram que 3 adapters paralelos (3000+ raw products cada) estouram
// o teto 512Mi do Render free tier. Qualquer PR que suba de novo quebra
// este spec antes do deploy.
//
// Verificamos via source scan em vez de import runtime pra evitar o grafo
// transitório de módulos ESM (web-push, @nestjs/bullmq) que não roda sob
// Jest CJS default.
describe('CatalogSync processors concurrency guard (S271 ADR 0082)', () => {
  const source = readFileSync(
    resolve(__dirname, 'catalog-sync.processor.ts'),
    'utf8',
  );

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
