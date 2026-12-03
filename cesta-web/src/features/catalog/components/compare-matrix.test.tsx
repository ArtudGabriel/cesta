import { describe, expect, it, vi } from "vitest";
import { fireEvent } from "@testing-library/react";
import { renderWithProviders } from "@/test-utils";
import { CompareMatrix } from "./compare-matrix";
import type { Product } from "../types/catalog.types";

function makeProduct(id: string, name: string, prices: Array<{ slug: string; name: string; price: number; available?: boolean }>): Product {
  return {
    id,
    name,
    brand: null,
    imageUrl: null,
    categoryId: null,
    packageSize: 1,
    packageUnit: "LITER",
    comparisonUnit: "LITER",
    calories: null,
    protein: null,
    fat: null,
    saturatedFat: null,
    carbs: null,
    sugar: null,
    salt: null,
    fiber: null,
    nutritionPer: null,
    nutriScore: null,
    isVegan: false,
    isVegetarian: false,
    isGlutenFree: false,
    isLactoseFree: false,
    prices: prices.map((p) => ({
      supermarketId: p.slug,
      supermarketSlug: p.slug,
      supermarketName: p.name,
      supermarketColor: null,
      price: p.price,
      unitPrice: null,
      onPromotion: false,
      previousPrice: null,
      isAvailable: p.available !== false,
      isStale: false,
      lastSyncedAt: new Date().toISOString(),
      confidenceScore: 1,
    })),
    cheapestSupermarketSlug:
      prices.find((p) => p.available !== false) != null
        ? prices.filter((p) => p.available !== false).sort((a, b) => a.price - b.price)[0]!.slug
        : null,
    cheapestPrice:
      prices.length > 0
        ? Math.min(...prices.filter((p) => p.available !== false).map((p) => p.price))
        : null,
    cheapestUnitPrice: null,
    isStale: false,
    canonicalProductId: null,
    canonicalGroupSize: 1,
    isSameProduct: false,
    equivalentGroupId: null,
    equivalentCount: 1,
  };
}

