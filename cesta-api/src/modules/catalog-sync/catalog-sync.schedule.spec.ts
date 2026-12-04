import {
  DAILY_SYNC_SLUGS,
  FULL_SCHEDULE,
  LEGACY_PER_SLUG_SCHEDULER_IDS,
  MASTER_DAILY_JOB_ID,
  MASTER_SCHEDULE,
  MASTER_WEEKLY_JOB_ID,
  SCHEDULED_CRON_JOB_OPTIONS,
  SCHEDULED_CRON_RETRY_ATTEMPTS,
  SCHEDULED_CRON_RETRY_BACKOFF_MS,
  WEEKLY_SYNC_SLUGS,
  activeSchedule,
} from './catalog-sync.schedule';

describe('catalog-sync schedule (S225 ADR 0033 · S269b ADR 0089 master cron)', () => {
  describe('S269b master cron consolidation', () => {
    it('master daily @ 03:00 CET enfileira mercadona/dia/eroski/lidl/aldi serial', () => {
      const daily = MASTER_SCHEDULE.find((e) => e.jobId === MASTER_DAILY_JOB_ID);
      expect(daily).toBeDefined();
      expect(daily?.cron).toBe('0 3 * * *');
      expect(daily?.slugs).toEqual(['mercadona', 'dia', 'eroski', 'lidl', 'aldi']);
    });

    it('master weekly @ terça 06:00 CET enfileira froiz', () => {
      const weekly = MASTER_SCHEDULE.find((e) => e.jobId === MASTER_WEEKLY_JOB_ID);
      expect(weekly).toBeDefined();
      expect(weekly?.cron).toBe('0 6 * * 2');
      expect(weekly?.slugs).toEqual(['froiz']);
    });

    it('master schedule tem exatamente 2 entries (daily + weekly)', () => {
      expect(MASTER_SCHEDULE).toHaveLength(2);
    });

    it('DAILY_SYNC_SLUGS ordena adapters por footprint memória estimado', () => {
      // Ordem herdada do schedule pré-S269b (mercadona 03 · dia 04:30 · eroski
      // 05 · lidl 06 · aldi 07). Mantém adapters "ricos" primeiro pra que
      // falha transiente deles tenha janela retry maior antes do dia acabar.
      expect(DAILY_SYNC_SLUGS).toEqual(['mercadona', 'dia', 'eroski', 'lidl', 'aldi']);
    });

    it('WEEKLY_SYNC_SLUGS = [froiz]', () => {
      expect(WEEKLY_SYNC_SLUGS).toEqual(['froiz']);
    });

    it('activeSchedule devolve MASTER_SCHEDULE (não FULL_SCHEDULE)', () => {
      expect(activeSchedule()).toBe(MASTER_SCHEDULE);
    });

    it('LEGACY_PER_SLUG_SCHEDULER_IDS cobre os 6 schedulers antigos (podar no boot)', () => {
      expect(LEGACY_PER_SLUG_SCHEDULER_IDS).toEqual([
        'cron-mercadona',
        'cron-dia',
        'cron-eroski',
        'cron-froiz',
        'cron-lidl',
        'cron-aldi',
      ]);
    });
  });

  describe('backward-compat FULL_SCHEDULE (docs/diagnose ADR 0081)', () => {
    it('LIDL + Aldi usam cron diário (ADR 0033 S225 contrato original)', () => {
      const lidl = FULL_SCHEDULE.find((e) => e.slug === 'lidl');
      const aldi = FULL_SCHEDULE.find((e) => e.slug === 'aldi');
      expect(lidl?.cron).toBe('0 6 * * *');
      expect(aldi?.cron).toBe('0 7 * * *');
    });

    it('Froiz mantém cron semanal (terça) — fora escopo S225', () => {
      const froiz = FULL_SCHEDULE.find((e) => e.slug === 'froiz');
      expect(froiz?.cron).toBe('0 6 * * 2');
    });

    it('Mercadona + DIA + Eroski permanecem diários', () => {
      expect(FULL_SCHEDULE.find((e) => e.slug === 'mercadona')?.cron).toBe('0 3 * * *');
      expect(FULL_SCHEDULE.find((e) => e.slug === 'dia')?.cron).toBe('30 4 * * *');
      expect(FULL_SCHEDULE.find((e) => e.slug === 'eroski')?.cron).toBe('0 5 * * *');
    });

    it('slugs aposentados (Carrefour, Alcampo) não aparecem no schedule', () => {
      const slugs = FULL_SCHEDULE.map((e) => e.slug);
      expect(slugs).not.toContain('carrefour');
      expect(slugs).not.toContain('alcampo');
    });
  });

  describe('Sprint 241 #6: retry policy pra scheduled cron jobs', () => {
    it('attempts = 3 (default BullMQ 1 → falha transiente garantia 24h stale)', () => {
      expect(SCHEDULED_CRON_RETRY_ATTEMPTS).toBe(3);
      expect(SCHEDULED_CRON_JOB_OPTIONS.attempts).toBe(3);
    });

    it('backoff exponential 5min → 10min → 20min (max 35min, dentro do ciclo diário)', () => {
      expect(SCHEDULED_CRON_RETRY_BACKOFF_MS).toBe(5 * 60 * 1000);
      expect(SCHEDULED_CRON_JOB_OPTIONS.backoff.type).toBe('exponential');
      expect(SCHEDULED_CRON_JOB_OPTIONS.backoff.delay).toBe(5 * 60 * 1000);
      const totalBackoffMs = SCHEDULED_CRON_RETRY_BACKOFF_MS * (1 + 2 + 4);
      expect(totalBackoffMs).toBeLessThan(60 * 60 * 1000); // < 1h
    });

    it('removeOnComplete/Fail preservados (caps mantidos)', () => {
      expect(SCHEDULED_CRON_JOB_OPTIONS.removeOnComplete).toBe(50);
      expect(SCHEDULED_CRON_JOB_OPTIONS.removeOnFail).toBe(50);
    });
  });
});
