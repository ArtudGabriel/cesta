import { Job, Queue } from 'bullmq';
import {
  GRACE_PERIOD_MS,
  UserCleanupProcessor,
  HardDeleteJob,
} from './user-cleanup.processor';
import { UsersRepository } from './users.repository';

/**
 * Sprint 64 + 257 (ADR 0059): worker user-cleanup GDPR Art.17.
 * - Safety checks (idempotência, reativação, grace period).
 * - Sweep diário idempotente (substitui delayed job 30d).
 */
describe('UserCleanupProcessor', () => {
  let processor: UserCleanupProcessor;
  let repoMock: {
    findByIdIgnoreDeleted: jest.Mock;
    hardDelete: jest.Mock;
    findUsersDueForHardDelete: jest.Mock;
  };
  let queueMock: { add: jest.Mock };

  function fakeJob(data: HardDeleteJob, name = 'hard-delete'): Job<HardDeleteJob> {
    return { name, data } as Job<HardDeleteJob>;
  }

  beforeEach(() => {
    repoMock = {
      findByIdIgnoreDeleted: jest.fn(),
      hardDelete: jest.fn(),
      findUsersDueForHardDelete: jest.fn(),
    };
    queueMock = { add: jest.fn().mockResolvedValue({ id: 'job-id' }) };
    processor = new UserCleanupProcessor(
      repoMock as unknown as UsersRepository,
      queueMock as unknown as Queue<HardDeleteJob>,
    );
    jest.spyOn(processor['logger'], 'log').mockImplementation(() => undefined);
    jest.spyOn(processor['logger'], 'warn').mockImplementation(() => undefined);
    jest.spyOn(processor['logger'], 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.resetAllMocks();
  });

  describe('process (Sprint 64 safety checks)', () => {
    it('job.name != hard-delete → ignora silenciosamente', async () => {
      const job = fakeJob({ userId: 'u1' }, 'other');
      await processor.process(job);
      expect(repoMock.findByIdIgnoreDeleted).not.toHaveBeenCalled();
      expect(repoMock.hardDelete).not.toHaveBeenCalled();
    });

    it('user não encontrado → skip idempotente', async () => {
      repoMock.findByIdIgnoreDeleted.mockResolvedValue(null);
      await processor.process(fakeJob({ userId: 'u1' }));
      expect(repoMock.hardDelete).not.toHaveBeenCalled();
    });

    it('user sem deletedAt → aborta (reativação possível)', async () => {
      repoMock.findByIdIgnoreDeleted.mockResolvedValue({
        id: 'u1',
        deletedAt: null,
      });
      await processor.process(fakeJob({ userId: 'u1' }));
      expect(repoMock.hardDelete).not.toHaveBeenCalled();
    });

    it('grace period não elapsed (<30d) → aborta', async () => {
      const now = new Date();
      repoMock.findByIdIgnoreDeleted.mockResolvedValue({
        id: 'u1',
        deletedAt: new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000),
      });
      await processor.process(fakeJob({ userId: 'u1' }));
      expect(repoMock.hardDelete).not.toHaveBeenCalled();
    });

    it('grace elapsed + soft-deleted → hard-delete chamado', async () => {
      const now = new Date();
      repoMock.findByIdIgnoreDeleted.mockResolvedValue({
        id: 'u1',
        deletedAt: new Date(now.getTime() - 31 * 24 * 60 * 60 * 1000),
      });
      await processor.process(fakeJob({ userId: 'u1' }));
      expect(repoMock.hardDelete).toHaveBeenCalledWith('u1');
    });
  });

  describe('sweepAndEnqueue (Sprint 257 ADR 0059 varredura idempotente)', () => {
    it('enfileira hard-delete pra cada user com deletedAt < now-30d', async () => {
      const now = Date.now();
      repoMock.findUsersDueForHardDelete.mockResolvedValue([
        { id: 'u1', deletedAt: new Date(now - 31 * 24 * 60 * 60 * 1000) },
        { id: 'u2', deletedAt: new Date(now - 45 * 24 * 60 * 60 * 1000) },
      ]);

      const count = await processor.sweepAndEnqueue('test');

      expect(count).toBe(2);
      expect(queueMock.add).toHaveBeenCalledTimes(2);
      const call1 = queueMock.add.mock.calls[0];
      expect(call1[0]).toBe('hard-delete');
      expect(call1[1]).toEqual({ userId: 'u1' });
      expect(call1[2].jobId).toBe('hard-delete-u1');
      // Sem delay (sweep diário cuida do agendamento)
      expect(call1[2].delay).toBeUndefined();
    });

    it('threshold passado ao repo = now - 30d ±1s tolerance', async () => {
      repoMock.findUsersDueForHardDelete.mockResolvedValue([]);
      const before = Date.now();
      await processor.sweepAndEnqueue('test');
      const after = Date.now();
      const thresholdPassed = repoMock.findUsersDueForHardDelete.mock.calls[0][0] as Date;
      expect(thresholdPassed.getTime()).toBeGreaterThanOrEqual(
        before - GRACE_PERIOD_MS - 10,
      );
      expect(thresholdPassed.getTime()).toBeLessThanOrEqual(
        after - GRACE_PERIOD_MS + 10,
      );
    });

    it('zero users elegíveis → zero enqueues + count 0', async () => {
      repoMock.findUsersDueForHardDelete.mockResolvedValue([]);
      const count = await processor.sweepAndEnqueue('test');
      expect(count).toBe(0);
      expect(queueMock.add).not.toHaveBeenCalled();
    });

    it('queue.add falha em 1 user → outros ainda enfileirados (isolado)', async () => {
      repoMock.findUsersDueForHardDelete.mockResolvedValue([
        { id: 'u1', deletedAt: new Date() },
        { id: 'u2', deletedAt: new Date() },
      ]);
      queueMock.add
        .mockRejectedValueOnce(new Error('Redis timeout'))
        .mockResolvedValueOnce({ id: 'job-u2' });

      const count = await processor.sweepAndEnqueue('test');

      expect(count).toBe(2);
      expect(queueMock.add).toHaveBeenCalledTimes(2);
      // u2 ainda tentou mesmo com u1 falhando → isolamento por-user.
    });

    it('idempotência Redis restart: user passou sweep ontem · Redis limpou · hoje re-enqueue mesma lista', async () => {
      // Cenário: S257 migração Redis Upstash → Render KV FREE 2026-12-03.
      // Users soft-deletados 17/11 não foram hard-deletados (delayed jobs perdidos).
      // Sweep diário encontra todos de novo porque `deletedAt < threshold` continua true.
      const soft = [
        { id: 'u1', deletedAt: new Date('2026-11-17T10:00Z') },
        { id: 'u2', deletedAt: new Date('2026-11-17T11:00Z') },
      ];
      repoMock.findUsersDueForHardDelete.mockResolvedValue(soft);

      // Sweep #1 pós-restart
      await processor.sweepAndEnqueue('boot-catch-up');
      expect(queueMock.add).toHaveBeenCalledTimes(2);

      // Sweep #2 no dia seguinte (mesmos users ainda no DB; jobId dedupe
      // BullMQ previne double-process · idempotência atômica).
      await processor.sweepAndEnqueue('cron');
      expect(queueMock.add).toHaveBeenCalledTimes(4);
      // jobId determinístico `hard-delete-<userId>` — BullMQ ignora o
      // segundo add se primeiro ainda pendente.
      const jobIds = queueMock.add.mock.calls.map((c) => c[2].jobId);
      expect(jobIds).toEqual([
        'hard-delete-u1',
        'hard-delete-u2',
        'hard-delete-u1',
        'hard-delete-u2',
      ]);
    });
  });
});
