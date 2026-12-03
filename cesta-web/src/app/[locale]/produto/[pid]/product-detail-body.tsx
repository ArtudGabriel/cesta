"use client";

import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { CreateAlertButton } from "@/features/alerts/components/create-alert-button";
import { DietaryBadges } from "@/features/catalog/components/dietary-badges";
import { EquivalentBlock } from "@/features/catalog/components/equivalent-block";
import { NutriScoreBadge } from "@/features/catalog/components/nutri-score-badge";
import { NutritionTable } from "@/features/catalog/components/nutrition-table";
import { PackageInfoStrip } from "@/features/catalog/components/package-info-strip";
import { PriceComparisonGrid } from "@/features/catalog/components/price-comparison-grid";
import { PriceHistoryChart } from "@/features/catalog/components/price-history-chart";
import { ProductImage } from "@/features/catalog/components/product-image";
import { SameProductBadge } from "@/features/catalog/components/same-product-badge";
import { StaleBadge } from "@/features/catalog/components/stale-badge";
import { useSupermarkets } from "@/features/catalog/hooks/use-catalog";
import { useLocale } from "@/hooks/use-locale";
import { formatUnitPrice } from "@/features/catalog/utils/format-unit-price";
import { FavoriteToggle } from "@/features/favorites/components/favorite-toggle";
import { ReviewsSection } from "@/features/reviews/components/reviews-section";
import { formatPrice } from "@/lib/utils";
import { useAuthStore } from "@/stores/auth.store";
import type { Product } from "@/features/catalog/types/catalog.types";

export function ProductDetailBody({ product }: { product: Product }) {
  const supermarkets = useSupermarkets();
  const user = useAuthStore((s) => s.user);
  const locale = useLocale();
  const t = useTranslations("product");
  const tNav = useTranslations("nav");

  return (
    <main className="flex-1 pb-16">
      <header className="sticky top-0 z-10 flex items-center gap-3 bg-cream px-4 py-3">
        <Button asChild size="icon" variant="ghost" aria-label={tNav("back")}>
          <Link href="/">
            <ArrowLeft className="h-5 w-5" />
          </Link>
        </Button>
        <h1 className="line-clamp-1 flex-1 font-display text-lg font-bold text-ink">
          {product.name}
        </h1>
        {!user && (
          <Button asChild size="sm" variant="secondary">
            <Link href={`/login?returnUrl=${encodeURIComponent(`/produto/${product.id}`)}`}>
              {tNav("login")}
            </Link>
          </Button>
        )}
        <FavoriteToggle
          productId={product.id}
          returnUrl={`/produto/${product.id}`}
        />
      </header>

      <div className="px-4 pb-4">
        {/*
          Sprint 227 (#3 bundle): ProductImage substitui Image +
          /placeholder.webp. Icone ImageOff + label "Sin foto" quando null/
          onError (host unlisted, 404). Fecha regra Boss: NUNCA skeleton
          infinito pra produto sem foto.
        */}
        <ProductImage
          src={product.imageUrl}
          alt={product.name}
          width={400}
          height={400}
          priority
          className="h-48 w-full rounded-card bg-surface object-contain"
        />

        <div className="mt-4 flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="font-display text-xl font-bold text-ink">
              {product.name}
            </h2>
            {product.brand && (
              <p className="mt-1 text-sm text-muted">{product.brand}</p>
            )}
            {product.packageSize > 0 && (
              <div className="mt-2">
                <PackageInfoStrip
                  packageSize={product.packageSize}
                  packageUnit={product.packageUnit}
                />
              </div>
            )}
          </div>
          {/* Sprint 265-2 (ADR 0076): render NutriScoreBadge mesmo sem
              dado, mostrando "Sem dato" badge. Sem isso o header /produto
              ficava sem sinal nutricional pra 22004/22025 produtos (99.9%). */}
          <NutriScoreBadge
            grade={product.nutriScore?.grade ?? null}
            size="lg"
            fallbackWhenNull
          />
        </div>
        <div className="mt-4">
          {product.cheapestPrice !== null && (
            <div className="mt-3">
              <div className="flex items-baseline gap-2">
                <span className="text-xs text-muted">{t("fromPrice")}</span>
                <span className="text-2xl font-extrabold text-cesta-green">
                  {formatPrice(product.cheapestPrice)}
                </span>
              </div>
              {product.cheapestUnitPrice && (
                <p className="mt-1 text-sm text-muted">
                  {formatUnitPrice(product.cheapestUnitPrice, locale)}
                </p>
              )}
              {product.isStale && (
                <div className="mt-2">
                  <StaleBadge size="md" />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="mt-4">
          <DietaryBadges product={product} />
        </div>
      </div>

      <section className="px-4 py-4">
        <div className="mb-3 flex items-center gap-2">
          <h3 className="font-display text-lg font-bold text-ink">
            {t("pricesHeader")}
          </h3>
          {product.isSameProduct && (
            <SameProductBadge count={product.canonicalGroupSize} size="md" />
          )}
        </div>
        <PriceComparisonGrid prices={product.prices} />
        <EquivalentBlock product={product} />
      </section>

      {user && (
        <section className="px-4 py-2">
          <CreateAlertButton
            productId={product.id}
            supermarkets={supermarkets.data}
          />
        </section>
      )}

      <section className="px-4 py-4">
        <PriceHistoryChart productId={product.id} />
      </section>

      <section className="px-4 py-4">
        <h3 className="mb-3 font-display text-lg font-bold text-ink">
          {t("reviewsHeader")}
        </h3>
        <ReviewsSection productId={product.id} />
      </section>

      <NutritionTable product={product} />
    </main>
  );
}
