import { Injectable } from '@nestjs/common';
import { MeasureUnit } from '@prisma/client';
import { calculateUnitPrice } from '../../common/utils/price-normalization';
import { calculateNutriScore } from '../../common/utils/nutri-score';
import {
  resolveIsStale,
  resolveNutriCategory,
} from '../products/dtos/product-response.dto';
import {
  CheapestPriceDto,
  FavoriteResponseDto,
} from './dtos/favorite-response.dto';
import { FavoritesRepository } from './favorites.repository';

interface RawCheapest {
  price: number;
  supermarketSlug: string;
  supermarketName: string;
  lastSyncedAt: Date;
  dbIsStale: boolean;
}

@Injectable()
export class FavoritesService {
  constructor(private readonly repo: FavoritesRepository) {}

  async add(
    userId: string,
    productId: string,
  ): Promise<{ favorite: FavoriteResponseDto; created: boolean }> {
    const existing = await this.repo.findByUserAndProduct(userId, productId);
    if (existing) {
      return { favorite: this.mapBase(existing), created: false };
    }
    const favorite = await this.repo.create(userId, productId);
    return { favorite: this.mapBase(favorite), created: true };
  }

  async remove(userId: string, productId: string): Promise<void> {
    await this.repo.deleteByUserAndProduct(userId, productId);
  }

  async list(userId: string): Promise<FavoriteResponseDto[]> {
    const favorites = await this.repo.listByUserWithProduct(userId);

    return favorites.map((f) => {
      const cheapestRaw = this.pickCheapest(
        f.product.prices.map((p) => ({
          price: Number(p.currentPrice),
          supermarketSlug: p.supermarket.slug,
          supermarketName: p.supermarket.name,
          lastSyncedAt: p.lastSyncedAt,
          dbIsStale: p.isStale,
        })),
      );
      const cheapest: CheapestPriceDto | null = cheapestRaw
        ? {
            price: cheapestRaw.price,
            supermarketSlug: cheapestRaw.supermarketSlug,
            supermarketName: cheapestRaw.supermarketName,
            unitPrice: this.safeUnitPrice(
              cheapestRaw.price,
              Number(f.product.packageSize),
              f.product.packageUnit,
              f.product.comparisonUnit,
            ),
            // Sprint 226 AJUSTE P1: OR coluna DB `isStale` + age-based
            // (cron falhou entre ciclos → coluna fica false mas idade > 48h).
            isStale: resolveIsStale(
              cheapestRaw.dbIsStale,
              cheapestRaw.lastSyncedAt,
              cheapestRaw.supermarketSlug,
            ),
          }
        : null;
      return {
        id: f.id,
        productId: f.productId,
        createdAt: f.createdAt,
        product: {
          id: f.product.id,
          name: f.product.name,
          brand: f.product.brand,
          imageUrl: f.product.imageUrl,
          isVegan: f.product.isVegan,
          isVegetarian: f.product.isVegetarian,
          isGlutenFree: f.product.isGlutenFree,
          isLactoseFree: f.product.isLactoseFree,
          nutriScore: calculateNutriScore({
            calories: f.product.calories ? Number(f.product.calories) : null,
            sugar: f.product.sugar ? Number(f.product.sugar) : null,
            saturatedFat: f.product.saturatedFat
              ? Number(f.product.saturatedFat)
              : null,
            fat: f.product.fat ? Number(f.product.fat) : null,
            salt: f.product.salt ? Number(f.product.salt) : null,
            fiber: f.product.fiber ? Number(f.product.fiber) : null,
            protein: f.product.protein ? Number(f.product.protein) : null,
            nutritionPer: f.product.nutritionPer
              ? Number(f.product.nutritionPer)
              : null,
            comparisonUnit: f.product.comparisonUnit,
            category: resolveNutriCategory(f.product.category?.slug),
          }),
        },
        cheapestPrice: cheapest,
      };
    });
  }

  check(userId: string, productIds: string[]): Promise<string[]> {
    return this.repo.findProductIdsByUser(userId, productIds);
  }

  private mapBase(
    favorite: { id: string; productId: string; createdAt: Date },
  ): FavoriteResponseDto {
    return {
      id: favorite.id,
      productId: favorite.productId,
      createdAt: favorite.createdAt,
    };
  }

  private pickCheapest(prices: RawCheapest[]): RawCheapest | null {
    if (prices.length === 0) return null;
    return prices.reduce((a, b) => (a.price <= b.price ? a : b));
  }

  private safeUnitPrice(
    price: number,
    packageSize: number,
    packageUnit: MeasureUnit,
    comparisonUnit: MeasureUnit,
  ) {
    try {
      return calculateUnitPrice(price, packageSize, packageUnit, comparisonUnit);
    } catch {
      return null;
    }
  }
}
