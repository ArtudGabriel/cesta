import { NutritionEnrichmentRepository } from './nutrition-enrichment.repository';
import type { PrismaService } from '../../database/prisma.service';

describe('NutritionEnrichmentRepository (S273 AJUSTE ADR 0088 regra #6)', () => {
  let repo: NutritionEnrichmentRepository;
  let prisma: {
    product: { findMany: jest.Mock; update: jest.Mock; count: jest.Mock };
  };

  beforeEach(() => {
    prisma = {
      product: {
        findMany: jest.fn(),
        update: jest.fn(),
        count: jest.fn(),
      },
    };
    repo = new NutritionEnrichmentRepository(prisma as unknown as PrismaService);
  });

  describe('findCandidatesWithEanMissingNutrition', () => {
    it('filtra canonicais ativos com EAN e sem calories; ordena por updatedAt desc', async () => {
      prisma.product.findMany.mockResolvedValueOnce([
        { id: 'p1', ean: '123', name: 'Prod 1' },
      ]);
      const out = await repo.findCandidatesWithEanMissingNutrition(50);
      expect(out).toEqual([{ id: 'p1', ean: '123', name: 'Prod 1' }]);
      const call = prisma.product.findMany.mock.calls[0][0];
      expect(call.where).toMatchObject({
        deletedAt: null,
        canonicalProductId: null,
        ean: { not: null },
        calories: null,
      });
      expect(call.take).toBe(50);
      expect(call.orderBy).toEqual({ updatedAt: 'desc' });
      expect(call.select).toEqual({ id: true, ean: true, name: true });
    });
  });

  describe('updateNutrition', () => {
    it('grava todos os campos de nutrição + nutritionPer=100', async () => {
      prisma.product.update.mockResolvedValueOnce({});
      await repo.updateNutrition('p1', {
        calories: 250,
        protein: 3.5,
        carbs: 10,
        sugar: null,
        fat: 5,
        saturatedFat: null,
        fiber: 1,
        salt: 0.4,
        nutritionPer: 100,
      });
      const call = prisma.product.update.mock.calls[0][0];
      expect(call.where).toEqual({ id: 'p1' });
      expect(call.data).toMatchObject({
        calories: 250,
        protein: 3.5,
        carbs: 10,
        sugar: null,
        fat: 5,
        saturatedFat: null,
        fiber: 1,
        salt: 0.4,
        nutritionPer: 100,
      });
    });
  });

  describe('countCoverage', () => {
    it('3 counts paralelos: total ativos, com nutrição, com EAN (todos sob prices isAvailable)', async () => {
      prisma.product.count
        .mockResolvedValueOnce(4000) // total
        .mockResolvedValueOnce(10) // withNutrition
        .mockResolvedValueOnce(2500); // withEan
      const cov = await repo.countCoverage();
      expect(cov).toEqual({
        totalCanonicalActive: 4000,
        withNutrition: 10,
        withEan: 2500,
      });
      expect(prisma.product.count).toHaveBeenCalledTimes(3);

      const base = {
        deletedAt: null,
        canonicalProductId: null,
        prices: { some: { isAvailable: true, deletedAt: null } },
      };
      expect(prisma.product.count.mock.calls[0][0]).toEqual({ where: base });
      expect(prisma.product.count.mock.calls[1][0]).toEqual({
        where: { ...base, calories: { not: null } },
      });
      expect(prisma.product.count.mock.calls[2][0]).toEqual({
        where: { ...base, ean: { not: null } },
      });
    });

    it('total=0 → pct cálculo pelo caller fica safe (não divide zero)', async () => {
      prisma.product.count
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0)
        .mockResolvedValueOnce(0);
      const cov = await repo.countCoverage();
      expect(cov.totalCanonicalActive).toBe(0);
    });
  });
});

// S273 AJUSTE: audit:repos regra #6 — service não toca PrismaClient direto.
// Grep source file: zero `this.prisma.` fora do constructor import.
describe('NutritionEnrichmentService audit (S273 AJUSTE regra #6)', () => {
  it('src não contém `this.prisma.` (tudo passa pelo repo)', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const fs = require('fs') as typeof import('fs');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const path = require('path') as typeof import('path');
    const src = fs.readFileSync(
      path.join(__dirname, 'nutrition-enrichment.service.ts'),
      'utf-8',
    );
    expect(src).not.toMatch(/this\.prisma\./);
    expect(src).toMatch(/this\.repo\./);
  });
});
