"use client";

import { AlertCircle, Check, Leaf, Trophy, X } from "lucide-react";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { shouldUnoptimizeImage } from "@/lib/image-hosts";
import { cn, formatPrice } from "@/lib/utils";
import { formatUnitPrice } from "../utils/format-unit-price";
import { isHealthyGrade, nutriSortValue } from "./nutri-filters";
import { computeWinnerSets, type Nutrient } from "../utils/nutrition-winner";
import { useLocale } from "@/hooks/use-locale";
import { DietaryBadges } from "./dietary-badges";
import { DietaryWarning } from "./dietary-warning";
import { NutriScoreBadge } from "./nutri-score-badge";
import { NutritionTable } from "./nutrition-table";
import { useDietaryPreferences } from "@/features/profile/hooks/use-dietary-preferences";
import type { Product } from "../types/catalog.types";

export type SortMode = "absolute" | "unit";
export type ViewMode = "prices" | "matrix" | "nutrition";

interface CompareGridProps {
  products: Product[];
  onRemove: (productId: string) => void;
  sortMode?: SortMode;
  viewMode?: ViewMode;
  onSwitchToPrices?: () => void;
  sortByNutri?: boolean;
  onlyHealthy?: boolean;
}

export function CompareGrid({
  products,
  onRemove,
  sortMode = "absolute",
  viewMode = "prices",
  onSwitchToPrices,
  sortByNutri = false,
  onlyHealthy = false,
}: CompareGridProps) {
  const locale = useLocale();
  const t = useTranslations("compare");

  const orderedProducts = useMemo(() => {
    if (!sortByNutri) return products;
    return products
      .slice()
      .sort(
        (a, b) =>
          nutriSortValue(a.nutriScore?.grade) -
          nutriSortValue(b.nutriScore?.grade),
      );
  }, [products, sortByNutri]);

  const eligibleForWinner = orderedProducts.filter((p) => {
    if (sortMode === "absolute") return p.cheapestPrice != null;
    return p.cheapestUnitPrice != null;
  });
  const winnerId = eligibleForWinner
    .slice()
    .sort((a, b) => metric(a, sortMode) - metric(b, sortMode))[0]?.id;

  if (viewMode === "nutrition") {
    const allEmpty = orderedProducts.length > 0 && orderedProducts.every(
      (p) =>
        p.calories === null &&
        p.protein === null &&
        p.fat === null &&
        p.saturatedFat === null &&
        p.carbs === null &&
        p.sugar === null &&
        p.salt === null &&
        p.fiber === null,
    );

    if (allEmpty) {
      return (
        <div className="flex flex-col items-center gap-3 rounded-card bg-white px-6 py-10 text-center shadow-sm">
          <p className="font-display text-base font-bold text-ink">
            {t("nutritionEmptyTitle")}
          </p>
          <p className="max-w-xs text-sm text-muted">
            {t("nutritionEmptySubtitle")}
          </p>
          {onSwitchToPrices && (
            <button
              type="button"
              onClick={onSwitchToPrices}
              className="inline-flex h-11 items-center justify-center rounded-pill bg-cesta-green px-4 text-sm font-medium text-white cursor-pointer"
            >
              {t("nutritionEmptyCta")}
            </button>
          )}
        </div>
      );
    }

    return (
      <NutritionGrid
        products={orderedProducts}
        onRemove={onRemove}
        onlyHealthy={onlyHealthy}
      />
    );
  }

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        {orderedProducts.map((p) => (
          <ProductCompareCard
            key={p.id}
            product={p}
            isWinner={p.id === winnerId}
            onRemove={() => onRemove(p.id)}
            locale={locale}
            sortMode={sortMode}
            onlyHealthy={onlyHealthy}
          />
        ))}
      </div>
      <p className="mt-3 text-center text-xs text-muted">
        {sortMode === "unit"
          ? t("normalizedNoteUnit")
          : t("normalizedNoteAbsolute")}
      </p>
    </>
  );
}

