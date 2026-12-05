import { HttpStatus, Injectable } from '@nestjs/common';
import { AppException } from '../../common/exceptions/app-exception';
import { getStaleThresholdHoursForSlug } from '../catalog-sync/utils/supermarket-freshness';
import { SupermarketFreshnessDto } from './dtos/supermarket-freshness.dto';
import { SupermarketResponseDto } from './dtos/supermarket-response.dto';
import { SupermarketsRepository } from './supermarkets.repository';

@Injectable()
export class SupermarketsService {
  constructor(private readonly repo: SupermarketsRepository) {}

  async findAll(): Promise<SupermarketResponseDto[]> {
    const items = await this.repo.findAll();
    return items.map(SupermarketResponseDto.fromEntity);
  }

  async findBySlug(slug: string): Promise<SupermarketResponseDto> {
    const sm = await this.repo.findBySlug(slug);
    if (!sm)
      throw new AppException(
        'SUPERMARKETS.NOT_FOUND',
        `Supermarket "${slug}" não encontrado`,
        HttpStatus.NOT_FOUND,
        { slug },
      );
    return SupermarketResponseDto.fromEntity(sm);
  }

  /**
   * Sprint 278b (ADR 0098): status de frescor per-supermarket ativo.
   *
   * Resolve threshold per-slug (ADR 0095 S278 · daily 48h / weekly 192h /
   * unknown 48h), consulta freshCount (within threshold) via 2ª query
   * barata · aggregates.
   *
   * Front-end consome pra:
   *   - Badge "DESACTUALIZADO" global do super (isStale).
   *   - Métricas por super (freshPct · baseline MVP).
   */
  async getFreshness(): Promise<SupermarketFreshnessDto[]> {
    const nowMs = Date.now();
    const rows = await this.repo.findFreshnessStats();

    const withFresh = await Promise.all(
      rows.map(async (row) => {
        const thresholdHours = getStaleThresholdHoursForSlug(row.slug);
        const freshCount =
          row.totalCount > 0
            ? await this.repo.countFreshPrices(row.slug, thresholdHours)
            : 0;
        const freshPct =
          row.totalCount > 0
            ? Math.round((freshCount / row.totalCount) * 10000) / 100
            : null;
        const isStale = row.lastSyncedAt
          ? nowMs - row.lastSyncedAt.getTime() > thresholdHours * 3600 * 1000
          : true;
        const dto: SupermarketFreshnessDto = {
          slug: row.slug,
          name: row.name,
          lastSyncedAt: row.lastSyncedAt
            ? row.lastSyncedAt.toISOString()
            : null,
          thresholdHours,
          totalCount: row.totalCount,
          freshCount,
          freshPct,
          isStale,
        };
        return dto;
      }),
    );
    return withFresh;
  }
}
