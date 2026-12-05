import { Injectable } from '@nestjs/common';
import { Supermarket } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';

// Sprint 278b (ADR 0098): shape raw por super pra agregação de frescor.
// Service aplica threshold per-slug em memória (varia daily 48h / weekly
// 192h · ADR 0095).
export interface SupermarketFreshnessRow {
  slug: string;
  name: string;
  lastSyncedAt: Date | null;
  totalCount: number;
}

@Injectable()
export class SupermarketsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findAll(): Promise<Supermarket[]> {
    return this.prisma.supermarket.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
    });
  }

  findBySlug(slug: string): Promise<Supermarket | null> {
    return this.prisma.supermarket.findUnique({ where: { slug } });
  }

  findById(id: string): Promise<Supermarket | null> {
    return this.prisma.supermarket.findUnique({ where: { id } });
  }

  /**
   * Sprint 278b (ADR 0098) — frescor per-supermarket.
   *
   * MAX(product_prices.lastSyncedAt) + COUNT(prices ativos+disponíveis)
   * por supermarket ativo. freshCount (within threshold) é calculado em
   * memória pelo service, porque o threshold varia per slug (ADR 0095)
   * e SQL dinâmico pra cada slug ficaria N queries · aqui é 1 pass.
   *
   * LEFT JOIN garante que super sem price retorna totalCount=0 ·
   * lastSyncedAt=null (não desaparece da listagem).
   */
  async findFreshnessStats(): Promise<SupermarketFreshnessRow[]> {
    const rows = await this.prisma.$queryRaw<
      Array<{
        slug: string;
        name: string;
        last_synced_at: Date | null;
        total_count: bigint;
      }>
    >`
      SELECT
        s.slug,
        s.name,
        MAX(pp.last_synced_at) AS last_synced_at,
        COUNT(pp.id) AS total_count
      FROM "supermarkets" s
      LEFT JOIN "product_prices" pp
        ON pp.supermarket_id = s.id
        AND pp.is_available = true
        AND pp.deleted_at IS NULL
      WHERE s.is_active = true
      GROUP BY s.id, s.slug, s.name
      ORDER BY s.name ASC
    `;
    return rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      lastSyncedAt: r.last_synced_at,
      totalCount: Number(r.total_count),
    }));
  }

  /**
   * Sprint 278b (ADR 0098): count de prices "fresh" (lastSyncedAt dentro
   * do threshold em horas) pra 1 supermarket. Separado em 2ª query porque
   * o threshold varia per slug — service orquestra N calls paralelos
   * via Promise.all (N=supermarkets ativos ≤ 6).
   */
  countFreshPrices(supermarketSlug: string, thresholdHours: number): Promise<number> {
    const cutoff = new Date(Date.now() - thresholdHours * 60 * 60 * 1000);
    return this.prisma.productPrice.count({
      where: {
        isAvailable: true,
        deletedAt: null,
        supermarket: { slug: supermarketSlug, isActive: true },
        lastSyncedAt: { gte: cutoff },
      },
    });
  }
}