describe("CompareMatrix (Sprint 131)", () => {
  it("renderiza linha por produto + coluna por supermarket ordenada asc avg", () => {
    const products = [
      makeProduct("p1", "Leche 1L", [
        { slug: "merc", name: "Mercadona", price: 0.95 },
        { slug: "dia", name: "DIA", price: 0.89 },
        { slug: "lidl", name: "LIDL", price: 0.98 },
      ]),
      makeProduct("p2", "Yogur pack 4", [
        { slug: "merc", name: "Mercadona", price: 1.85 },
        { slug: "dia", name: "DIA", price: 1.95 },
        { slug: "lidl", name: "LIDL", price: 1.75 },
      ]),
    ];

    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );

    // Matrix rendered
    getByTestId("compare-matrix");
    getByTestId("compare-matrix-row-p1");
    getByTestId("compare-matrix-row-p2");

    // Cheapest cell p1 = DIA (0.89 < 0.95 < 0.98)
    const p1Dia = getByTestId("compare-matrix-cell-p1-dia");
    expect(p1Dia.getAttribute("data-cheapest")).toBe("true");
    const p1Merc = getByTestId("compare-matrix-cell-p1-merc");
    expect(p1Merc.getAttribute("data-cheapest")).toBeNull();

    // Cheapest cell p2 = LIDL (1.75 < 1.85 < 1.95)
    const p2Lidl = getByTestId("compare-matrix-cell-p2-lidl");
    expect(p2Lidl.getAttribute("data-cheapest")).toBe("true");
  });

  it("supermarkets ordered asc pelo preço médio nos produtos", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "merc", name: "Mercadona", price: 1.0 },
        { slug: "dia", name: "DIA", price: 2.0 },
      ]),
      makeProduct("p2", "Pan", [
        { slug: "merc", name: "Mercadona", price: 1.5 },
        { slug: "dia", name: "DIA", price: 2.5 },
      ]),
    ];

    const { getByTestId, container } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    getByTestId("compare-matrix");

    // Headers em ordem: Merc avg 1.25 < DIA avg 2.25
    const headers = container.querySelectorAll<HTMLElement>(
      '[data-testid^="compare-matrix-col-"]',
    );
    expect(headers.length).toBe(2);
    expect(headers[0].getAttribute("data-testid")).toBe(
      "compare-matrix-col-merc",
    );
    expect(headers[1].getAttribute("data-testid")).toBe(
      "compare-matrix-col-dia",
    );
  });

  it("onRemove chamado ao clicar botão X (scope: desktop table)", () => {
    const products = [
      makeProduct("p1", "Leche", [{ slug: "merc", name: "Mercadona", price: 1 }]),
    ];
    const onRemove = vi.fn();
    // Sprint 239 #13: matrix agora renderiza mobile stack + desktop table em
    // paralelo (visibilidade via media query). Jsdom ignora @media — ambos
    // ficam no DOM. Scope: pegamos o botão dentro do container desktop-only.
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={onRemove} />,
    );
    const table = getByTestId("compare-matrix");
    const removeBtn = table.querySelector(
      'button[aria-label*="Eliminar"],button[aria-label*="Remover"]',
    );
    fireEvent.click(removeBtn as Element);
    expect(onRemove).toHaveBeenCalledWith("p1");
  });

  it("S239 #13: mobile stack renderiza card por produto + aria-label remove", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "merc", name: "Mercadona", price: 1 },
      ]),
      makeProduct("p2", "Pan", [{ slug: "car", name: "Carrefour", price: 2 }]),
    ];
    const onRemove = vi.fn();
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={onRemove} />,
    );
    const mobile = getByTestId("compare-matrix-mobile");
    expect(mobile.querySelector('[data-testid="compare-matrix-mobile-row-p1"]')).not.toBeNull();
    expect(mobile.querySelector('[data-testid="compare-matrix-mobile-row-p2"]')).not.toBeNull();
    const removeBtn = mobile.querySelector(
      '[data-testid="compare-matrix-mobile-row-p1"] button[aria-label*="Eliminar"],[data-testid="compare-matrix-mobile-row-p1"] button[aria-label*="Remover"]',
    );
    fireEvent.click(removeBtn as Element);
    expect(onRemove).toHaveBeenCalledWith("p1");
  });

  it("S239 #13: mobile é hidden sm:block desktop é hidden mobile — ambos presentes no DOM", () => {
    const products = [
      makeProduct("p1", "X", [{ slug: "m", name: "M", price: 1 }]),
    ];
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const mobile = getByTestId("compare-matrix-mobile");
    const table = getByTestId("compare-matrix");
    // Tailwind classes aplicadas direto — asserta semântica, não runtime viewport.
    expect(mobile.className).toContain("sm:hidden");
    expect(table.className).toContain("hidden");
    expect(table.className).toContain("sm:block");
  });

  it("renderiza empty state quando produtos sem preços disponíveis", () => {
    const products = [
      makeProduct("p1", "Leche", []),
    ];
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    getByTestId("compare-matrix-empty");
  });

  // ────────────────────────────────────────────────────────────
  // Sprint 174 — matrix polish
  // ────────────────────────────────────────────────────────────

  it("S174: cheapest cell usa bg-lima/15 + text-cesta-green (§3.3 ganho=Lima)", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "merc", name: "Mercadona", price: 1.0 },
        { slug: "car", name: "Carrefour", price: 1.5 },
      ]),
    ];
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const cheapestCell = getByTestId("compare-matrix-cell-p1-merc");
    expect(cheapestCell.className).toMatch(/bg-lima\/15/);
    expect(cheapestCell.className).toMatch(/text-cesta-green/);
    expect(cheapestCell.getAttribute("data-cheapest")).toBe("true");
  });

  it("S174: unit price secondary cell renderiza quando price.unitPrice presente", () => {
    const products = [
      makeProduct("p1", "Leche 1L", [
        { slug: "merc", name: "Mercadona", price: 1.2 },
      ]),
    ];
    // Override unitPrice via mutating returned product (makeProduct passa null)
    products[0].prices[0] = {
      ...products[0].prices[0],
      unitPrice: { value: 1.2, unit: "L" },
    };
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const unitCell = getByTestId("compare-matrix-cell-unit-p1-merc");
    expect(unitCell.textContent).toContain("1,20");
    expect(unitCell.textContent).toContain("L");
  });

  // ────────────────────────────────────────────────────────────
  // Sprint 245e — colunas "Mismo" + "Equivalente" paralelas ao
  // header "Producto" (desktop) + linhas separadas (mobile card).
  // ────────────────────────────────────────────────────────────

  it("S245e desktop: colunas 'Mismo' + 'Equivalente' aparecem paralelas ao header Producto", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "merc", name: "Mercadona", price: 1 },
      ]),
    ];
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    getByTestId("compare-matrix-header-same");
    getByTestId("compare-matrix-header-equivalent");
    // célula em cada linha também existe (mesmo quando produto não casa).
    getByTestId("compare-matrix-same-p1");
    getByTestId("compare-matrix-equivalent-p1");
  });

  it("S245e desktop: isSameProduct && canonicalGroupSize>1 renderiza badge verde", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "merc", name: "Mercadona", price: 1 },
      ]),
    ];
    products[0].isSameProduct = true;
    products[0].canonicalGroupSize = 3;
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const cell = getByTestId("compare-matrix-same-p1");
    expect(cell.getAttribute("data-state")).toBe("match");
    const badge = getByTestId("compare-matrix-same-badge-p1");
    expect(badge.className).toMatch(/bg-cesta-green/);
    expect(badge.textContent).toContain("Confirmado · 3 supers");
  });

  it("S245e desktop: equivalentGroupId && equivalentCount>1 renderiza badge amarelo", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "merc", name: "Mercadona", price: 1 },
      ]),
    ];
    products[0].equivalentGroupId = "grp_cross";
    products[0].equivalentCount = 4;
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const cell = getByTestId("compare-matrix-equivalent-p1");
    expect(cell.getAttribute("data-state")).toBe("match");
    const badge = getByTestId("compare-matrix-equivalent-badge-p1");
    expect(badge.className).toMatch(/bg-amber/);
    expect(badge.textContent).toContain("4 marcas");
  });

  it("S245e desktop: produto sem mesmo nem equivalente mostra '—' em ambas células", () => {
    const products = [
      makeProduct("p1", "Pan", [
        { slug: "merc", name: "Mercadona", price: 1 },
      ]),
    ];
    const { getByTestId, queryByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const same = getByTestId("compare-matrix-same-p1");
    const equiv = getByTestId("compare-matrix-equivalent-p1");
    expect(same.getAttribute("data-state")).toBe("none");
    expect(equiv.getAttribute("data-state")).toBe("none");
    expect(same.textContent).toContain("—");
    expect(equiv.textContent).toContain("—");
    expect(queryByTestId("compare-matrix-same-badge-p1")).toBeNull();
    expect(queryByTestId("compare-matrix-equivalent-badge-p1")).toBeNull();
  });

  it("S245e mobile: card rende 2 linhas 'Mesmo' + 'Equivalente' antes supermarkets", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "merc", name: "Mercadona", price: 1 },
      ]),
    ];
    products[0].isSameProduct = true;
    products[0].canonicalGroupSize = 2;
    products[0].equivalentGroupId = "grp_eq";
    products[0].equivalentCount = 3;
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const groups = getByTestId("compare-matrix-mobile-groups-p1");
    const same = getByTestId("compare-matrix-mobile-same-p1");
    const equiv = getByTestId("compare-matrix-mobile-equivalent-p1");
    // ambas pertencem ao mesmo bloco 'dl'.
    expect(groups.contains(same)).toBe(true);
    expect(groups.contains(equiv)).toBe(true);
    expect(same.getAttribute("data-state")).toBe("match");
    expect(equiv.getAttribute("data-state")).toBe("match");
    // ordem: 'mismo' vem antes de 'equivalente'.
    const children = Array.from(groups.children);
    expect(children.indexOf(same)).toBeLessThan(children.indexOf(equiv));
  });

  it("S245e mobile: produto standalone mostra '—' em ambas linhas", () => {
    const products = [
      makeProduct("p1", "Pan", [
        { slug: "merc", name: "Mercadona", price: 1 },
      ]),
    ];
    const { getByTestId } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    const same = getByTestId("compare-matrix-mobile-same-p1");
    const equiv = getByTestId("compare-matrix-mobile-equivalent-p1");
    expect(same.getAttribute("data-state")).toBe("none");
    expect(equiv.getAttribute("data-state")).toBe("none");
  });

  it("S174: sort toggle ASC→DESC inverte ordem colunas", () => {
    const products = [
      makeProduct("p1", "Leche", [
        { slug: "cheap", name: "Barato", price: 1.0 },
        { slug: "mid", name: "Médio", price: 2.0 },
        { slug: "exp", name: "Caro", price: 3.0 },
      ]),
    ];
    const { getByTestId, container } = renderWithProviders(
      <CompareMatrix products={products} onRemove={() => undefined} />,
    );
    // ASC: cheap, mid, exp
    let cols = container.querySelectorAll('[data-testid^="compare-matrix-col-"]');
    expect(cols[0].getAttribute("data-testid")).toBe("compare-matrix-col-cheap");
    expect(cols[2].getAttribute("data-testid")).toBe("compare-matrix-col-exp");

    fireEvent.click(getByTestId("compare-matrix-sort-toggle"));
    // DESC: exp, mid, cheap
    cols = container.querySelectorAll('[data-testid^="compare-matrix-col-"]');
    expect(cols[0].getAttribute("data-testid")).toBe("compare-matrix-col-exp");
    expect(cols[2].getAttribute("data-testid")).toBe("compare-matrix-col-cheap");
  });
});
