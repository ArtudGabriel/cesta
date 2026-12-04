import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Job, Queue } from 'bullmq';
import { CatalogSyncService } from './catalog-sync.service';
import {
  recordJobStart,
  recordJobError,
} from '../../common/sentry/processor-observability';
import {
  withBandwidthOptions,
  withCronOnlyOptions,
} from '../../common/bullmq/worker-options';
import {
  FULL_SCHEDULE,
  LEGACY_PER_SLUG_SCHEDULER_IDS,
  MASTER_SCHEDULE,
  RETIRED_SLUGS,
  SCHEDULED_CRON_JOB_OPTIONS,
  activeSchedule,
} from './catalog-sync.schedule';

// Re-export pra manter compatibilidade com imports existentes (main.ts,
// controller, module). S225: fonte da verdade mudou pra ./catalog-sync.schedule.
export { FULL_SCHEDULE, RETIRED_SLUGS, activeSchedule };

export const CATALOG_SYNC_QUEUE = 'catalog-sync';
// Sprint 134-r (2ª iteração): queue separada para manual triggers via
// POST /admin/catalog-sync/:slug/run. Priority=1 em cima do cron queue
// não resolveu porque concurrency=3 ficava saturada por repeats
// long-running (Mercadona ~24min). Queue dedicada = slot sempre livre.
export const CATALOG_SYNC_MANUAL_QUEUE = 'catalog-sync-manual';

export interface CatalogSyncJob {
  // Single slug: manual trigger (admin UI) + legacy repeatables
  // pré-S269b. Mantido pra compat.
  supermarketSlug?: string;
  // Sprint 269b: master cron enfileira lista ordenada de slugs; processor
  // itera serial. Reduz BullMQ repeatables de 6 → 2 (daily + weekly Froiz).
  supermarketSlugs?: ReadonlyArray<string>;
}

// Agendamento — ver ./catalog-sync.schedule (ADR 0033 S225; ADR 0089 S269b).
// Master daily 03:00 CET enfileira mercadona/dia/eroski/lidl/aldi serial.
// Master weekly terça 06:00 CET enfileira froiz. Carrefour/Alcampo
// RETIRED (S213 ADR 0025).

// Sprint 271 (ADR 0082): concurrency 3 → 1. Render free tier 512Mi RAM
// não suporta 2+ adapters paralelos (cada um carrega 3000+ raw products
// na memória + Prisma pool + Node baseline ≈ 350Mi). 3× oomKilled em 3min
// 2026-12-04 15:43-46Z confirmaram o teto. Master cron (S269b) enfileira
// slugs em sequência, não paralelo. Manual trigger tem queue dedicada
// (CATALOG_SYNC_MANUAL, concurrency=1).
// Sprint 257 (ADR 0059) — cron-only. CATALOG_SYNC roda só por BullMQ
// repeatables noturnas (03:00-07:00 CET via master daily). CATALOG_SYNC_MANUAL
// (abaixo) é event-driven (admin trigger) e mantém withBandwidthOptions.
@Processor(CATALOG_SYNC_QUEUE, withCronOnlyOptions({ concurrency: 1 }))
export class CatalogSyncProcessor
  extends WorkerHost
  implements OnModuleInit
{
  private readonly logger = new Logger(CatalogSyncProcessor.name);

  constructor(
    private readonly service: CatalogSyncService,
    @InjectQueue(CATALOG_SYNC_QUEUE)
    private readonly queue: Queue<CatalogSyncJob>,
  ) {
    super();
  }

  onModuleInit(): void {
    setImmediate(() => void this.scheduleCrons());
  }

  private async scheduleCrons(): Promise<void> {
    // S269b: poda schedulers legados (per-slug + retired) antes de registrar
    // master. BullMQ persiste repeatables no Redis — deploy anterior que
    // agendou por-slug continuaria disparando em paralelo com master novo.
    const prune = [...RETIRED_SLUGS.map((s) => `cron-${s}`), ...LEGACY_PER_SLUG_SCHEDULER_IDS];
    if (prune.length > 0) {
      this.logger.warn(
        `Pruning legacy schedulers (S269b ADR 0089 + S213 ADR 0025): ${prune.join(',')}`,
      );
    }
    for (const jobId of prune) {
      try {
        await this.queue.removeJobScheduler(jobId);
      } catch (err) {
        this.logger.warn(
          `Failed to prune scheduler ${jobId}: ${(err as Error).message}`,
        );
      }
    }
    for (const entry of MASTER_SCHEDULE) {
      try {
        // Sprint 241 (#6): SCHEDULED_CRON_JOB_OPTIONS adiciona attempts=3 +
        // exponential backoff 5/10/20min. Transiente de 1 ciclo deixa de
        // guarantir 24h de staleness.
        await this.queue.add(
          'scheduled-sync',
          { supermarketSlugs: entry.slugs },
          {
            jobId: entry.jobId,
            repeat: { pattern: entry.cron, tz: 'Europe/Madrid' },
            ...SCHEDULED_CRON_JOB_OPTIONS,
          },
        );
        this.logger.log(
          `Scheduled ${entry.jobId} "${entry.cron}" → slugs=[${entry.slugs.join(',')}]`,
        );
      } catch (err) {
        this.logger.error(
          `Failed to schedule ${entry.jobId}: ${(err as Error).message}`,
        );
      }
    }
  }

  async process(job: Job<CatalogSyncJob>): Promise<void> {
    recordJobStart({ queueName: CATALOG_SYNC_QUEUE, job });
    const slugs = resolveSlugs(job.data);
    const jobId = job.id ?? '?';
    this.logger.log(
      `Running cron sync jobId=${jobId} slugs=[${slugs.join(',')}] priority=${job.opts?.priority ?? 0}`,
    );
    const failures: Array<{ slug: string; message: string }> = [];
    for (const slug of slugs) {
      try {
        const result = await this.service.runFor(slug);
        this.logger.log(
          `Sync ${slug} done jobId=${jobId}: ${JSON.stringify(result)}`,
        );
      } catch (err) {
        // S269b: falha de um slug NÃO aborta os demais do master. Erro é
        // logado + guardado; master throw apenas se todos falharem (pra
        // acionar retry BullMQ cobrindo cenário de outage sistêmico).
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        this.logger.error(
          `Sync ${slug} failed jobId=${jobId}: ${message}`,
          stack,
        );
        recordJobError({ queueName: CATALOG_SYNC_QUEUE, job }, err);
        failures.push({ slug, message });
      }
    }
    if (failures.length === slugs.length && slugs.length > 0) {
      // Todos falharam → throw pra BullMQ retentar com backoff. Caso 1+ slug
      // teve sucesso, não throw (parcial OK — próximo cron tenta de novo).
      throw new Error(
        `All ${slugs.length} slug(s) failed in master cron: ${failures
          .map((f) => `${f.slug}=${f.message}`)
          .join('; ')}`,
      );
    }
  }
}

