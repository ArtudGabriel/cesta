"use client";

import { Shuffle, ArrowRight } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useLocale } from "@/hooks/use-locale";
import { formatPrice } from "@/lib/utils";
import type { Product } from "../types/catalog.types";

/**
 * Sprint 248a (ADR 0046 piloto UI): bloco de detalhe do produto exibindo
 * "Equivalente mais barato" — contraparte do `EquivalentBadge` compacto
 * usado em cards de listagem. Mostra brand + supermercado + preço do
 * membro OUTRO do grupo equivalente mais barato que este produto.
 *
 * Sprint 253: dois ramos de copy conforme comparação atual vs. cheapest
 * outro membro (`product.cheapestPrice` vs `cheapestEquivalent.price`).
 *   - atual MAIS CARO (cheaper outro existe): copy âmbar + link (ramo
 *     histórico S248a).
 *   - atual MAIS BARATO OU IGUAL: copy verde celebratória sem link
 *     (`data-state="cheapest"`); usuário já está no melhor preço do grupo.
 *
 * Render rules:
 *   - `equivalentGroupId == null` OR `equivalentCount <= 1` → não renderiza.
 *     Produto sem grupo (ou grupo de 1) não tem equivalente comparável.
 *   - `cheapestEquivalent == null` → não renderiza (grupo existe mas backend
 *     não achou membro outro ativo; defensivo, não deveria ocorrer na prática).
 *   - `product.cheapestPrice == null` → ramo "cheaper existe" (sem preço atual
 *     comparável, backend ainda aponta um outro preço; mantém UX anterior).
 *
 * GDPR: nome do produto e preço são públicos (zero PII) · `data-sentry-unmask`
 * aplicado pros replays telemetria capturarem contexto do UI sem redigir.
 *
 * Tokens design system (cesta-identidade-visual.md §3.2):
 *   - Âmbar #F59E0B "alertas de preço, urgência moderada": ramo cheaper.
 *   - Verde Cesta "sucesso, economia": ramo already-cheapest (S253).
 * Nunca Tailwind amber-N / green-N (regra memory feedback-code-review-4-mds).
 */
export function EquivalentBlock({ product }: { product: Product }) {
  const t = useTranslations("product");
  const locale = useLocale();
  if (!product.equivalentGroupId || product.equivalentCount <= 1) return null;
  const cheapest = product.cheapestEquivalent;
  if (!cheapest) return null;

  const otherCount = Math.max(0, product.equivalentCount - 1);
  const currentPrice = product.cheapestPrice;
  const isAlreadyCheapest =
    currentPrice != null && currentPrice <= cheapest.price;

  if (isAlreadyCheapest) {
    return (
      <section
        className="mt-4 rounded-card bg-cesta-green/15 p-4 shadow-card"
        data-sentry-unmask
        data-testid="equivalent-block"
        data-count={product.equivalentCount}
        data-state="cheapest"
      >
        <header className="mb-2 flex items-center gap-2 text-cesta-green">
          <Shuffle className="h-4 w-4" aria-hidden />
          <h3 className="font-display text-sm font-bold uppercase tracking-wide">
            {t("equivalentBlockAlreadyCheapestTitle")}
          </h3>
        </header>
        <p className="text-sm text-ink">
          {t("equivalentBlockAlreadyCheapestBody", { count: otherCount })}
        </p>
      </section>
    );
  }

  const priceStr = formatPrice(cheapest.price);

  return (
    <section
      className="mt-4 rounded-card bg-amber/15 p-4 shadow-card"
      data-sentry-unmask
      data-testid="equivalent-block"
      data-count={product.equivalentCount}
      data-state="cheaper-exists"
    >
      <header className="mb-3">
        <div className="flex items-center gap-2 text-amber">
          <Shuffle className="h-4 w-4" aria-hidden />
          <h3 className="font-display text-sm font-bold uppercase tracking-wide">
            {t("equivalentBlockTitle")}
          </h3>
        </div>
        {/* Sprint 273 (D10 ADR 0087): subtítulo explícito evita misdirect —
            user agora sabe que o link vai pra OUTRA marca, mesmo tipo +
            tamanho, não pro mesmo produto noutro mercado. "Mesmo produto
            cross-super" já aparece em `prices[]` (preço por mercado). */}
        <p className="mt-1 text-xs text-ink/70">
          {t("equivalentBlockSubtitle")}
        </p>
      </header>
      <Link
        href={`/${locale}/produto/${cheapest.productId}`}
        className="flex items-start justify-between gap-3 rounded-card bg-white px-3 py-3 shadow-sm transition active:scale-[0.98]"
      >
        <div className="min-w-0 flex-1">
          <p className="truncate font-display text-base font-semibold text-ink">
            {cheapest.brand ?? t("equivalentBlockUnknownBrand")}
          </p>
          <p className="mt-0.5 text-xs text-muted">
            {cheapest.supermarketName}
          </p>
        </div>
        <div className="flex flex-col items-end gap-0.5">
          <span className="font-display text-xl font-extrabold text-cesta-green">
            {priceStr}
          </span>
          <ArrowRight className="h-4 w-4 text-ink" aria-hidden />
        </div>
      </Link>
      {otherCount > 0 && (
        <p className="mt-2 text-xs text-ink/70">
          {t("equivalentBlockCountHint", { count: otherCount })}
        </p>
      )}
    </section>
  );
}
