// Sprint 225 (ADR 0033) — schedule extraído do processor pra permitir unit
// test sem carregar @nestjs/bullmq (ESM, falha jest sob pnpm node_modules
// resolution local; CI npm ci transforma OK via transformIgnorePatterns).
//
// Sprint 269b (ADR 0089) — grupo os 5 crons diários num único master cron
// (03:00 CET). Antes: 5 BullMQ repeatables (mercadona 03 · dia 04:30 · eroski
// 05 · lidl 06 · aldi 07) ocupando 4h de janela Neon compute "active".
// Depois: 1 master repeatable enfileira os 5 slugs serial via processor
// concurrency=1. Compute concentrada em ~1-1.5h sustained; demais 22.5h
// Neon hiberna. Froiz continua em master semanal (terça 06:00 CET).

export const DAILY_SYNC_SLUGS: ReadonlyArray<string> = [
  'mercadona',
  'dia',
  'eroski',
  'lidl',
  'aldi',
];

export const WEEKLY_SYNC_SLUGS: ReadonlyArray<string> = ['froiz'];

export const MASTER_DAILY_JOB_ID = 'cron-master-daily';
export const MASTER_WEEKLY_JOB_ID = 'cron-master-weekly-tue';

export const MASTER_SCHEDULE: ReadonlyArray<{
  jobId: string;
  cron: string;
  slugs: ReadonlyArray<string>;
}> = [
  { jobId: MASTER_DAILY_JOB_ID, cron: '0 3 * * *', slugs: DAILY_SYNC_SLUGS },
  {
    jobId: MASTER_WEEKLY_JOB_ID,
    cron: '0 6 * * 2',
    slugs: WEEKLY_SYNC_SLUGS,
  },
];

// Backward-compat: FULL_SCHEDULE mantido pra docs/tests que inspecionam
// cron pattern por slug individual (diagnose · ADR 0081). Processor NÃO
// registra mais estes como BullMQ repeatables — usar MASTER_SCHEDULE.
export const FULL_SCHEDULE: ReadonlyArray<{ slug: string; cron: string }> = [
  { slug: 'mercadona', cron: '0 3 * * *' },
  { slug: 'dia', cron: '30 4 * * *' },
  { slug: 'eroski', cron: '0 5 * * *' },
  { slug: 'froiz', cron: '0 6 * * 2' },
  { slug: 'lidl', cron: '0 6 * * *' },
  { slug: 'aldi', cron: '0 7 * * *' },
];

export const RETIRED_SLUGS: ReadonlyArray<string> = ['carrefour', 'alcampo'];

// S269b: schedulers per-slug legados pra podar do Redis em boot (evita
// disparo duplicado entre master cron novo + repeatable antigo persistido
// de deploy anterior). Pattern igual RETIRED_SLUGS (Sprint 138/213).
export const LEGACY_PER_SLUG_SCHEDULER_IDS: ReadonlyArray<string> = [
  'cron-mercadona',
  'cron-dia',
  'cron-eroski',
  'cron-froiz',
  'cron-lidl',
  'cron-aldi',
];

export function activeSchedule(): ReadonlyArray<{
  jobId: string;
  cron: string;
  slugs: ReadonlyArray<string>;
}> {
  return MASTER_SCHEDULE;
}

/**
 * Sprint 241 (#6 badge DESACTUALIZADO):
 *
 * BullMQ default `attempts: 1` fazia qualquer falha transiente do adapter
 * (403 anti-bot, CDN timeout, Render spin-down) deixar o run fail-sem-retry
 * até o próximo cron (24h depois pros diários, 7d pro Froiz). Resultado:
 * ProductPrice.lastSyncedAt congelado, badge DESACTUALIZADO disparado
 * mesmo sendo problema transiente de 1 ciclo.
 *
 * Retry policy: 3 tentativas, exponential backoff (5min → 10min → 20min).
 * Max 35min de janela de retry, folgado dentro do intervalo de qualquer
 * cron atual (menor = daily = 24h). Permite recuperação de transiente
 * dentro do mesmo "dia lógico" do schedule.
 *
 * Sprint 269b: retry aplica ao master cron inteiro (não por slug). Se um
 * slug falha dentro do master, processor registra erro e segue pro próximo
 * — retry do BullMQ só dispara se o master job inteiro throw.
 */
export const SCHEDULED_CRON_RETRY_ATTEMPTS = 3;
export const SCHEDULED_CRON_RETRY_BACKOFF_MS = 5 * 60 * 1000;

export const SCHEDULED_CRON_JOB_OPTIONS = {
  attempts: SCHEDULED_CRON_RETRY_ATTEMPTS,
  backoff: {
    type: 'exponential' as const,
    delay: SCHEDULED_CRON_RETRY_BACKOFF_MS,
  },
  removeOnComplete: 50,
  removeOnFail: 50,
} as const;