function metric(p: Product, mode: SortMode): number {
  if (mode === "unit") return p.cheapestUnitPrice?.value ?? Infinity;
  return p.cheapestPrice ?? Infinity;
}

function ProductCompareCard({
  product,
  isWinner,
  onRemove,
  locale,
  sortMode,
  onlyHealthy,
}: {
  product: Product;
  isWinner: boolean;
  onRemove: () => void;
  locale: "es" | "pt-BR";
  sortMode: SortMode;
  onlyHealthy: boolean;
}) {
  const cheapestSlug = product.cheapestSupermarketSlug;
  const unitPriceStr = formatUnitPrice(product.cheapestUnitPrice, locale);
  const noUnit = sortMode === "unit" && product.cheapestUnitPrice == null;
  const t = useTranslations("compare");
  const tNutri = useTranslations("catalog.nutriFilters");
  const preferences = useDietaryPreferences();
  const outOfRange = onlyHealthy && !isHealthyGrade(product.nutriScore?.grade);
  const sortedPrices = [...product.prices].sort((a, b) => {
    if (a.isAvailable !== b.isAvailable) return a.isAvailable ? -1 : 1;
    return a.price - b.price;
  });

  return (
    <article className="relative rounded-card bg-white shadow-sm">
      <header className="flex items-start gap-3 p-4">
        <Image
          src={product.imageUrl ?? "/placeholder.webp"}
          alt={product.name}
          width={80}
          height={80}
          unoptimized={shouldUnoptimizeImage(product.imageUrl)}
          className="h-20 w-20 flex-shrink-0 rounded-md bg-surface object-contain"
        />
        <div className="min-w-0 flex-1">
          <h3 className="line-clamp-2 text-sm font-semibold text-ink">
            {product.name}
          </h3>
          {product.brand && (
            <p className="mt-0.5 text-xs text-muted">{product.brand}</p>
          )}
          <div className="mt-1">
            <DietaryWarning product={product} preferences={preferences} />
          </div>
          {product.cheapestPrice != null && (
            <>
              <p className="mt-2 text-lg font-bold text-cesta-green">
                {formatPrice(product.cheapestPrice)}
                <span className="ml-1 text-xs font-normal text-muted">
                  en{" "}
                  {
                    product.prices.find((p) => p.supermarketSlug === cheapestSlug)
                      ?.supermarketName
                  }
                </span>
              </p>
              {unitPriceStr && (
                <p className="text-sm text-muted">{unitPriceStr}</p>
              )}
            </>
          )}
          {noUnit && (
            <span className="mt-2 inline-flex items-center gap-1 rounded-pill bg-neutral-100 px-2 py-0.5 text-[11px] font-semibold text-neutral-500">
              <AlertCircle className="h-3 w-3" /> {t("noUnitComparison")}
            </span>
          )}
          {isWinner && !noUnit && (
            <span className="mt-2 inline-flex items-center gap-1 rounded-pill bg-cesta-green/10 px-2 py-0.5 text-[11px] font-semibold text-cesta-green">
              <Trophy className="h-3 w-3" /> {t("winnerBadge")}
            </span>
          )}
          {outOfRange && (
            <span className="mt-2 ml-1 inline-flex items-center gap-1 rounded-pill bg-coral/15 px-2 py-0.5 text-[11px] font-semibold text-coral">
              <Leaf className="h-3 w-3" /> {tNutri("outOfRange")}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("removeFromComparisonAria")}
          className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>
      </header>

      <ul className="divide-y divide-neutral-100 border-t border-neutral-100">
        {sortedPrices.map((price) => {
          const isCheapest = price.supermarketSlug === cheapestSlug;
          return (
            <li
              key={price.supermarketId}
              className={cn(
                "flex items-center justify-between px-4 py-2 text-sm",
                !price.isAvailable && "opacity-50",
              )}
            >
              <span
                className="inline-flex items-center gap-2 font-medium"
                style={{ color: price.supermarketColor ?? "var(--color-cesta-green)" }}
              >
                <span
                  aria-hidden
                  className="inline-block h-2 w-2 rounded-pill"
                  style={{ backgroundColor: price.supermarketColor ?? "var(--color-cesta-green)" }}
                />
                <span className="text-ink">{price.supermarketName}</span>
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-1",
                  isCheapest && price.isAvailable && "font-bold text-cesta-green",
                  !price.isAvailable && "line-through",
                )}
              >
                {isCheapest && price.isAvailable && (
                  <Check className="h-4 w-4" />
                )}
                {price.isAvailable ? formatPrice(price.price) : "Sin stock"}
              </span>
            </li>
          );
        })}
      </ul>
    </article>
  );
}

