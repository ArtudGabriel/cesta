import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, OnModuleInit } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { withCronOnlyOptions } from '../../common/bullmq/worker-options';
import {
  HardDeleteJob,
  USER_CLEANUP_QUEUE,
} from './user-cleanup.constants';
import { UsersRepository } from './users.repository';

export { USER_CLEANUP_QUEUE } from './user-cleanup.constants';
export type { HardDeleteJob } from './user-cleanup.constants';

export const GRACE_PERIOD_MS = 30 * 24 * 60 * 60 * 1000;
export const SWEEP_JOB_NAME = 'sweep';
export const HARD_DELETE_JOB_NAME = 'hard-delete';

/**
 * Sprint 64 GDPR Art.17 — hard-delete pós grace period 30d.
 * Sprint 257 (ADR 0059) refactor — varredura diária idempotente.
 *
 * Fluxo S257:
 * 1. `onModuleInit` registra repeat job `sweep` BullMQ (cron `0 4 * * *`
 *    Europe/Madrid) + dispara boot-catch-up imediato (sem delay).
 * 2. Worker recebe `sweep` → chama `sweepAndEnqueue` → enfileira
 *    `hard-delete` por user elegível (`deletedAt < now - 30d`) com
 *    jobId determinístico `hard-delete-<userId>` (dedupe atômico BullMQ).
 * 3. Worker recebe `hard-delete` → safety checks → `repo.hardDelete`.
 *
 * Substitui o padrão pre-S257 `queue.add({delay: 30d})` em
 * `users.service.deleteMyAccount`. Delayed jobs vivem só no Redis;
 * Render KV FREE (migração 2026-12-03 S257) não persiste · restart
 * perderia schedules → violação GDPR Art.17. Sweep + jobId determinístico
 * é idempotente sob qualquer perda de estado Redis.
 *
 * Safety checks `process(hard-delete)` evitam apagar user se:
 *   - não existe (idempotência)
 *   - não está soft-deleted (reativação possível via futuro fluxo recovery)
 *   - grace não elapsed (sweep disparou user ainda em janela · defesa
 *     em profundidade além do filtro SQL do sweep)
 * Cascade FK em 11 relações User (Sprints 3/15/41) apaga tudo em uma
 * transação implícita via Prisma `user.delete`.
 */
@Processor(USER_CLEANUP_QUEUE, withCronOnlyOptions())
export class UserCleanupProcessor
  extends WorkerHost
  implements OnModuleInit
{
  private readonly logger = new Logger(UserCleanupProcessor.name);

  constructor(
    private readonly repo: UsersRepository,
    @InjectQueue(USER_CLEANUP_QUEUE)
    private readonly queue: Queue<HardDeleteJob>,
  ) {
    super();
  }

  onModuleInit(): void {
    setImmediate(() => void this.registerSweepCron());
  }

  private async registerSweepCron(): Promise<void> {
    try {
      // Repeat job 04:00 Europe/Madrid diário. jobId determinístico
      // garante que BullMQ não cria repeats duplicados a cada boot.
      await this.queue.add(
        SWEEP_JOB_NAME,
        { userId: '' },
        {
          jobId: 'cron-sweep',
          repeat: { pattern: '0 4 * * *', tz: 'Europe/Madrid' },
          removeOnComplete: 10,
          removeOnFail: 10,
        },
      );
      this.logger.log(
        `UserCleanup sweep cron registered (0 4 * * * Europe/Madrid)`,
      );
      // Boot-catch-up imediato: cobre users já elegíveis desde o último
      // boot (ex: restart Redis que perdeu delayed jobs pre-S257).
      await this.queue.add(
        SWEEP_JOB_NAME,
        { userId: '' },
        {
          jobId: `sweep-catchup-${Date.now()}`,
          removeOnComplete: 10,
          removeOnFail: 10,
        },
      );
      this.logger.log('UserCleanup boot-catch-up sweep enqueued');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.error(`UserCleanup cron register failed: ${msg}`);
    }
  }

  async sweepAndEnqueue(trigger: string): Promise<number> {
    const threshold = new Date(Date.now() - GRACE_PERIOD_MS);
    const due = await this.repo.findUsersDueForHardDelete(threshold);
    this.logger.log(
      `UserCleanup sweep (${trigger}): ${due.length} users due (threshold=${threshold.toISOString()})`,
    );
    for (const user of due) {
      try {
        await this.queue.add(
          HARD_DELETE_JOB_NAME,
          { userId: user.id },
          {
            // jobId determinístico `hard-delete-<userId>` — BullMQ ignora
            // repeat enqueue atômico. Idempotente sob restart Redis OR
            // sweep diário consecutivo.
            jobId: `hard-delete-${user.id}`,
            attempts: 3,
            backoff: { type: 'exponential', delay: 60_000 },
            removeOnComplete: 100,
            removeOnFail: 50,
          },
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.error(
          `UserCleanup sweep enqueue failed userId=${user.id}: ${msg}`,
        );
      }
    }
    return due.length;
  }

  async process(job: Job<HardDeleteJob>): Promise<void> {
    if (job.name === SWEEP_JOB_NAME) {
      await this.sweepAndEnqueue('bullmq-repeat');
      return;
    }
    if (job.name !== HARD_DELETE_JOB_NAME) return;
    const { userId } = job.data;

    const user = await this.repo.findByIdIgnoreDeleted(userId);
    if (!user) {
      this.logger.warn(
        `UserCleanup skip: user ${userId} not found (idempotent).`,
      );
      return;
    }
    if (!user.deletedAt) {
      this.logger.warn(
        `UserCleanup abort: user ${userId} not soft-deleted — reativação possível.`,
      );
      return;
    }
    const elapsed = Date.now() - user.deletedAt.getTime();
    if (elapsed < GRACE_PERIOD_MS) {
      this.logger.warn(
        `UserCleanup abort: grace period ${elapsed}ms < ${GRACE_PERIOD_MS}ms.`,
      );
      return;
    }

    await this.repo.hardDelete(userId);
    this.logger.log(`UserCleanup done: user ${userId} hard-deleted.`);
  }
}
