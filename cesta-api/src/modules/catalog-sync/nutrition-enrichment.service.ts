import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { pickUserAgent, IDENTIFIED_UA } from './utils/user-agents';

// Sprint 273 (D11 ADR 0088): enriquecimento nutricional via Open Food Facts.
// Backend consome OFF v2 /api/v2/product/{EAN}; mapeia nutriments 100g pros
// campos Product (calories/protein/carbs/sugar/fat/saturatedFat/fiber/salt).
// nutriScore grade/score é CALCULADO em ProductResponseDto.fromEntity via
// `calculateNutriScore`; esse service só popula o insumo.
//
// Rate-limit: OFF permite 100 req/min pra endpoints do product (UA
// identified). Jitter conservador 500-1500ms entre requests.

const OFF_BASE = 'https://world.openfoodfacts.org/api/v2/product';
const OFF_TIMEOUT_MS = 10_000;
const MIN_JITTER_MS = 500;
const MAX_JITTER_MS = 1500;

export interface OffNutriments {
  'energy-kcal_100g'?: number | string | null;
  proteins_100g?: number | string | null;
  carbohydrates_100g?: number | string | null;
  sugars_100g?: number | string | null;
  fat_100g?: number | string | null;
  'saturated-fat_100g'?: number | string | null;
  fiber_100g?: number | string | null;
  salt_100g?: number | string | null;
}

export interface OffProduct {
  code?: string | null;
  nutriments?: OffNutriments | null;
  // nutriscore_grade reportado por OFF (a-e). Não usamos direto; preferimos
  // recomputar via `calculateNutriScore` sobre os insumos pra manter uma
  // lógica única consistente com o resto do app.
  nutriscore_grade?: string | null;
}

export interface OffResponse {
  status: 0 | 1;
  product?: OffProduct | null;
}

export interface MappedNutrition {
  calories: number | null;
  protein: number | null;
  carbs: number | null;
  sugar: number | null;
  fat: number | null;
  saturatedFat: number | null;
  fiber: number | null;
  salt: number | null;
}

