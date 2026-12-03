import {
  BANDWIDTH_FRIENDLY_WORKER_OPTIONS,
  CRON_ONLY_WORKER_OPTIONS,
  withBandwidthOptions,
  withCronOnlyOptions,
} from './worker-options';

describe('worker-options (Sprint 213 bandwidth · Sprint 257 ADR 0059 Upstash cost cut)', () => {
  it('BANDWIDTH_FRIENDLY_WORKER_OPTIONS matches ADR 0059 §2 event-driven', () => {
    // Boss 2026-12-03: drainDelay >= 300s + stalledInterval >= 600s (10min).
    expect(BANDWIDTH_FRIENDLY_WORKER_OPTIONS).toEqual({
      drainDelay: 300,
      stalledInterval: 600_000,
    });
  });

  it('CRON_ONLY_WORKER_OPTIONS matches ADR 0059 §2 cron-only', () => {
    expect(CRON_ONLY_WORKER_OPTIONS).toEqual({
      drainDelay: 3600,
      stalledInterval: 1_800_000,
    });
  });

  it('withBandwidthOptions preserva opts extras', () => {
    const merged = withBandwidthOptions({ concurrency: 3 });
    expect(merged.concurrency).toBe(3);
    expect(merged.drainDelay).toBe(300);
    expect(merged.stalledInterval).toBe(600_000);
  });

  it('withBandwidthOptions permite override via extra', () => {
    const merged = withBandwidthOptions({ drainDelay: 120 });
    expect(merged.drainDelay).toBe(120);
    expect(merged.stalledInterval).toBe(600_000);
  });

  it('withBandwidthOptions sem extra retorna só defaults bandwidth', () => {
    const merged = withBandwidthOptions();
    expect(merged).toEqual(BANDWIDTH_FRIENDLY_WORKER_OPTIONS);
  });

  it('withCronOnlyOptions preserva opts extras', () => {
    const merged = withCronOnlyOptions({ concurrency: 1 });
    expect(merged.concurrency).toBe(1);
    expect(merged.drainDelay).toBe(3600);
    expect(merged.stalledInterval).toBe(1_800_000);
  });

  it('withCronOnlyOptions sem extra retorna só defaults cron', () => {
    const merged = withCronOnlyOptions();
    expect(merged).toEqual(CRON_ONLY_WORKER_OPTIONS);
  });
});
