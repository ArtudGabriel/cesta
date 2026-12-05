/**
 * Sprint 278b (ADR 0098) — SupermarketsService.getFreshness.
 *
 * Valida agregação per-slug com threshold variável (daily 48h vs weekly
 * 192h) e cálculo freshPct/isStale.
 */
import { SupermarketsService } from './supermarkets.service';
import type {
  SupermarketsRepository,
  SupermarketFreshnessRow,
} from './supermarkets.repository';

function makeRow(
  slug: string,
  name: string,
  lastSyncedAt: Date | null,
  totalCount: number,
): SupermarketFreshnessRow {
  return { slug, name, lastSyncedAt, totalCount };
}

describe('SupermarketsService.getFreshness (S278b ADR 0098)', () => {
  let service: SupermarketsService;
  let repo: {
    findFreshnessStats: jest.Mock;
    countFreshPrices: jest.Mock;
    findAll: jest.Mock;
    findBySlug: jest.Mock;
    findById: jest.Mock;
  };
  const NOW = new Date('2026-12-05T12:00:00.000Z').getTime();
  let dateSpy: jest.SpyInstance;

  beforeEach(() => {
    repo = {
      findFreshnessStats: jest.fn(),
      countFreshPrices: jest.fn(),
      findAll: jest.fn(),
      findBySlug: jest.fn(),
      findById: jest.fn(),
    };
    service = new SupermarketsService(repo as unknown as SupermarketsRepository);
    dateSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => {
    dateSpy.mockRestore();
    jest.clearAllMocks();
  });

  it('super daily fresh: lastSyncedAt 24h ago · threshold 48h · isStale=false', async () => {
    const lastSync = new Date(NOW - 24 * 3600 * 1000); // 24h ago
    repo.findFreshnessStats.mockResolvedValue([
      makeRow('mercadona', 'Mercadona', lastSync, 4000),
    ]);
    repo.countFreshPrices.mockResolvedValue(3850);

    const res = await service.getFreshness();
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({
      slug: 'mercadona',
      name: 'Mercadona',
      thresholdHours: 48,
      totalCount: 4000,
      freshCount: 3850,
      freshPct: 96.25,
      isStale: false,
    });
    expect(repo.countFreshPrices).toHaveBeenCalledWith('mercadona', 48);
  });

  it('super daily stale: lastSyncedAt 72h ago · threshold 48h · isStale=true', async () => {
    const lastSync = new Date(NOW - 72 * 3600 * 1000);
    repo.findFreshnessStats.mockResolvedValue([
      makeRow('dia', 'DIA', lastSync, 1000),
    ]);
    repo.countFreshPrices.mockResolvedValue(0);

    const res = await service.getFreshness();
    expect(res[0].isStale).toBe(true);
    expect(res[0].freshPct).toBe(0);
  });

  it('super weekly (froiz): threshold 192h · lastSyncedAt 5d ago · isStale=false', async () => {
    const lastSync = new Date(NOW - 5 * 24 * 3600 * 1000);
    repo.findFreshnessStats.mockResolvedValue([
      makeRow('froiz', 'Froiz', lastSync, 400),
    ]);
    repo.countFreshPrices.mockResolvedValue(400);

    const res = await service.getFreshness();
    expect(res[0]).toMatchObject({
      slug: 'froiz',
      thresholdHours: 192,
      freshCount: 400,
      freshPct: 100,
      isStale: false,
    });
    expect(repo.countFreshPrices).toHaveBeenCalledWith('froiz', 192);
  });

  it('super weekly (froiz): 9d ago · > 192h · isStale=true', async () => {
    const lastSync = new Date(NOW - 9 * 24 * 3600 * 1000);
    repo.findFreshnessStats.mockResolvedValue([
      makeRow('froiz', 'Froiz', lastSync, 400),
    ]);
    repo.countFreshPrices.mockResolvedValue(0);

    const res = await service.getFreshness();
    expect(res[0].isStale).toBe(true);
  });

  it('super sem prices: totalCount=0 · lastSyncedAt=null · freshPct=null · isStale=true', async () => {
    repo.findFreshnessStats.mockResolvedValue([
      makeRow('eroski', 'Eroski', null, 0),
    ]);

    const res = await service.getFreshness();
    expect(res[0]).toMatchObject({
      slug: 'eroski',
      lastSyncedAt: null,
      totalCount: 0,
      freshCount: 0,
      freshPct: null,
      isStale: true,
    });
    // countFreshPrices NÃO chamado quando totalCount=0 (short-circuit)
    expect(repo.countFreshPrices).not.toHaveBeenCalled();
  });

  it('múltiplos supers: preserva ordem repo + calcula per-slug independente', async () => {
    const lastSyncMercadona = new Date(NOW - 12 * 3600 * 1000);
    const lastSyncFroiz = new Date(NOW - 3 * 24 * 3600 * 1000);
    repo.findFreshnessStats.mockResolvedValue([
      makeRow('aldi', 'Aldi', lastSyncMercadona, 800),
      makeRow('froiz', 'Froiz', lastSyncFroiz, 400),
    ]);
    repo.countFreshPrices
      .mockResolvedValueOnce(800) // aldi
      .mockResolvedValueOnce(400); // froiz

    const res = await service.getFreshness();
    expect(res.map((r) => r.slug)).toEqual(['aldi', 'froiz']);
    expect(res[0].thresholdHours).toBe(48); // aldi daily
    expect(res[1].thresholdHours).toBe(192); // froiz weekly
    expect(res[0].isStale).toBe(false);
    expect(res[1].isStale).toBe(false);
  });

  it('freshPct arredonda a 2 casas decimais', async () => {
    const lastSync = new Date(NOW - 1 * 3600 * 1000);
    repo.findFreshnessStats.mockResolvedValue([
      makeRow('dia', 'DIA', lastSync, 7),
    ]);
    repo.countFreshPrices.mockResolvedValue(3); // 3/7 = 42.857...

    const res = await service.getFreshness();
    expect(res[0].freshPct).toBe(42.86);
  });
});