function resolveSlugs(data: CatalogSyncJob): ReadonlyArray<string> {
  if (data.supermarketSlugs && data.supermarketSlugs.length > 0) {
    return data.supermarketSlugs;
  }
  if (data.supermarketSlug) {
    return [data.supermarketSlug];
  }
  throw new Error(
    'CatalogSyncJob sem supermarketSlug nem supermarketSlugs — payload inválido',
  );
}

// Worker dedicado pra manual-sync: queue separada = zero contenção com
// repeat crons. Sprint 271 (ADR 0082): concurrency 2 → 1 pelo mesmo motivo
// do cron processor — 512Mi Render não suporta 2 adapters paralelos
// (3000+ raw products cada). Manual trigger é raro (admin UI); serial
// garante zero OOM via esse eixo.
@Processor(CATALOG_SYNC_MANUAL_QUEUE, withBandwidthOptions({ concurrency: 1 }))
export class CatalogSyncManualProcessor extends WorkerHost {
  private readonly logger = new Logger(CatalogSyncManualProcessor.name);

  constructor(private readonly service: CatalogSyncService) {
    super();
  }

  async process(job: Job<CatalogSyncJob>): Promise<void> {
    // Manual trigger (admin UI) sempre single-slug. Reutiliza resolveSlugs
    // pra aceitar supermarketSlugs futuramente se admin quiser batch.
    const slugs = resolveSlugs(job.data);
    const jobId = job.id ?? '?';
    recordJobStart({ queueName: CATALOG_SYNC_MANUAL_QUEUE, job });
    this.logger.log(
      `Running manual sync jobId=${jobId} slugs=[${slugs.join(',')}]`,
    );
    for (const slug of slugs) {
      try {
        const result = await this.service.runFor(slug);
        this.logger.log(
          `Manual sync ${slug} done jobId=${jobId}: ${JSON.stringify(result)}`,
        );
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const stack = err instanceof Error ? err.stack : undefined;
        this.logger.error(
          `Manual sync ${slug} failed jobId=${jobId}: ${message}`,
          stack,
        );
        recordJobError({ queueName: CATALOG_SYNC_MANUAL_QUEUE, job }, err);
        throw err;
      }
    }
  }
}