function NutritionGrid({
  products,
  onRemove,
  onlyHealthy,
}: {
  products: Product[];
  onRemove: (productId: string) => void;
  onlyHealthy: boolean;
}) {
  const t = useTranslations("compare");
  const winnerSets = useMemo(() => computeWinnerSets(products), [products]);

  return (
    <>
      <div className="grid gap-4 md:grid-cols-2">
        {products.map((p) => (
          <ProductNutritionCard
            key={p.id}
            product={p}
            onRemove={() => onRemove(p.id)}
            winnerNutrients={winnerSets.get(p.id)}
            onlyHealthy={onlyHealthy}
          />
        ))}
      </div>
      <p className="mt-3 text-center text-xs text-muted">{t("nutritionNote")}</p>
      <p className="mt-1 text-center text-[11px] text-neutral-500">
        {t("nutritionLegendBest")}
      </p>
    </>
  );
}

function ProductNutritionCard({
  product,
  onRemove,
  winnerNutrients,
  onlyHealthy,
}: {
  product: Product;
  onRemove: () => void;
  winnerNutrients?: Set<Nutrient>;
  onlyHealthy: boolean;
}) {
  const preferences = useDietaryPreferences();
  const t = useTranslations("compare");
  const tNutri = useTranslations("catalog.nutriFilters");
  const outOfRange = onlyHealthy && !isHealthyGrade(product.nutriScore?.grade);
  return (
    <article className="rounded-card bg-white shadow-sm">
      <header className="flex items-start gap-3 p-4">
        <Image
          src={product.imageUrl ?? "/placeholder.webp"}
          alt={product.name}
          width={48}
          height={48}
          unoptimized={shouldUnoptimizeImage(product.imageUrl)}
          className="h-12 w-12 flex-shrink-0 rounded-md bg-surface object-contain"
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-start gap-2">
            <h3 className="line-clamp-2 flex-1 text-sm font-semibold text-ink">
              {product.name}
            </h3>
            {product.nutriScore && (
              <NutriScoreBadge grade={product.nutriScore.grade} size="md" />
            )}
          </div>
          {product.brand && (
            <p className="mt-0.5 text-xs text-muted">{product.brand}</p>
          )}
          {outOfRange && (
            <span className="mt-1 inline-flex items-center gap-1 rounded-pill bg-coral/15 px-2 py-0.5 text-[11px] font-semibold text-coral">
              <Leaf className="h-3 w-3" /> {tNutri("outOfRange")}
            </span>
          )}
          <div className="mt-1">
            <DietaryWarning product={product} preferences={preferences} />
          </div>
          <div className="mt-2">
            <DietaryBadges product={product} />
          </div>
        </div>
        <button
          type="button"
          onClick={onRemove}
          aria-label={t("removeFromComparisonAria")}
          className="inline-flex h-11 w-11 items-center justify-center rounded-full text-muted hover:bg-surface cursor-pointer"
        >
          <X className="h-5 w-5" />
        </button>
      </header>
      <div className="px-4 pb-4">
        <NutritionTable product={product} compact winnerNutrients={winnerNutrients} />
      </div>
    </article>
  );
}