export interface EnrichmentStats {
  scanned: number;
  fetched: number;
  mapped: number;
  updated: number;
  errored: number;
  noEan: number;
  missingAtOff: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/**
 * OFF retorna números como `number | string | ""`. Guard: só aceita número
 * finito; `""` ou `null` ou string não-numérica viram `null`.
 * @internal exportado pra teste.
 */
export function offNumber(v: unknown): number | null {
  if (v == null || v === '') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    const n = Number.parseFloat(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * Mapeia OFF v2 nutriments → campos Product DB. Valores são por 100g/100ml
 * (contrato OFF). Pelo menos 1 valor não-null é necessário para considerar
 * "mapped" (produto com todos null = sem info útil pra enriquecer).
 * @internal exportado pra teste.
 */
export function mapOffToNutrition(
  nutriments: OffNutriments | null | undefined,
): MappedNutrition | null {
  if (!nutriments) return null;
  const mapped: MappedNutrition = {
    calories: offNumber(nutriments['energy-kcal_100g']),
    protein: offNumber(nutriments.proteins_100g),
    carbs: offNumber(nutriments.carbohydrates_100g),
    sugar: offNumber(nutriments.sugars_100g),
    fat: offNumber(nutriments.fat_100g),
    saturatedFat: offNumber(nutriments['saturated-fat_100g']),
    fiber: offNumber(nutriments.fiber_100g),
    salt: offNumber(nutriments.salt_100g),
  };
  const hasAny = Object.values(mapped).some((v) => v != null);
  return hasAny ? mapped : null;
}

@Injectable()
export class NutritionEnrichmentService {
  private readonly logger = new Logger(NutritionEnrichmentService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Fetch OFF v2 product endpoint. Retorna `null` em qualquer falha
   * (HTTP não-2xx, produto status=0, timeout, parse). Caller decide
   * se tenta busca por nome em iteração futura.
   */
  async fetchOffByEan(ean: string): Promise<OffProduct | null> {
    const url = `${OFF_BASE}/${encodeURIComponent(ean)}.json`;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), OFF_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': `${IDENTIFIED_UA} · ${pickUserAgent()}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
      if (!res.ok) return null;
      const body = (await res.json()) as OffResponse;
      if (body.status !== 1 || !body.product) return null;
      return body.product;
    } catch (err) {
      this.logger.debug(
        `OFF fetch ${ean} erro: ${(err as Error).message ?? err}`,
      );
      return null;
    } finally {
      clearTimeout(timeout);
    }
  }

  /**
   * Scan produtos com EAN mas sem nutrição (calories=null) e popula via
   * OFF. dryRun=true: só conta mapeados, não grava. Cap duro por chamada
   * pra evitar blast-radius em prod sem OK user.
   */
  async enrichByEan(opts: {
    limit: number;
    dryRun: boolean;
  }): Promise<EnrichmentStats> {
    const stats: EnrichmentStats = {
      scanned: 0,
      fetched: 0,
      mapped: 0,
      updated: 0,
      errored: 0,
      noEan: 0,
      missingAtOff: 0,
    };

    const candidates = await this.prisma.product.findMany({
      where: {
        deletedAt: null,
        canonicalProductId: null,
        ean: { not: null },
        calories: null,
      },
      select: { id: true, ean: true, name: true },
      take: opts.limit,
      orderBy: { updatedAt: 'desc' },
    });

    stats.scanned = candidates.length;
    this.logger.log(
      `enrichByEan: ${candidates.length} candidatos (limit=${opts.limit} dryRun=${opts.dryRun})`,
    );

    for (const p of candidates) {
      if (!p.ean) {
        stats.noEan += 1;
        continue;
      }
      await sleep(randomInt(MIN_JITTER_MS, MAX_JITTER_MS));
      const off = await this.fetchOffByEan(p.ean);
      if (!off) {
        stats.missingAtOff += 1;
        continue;
      }
      stats.fetched += 1;
      const mapped = mapOffToNutrition(off.nutriments);
      if (!mapped) continue;
      stats.mapped += 1;
      if (opts.dryRun) continue;
      try {
        await this.prisma.product.update({
          where: { id: p.id },
          data: {
            calories: mapped.calories,
            protein: mapped.protein,
            carbs: mapped.carbs,
            sugar: mapped.sugar,
            fat: mapped.fat,
            saturatedFat: mapped.saturatedFat,
            fiber: mapped.fiber,
            salt: mapped.salt,
            nutritionPer: 100,
          },
        });
        stats.updated += 1;
      } catch (err) {
        this.logger.warn(
          `update ${p.id} erro: ${(err as Error).message ?? err}`,
        );
        stats.errored += 1;
      }
    }
    return stats;
  }

  /**
   * Métrica de cobertura: total de produtos canônicos ativos vs. quantos
   * já têm `calories != null` (proxy pra nutrição populada). Usado no
   * PR body antes/depois.
   */
  async coverageSnapshot(): Promise<{
    totalCanonicalActive: number;
    withNutrition: number;
    withEan: number;
    pct: number;
  }> {
    const [total, withNutrition, withEan] = await Promise.all([
      this.prisma.product.count({
        where: {
          deletedAt: null,
          canonicalProductId: null,
          prices: { some: { isAvailable: true, deletedAt: null } },
        },
      }),
      this.prisma.product.count({
        where: {
          deletedAt: null,
          canonicalProductId: null,
          calories: { not: null },
          prices: { some: { isAvailable: true, deletedAt: null } },
        },
      }),
      this.prisma.product.count({
        where: {
          deletedAt: null,
          canonicalProductId: null,
          ean: { not: null },
          prices: { some: { isAvailable: true, deletedAt: null } },
        },
      }),
    ]);
    const pct = total > 0 ? (withNutrition / total) * 100 : 0;
    return { totalCanonicalActive: total, withNutrition, withEan, pct };
  }
}
