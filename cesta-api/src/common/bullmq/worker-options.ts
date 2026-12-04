import type { WorkerOptions } from 'bullmq';

/**
 * Sprint 213 (ADR 0025) — WorkerOptions bandwidth-friendly.
 * Sprint 257 (ADR 0059) — Upstash cost cut.
 *
 * Context: Upstash cobrou US$113 em nov/2026 (52.9M cmds; US$0.20/100k).
 * Causa: 12 workers BullMQ em polling 24/7. S246 keep-alive manteve Render
 * acordado → workers nunca dormem. Target S257: <30k cmds/dia (~US$2/mês).
 *
 * BullMQ worker polling idle = BRPOPLPUSH blocking for `drainDelay` seconds
 * (1 reconnect cmd quando expira), + `stalledInterval` periódico SCAN stalled
 * jobs. Job runtime adiciona dezenas de cmds por job processado.
 *
 * Perfis:
 * - **Event-driven** (`withBandwidthOptions`): workers que respondem a user
 *   action (upload receipt, trigger admin, user-import, price-correction
 *   post-receipt, price-alerts check). drainDelay=300s + stalledInterval=600s
 *   seguem recomendação Boss ADR 0059 §2. drainDelay NÃO afeta latência de
 *   job novo (Redis notifica BRPOPLPUSH no instante do queue.add); só
 *   controla reconnect quando blocking expira sem job.
 * - **Cron-only** (`withCronOnlyOptions`): workers acordados só por BullMQ
 *   repeatable job firing (pattern ADR 0033 · S269b ADR 0089 consolidou
 *   em master cron). Idle 23-24h por dia. drainDelay=3600s (1h) +
 *   stalledInterval=1800s (30min). Reduz polling idle ao mínimo que
 *   mantém BullMQ saudável (reconnect preserva lease). (@nestjs/schedule
 *   não está instalado; pode ser migração futura pra cortar o último
 *   scheduler Redis-side.)
 *
 * Math projeção idle 12 queues:
 * - ANTES: (30s drainDelay + 120s stalled) · 12 queues = ~43k cmds/dia idle.
 * - Event (5 queues × 300+600): 2160 cmds/dia.
 * - Cron (7 queues × 3600+1800): ~504 cmds/dia.
 * - TOTAL idle: ~2664 cmds/dia · 95% abaixo baseline · ~US$0.17/mês idle.
 * - Job runtime (uploads, crons diários, 100 scans/dia MVP) adiciona ~10-15k
 *   cmds/dia. Total <20k cmds/dia · meta <30k atingida.
 */
export const BANDWIDTH_FRIENDLY_WORKER_OPTIONS: Pick<
  WorkerOptions,
  'drainDelay' | 'stalledInterval'
> = {
  drainDelay: 300,
  stalledInterval: 600_000,
};

export const CRON_ONLY_WORKER_OPTIONS: Pick<
  WorkerOptions,
  'drainDelay' | 'stalledInterval'
> = {
  drainDelay: 3600,
  stalledInterval: 1_800_000,
};

/** Merge com opts específicas (concurrency etc.) do processor. */
export function withBandwidthOptions<T extends Partial<WorkerOptions>>(
  extra: T = {} as T,
): T & typeof BANDWIDTH_FRIENDLY_WORKER_OPTIONS {
  return { ...BANDWIDTH_FRIENDLY_WORKER_OPTIONS, ...extra };
}

/**
 * Sprint 257 (ADR 0059) — perfil cron-only: worker fica idle 23-24h por
 * dia, acordado só por BullMQ repeatable cron fire (S269b ADR 0089 master
 * cron consolidado). Minimiza polling Upstash.
 */
export function withCronOnlyOptions<T extends Partial<WorkerOptions>>(
  extra: T = {} as T,
): T & typeof CRON_ONLY_WORKER_OPTIONS {
  return { ...CRON_ONLY_WORKER_OPTIONS, ...extra };
}
