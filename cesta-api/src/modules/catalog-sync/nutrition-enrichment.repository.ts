import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';

export interface NutritionCandidate {
  id: string;
  ean: string | null;
  name: string;
}

export interface NutritionCoverage {
  totalCanonicalActive: number;
  withNutrition: number;
  withEan: number;
}

export interface NutritionUpdateData {
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  sugar: number | null;
  fat: number | null;
  saturatedFat: number | null;
  fiber: number | null;
  salt: number | null;
  nutritionPer: number;
}

// Sprint 273 S273 AJUSTE (ADR 0088) — repository pattern (regra #6
// audit:repos): service não toca PrismaClient direto.
@Injectable()
export class NutritionEnrichmentRepository {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Candidatos pro enrichment: canonicais ativos (zero duplicates), com
   * EAN mas sem calories (proxy pra "sem nutrição populada"). Prioriza
   * mais recentemente atualizados — produtos ativos têm maior chance de
   * ter demand real.
   */
  findCandidatesWithEanMissingNutrition(
    limit: number,
  ): Promise<NutritionCandidate[]> {
    return this.prisma.product.findMany({
      where: {
        deletedAt: null,
        canonicalProductId: null,
        ean: { not: null },
        calories: null,
      },
      select: { id: true, ean: true, name: true },
      take: limit,
      orderBy: { updatedAt: 'desc' },
    });
  }

  async updateNutrition(
    productId: string,
    data: NutritionUpdateData,
  ): Promise<void> {
    await this.prisma.product.update({
      where: { id: productId },
      data,
    });
  }

  /**
   * Snapshot de cobertura pro PR body antes/depois. Filtro = produtos
   * canônicos ativos COM price disponível (critério "catálogo visível").
   */
  async countCoverage(): Promise<NutritionCoverage> {
    const baseWhere = {
      deletedAt: null,
      canonicalProductId: null,
      prices: { some: { isAvailable: true, deletedAt: null } },
    };
    const [totalCanonicalActive, withNutrition, withEan] = await Promise.all([
      this.prisma.product.count({ where: baseWhere }),
      this.prisma.product.count({
        where: { ...baseWhere, calories: { not: null } },
      }),
      this.prisma.product.count({
        where: { ...baseWhere, ean: { not: null } },
      }),
    ]);
    return { totalCanonicalActive, withNutrition, withEan };
  }
}
