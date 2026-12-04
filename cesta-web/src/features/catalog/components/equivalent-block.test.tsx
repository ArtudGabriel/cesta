import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { EquivalentBlock } from "./equivalent-block";
import type { Product } from "../types/catalog.types";

const messages = {
  product: {
    equivalentBlockTitle: "Equivalente más barato",
    // S273 D10 ADR 0087: subtítulo explícito "otra marca, mesmo tipo/tamaño".
    equivalentBlockSubtitle: "Otra marca, mismo tipo y tamaño",
    equivalentBlockUnknownBrand: "Marca blanca",
    equivalentBlockCountHint:
      "{count, plural, one {Hay 1 equivalente más} other {Hay # equivalentes más}}",
    equivalentBlockAlreadyCheapestTitle: "Ya es el más barato",
    equivalentBlockAlreadyCheapestBody:
      "{count, plural, =0 {Este producto es el equivalente más barato.} one {Es el más barato · 1 equivalente más caro.} other {Es el más barato · # equivalentes más caros.}}",
  },
};

function makeProduct(overrides: Partial<Product>): Product {
  return {
    id: "p-current",
    name: "Producto actual",
    brand: "MarcaA",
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
    prices: [],
    cheapestSupermarketSlug: null,
    cheapestPrice: null,
    cheapestUnitPrice: null,
    isStale: false,
    canonicalProductId: null,
    canonicalGroupSize: 1,
    isSameProduct: false,
    equivalentGroupId: null,
    equivalentCount: 1,
    cheapestEquivalent: null,
    ...overrides,
  };
}

function renderWithIntl(ui: React.ReactElement) {
  return render(
    <NextIntlClientProvider locale="es" messages={messages}>
      {ui}
    </NextIntlClientProvider>,
  );
}

describe("<EquivalentBlock>", () => {
  it("retorna null quando o produto não tem grupo equivalente", () => {
    const product = makeProduct({
      equivalentGroupId: null,
      equivalentCount: 1,
      cheapestEquivalent: null,
    });
    const { container } = renderWithIntl(<EquivalentBlock product={product} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByTestId("equivalent-block")).toBeNull();
  });

  it("retorna null quando o grupo tem apenas este produto (count = 1)", () => {
    const product = makeProduct({
      equivalentGroupId: "grp_1",
      equivalentCount: 1,
      cheapestEquivalent: null,
    });
    const { container } = renderWithIntl(<EquivalentBlock product={product} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("renderiza bloco cross-super com marca, super, preço e link ao equivalente", () => {
    const product = makeProduct({
      equivalentGroupId: "grp_cross",
      equivalentCount: 3,
      cheapestEquivalent: {
        price: 0.95,
        supermarketSlug: "dia",
        supermarketName: "Dia",
        brand: "Dia Láctea",
        productId: "p-equiv",
      },
    });
    renderWithIntl(<EquivalentBlock product={product} />);
    const block = screen.getByTestId("equivalent-block");
    expect(block).toBeDefined();
    expect(block.getAttribute("data-count")).toBe("3");
    expect(screen.getByText("Equivalente más barato")).toBeDefined();
    // S273 D10 ADR 0087: subtítulo explícito evita misdirect.
    expect(
      screen.getByText("Otra marca, mismo tipo y tamaño"),
    ).toBeDefined();
    expect(screen.getByText("Dia Láctea")).toBeDefined();
    expect(screen.getByText("Dia")).toBeDefined();
    expect(screen.getByText("0,95 €")).toBeDefined();
    // 2 equivalentes a mais (count - 1).
    expect(screen.getByText("Hay 2 equivalentes más")).toBeDefined();
    const link = block.querySelector("a");
    expect(link?.getAttribute("href")).toBe("/es/produto/p-equiv");
  });

  it("marca-branca (brand null) cai pro fallback i18n sem quebrar", () => {
    const product = makeProduct({
      equivalentGroupId: "grp_private",
      equivalentCount: 2,
      cheapestEquivalent: {
        price: 1.09,
        supermarketSlug: "mercadona",
        supermarketName: "Mercadona",
        brand: null,
        productId: "p-hacendado",
      },
    });
    renderWithIntl(<EquivalentBlock product={product} />);
    expect(screen.getByText("Marca blanca")).toBeDefined();
    // single outro membro → count hint = 1 outro equivalente.
    expect(screen.getByText("Hay 1 equivalente más")).toBeDefined();
  });

  // Sprint 253: dois ramos de copy conforme comparação atual vs. cheapest outro.
  describe("S253 copy ramos atual vs. cheapest", () => {
    it("ramo cheaper-exists: atual mais caro → copy âmbar + link (comportamento S248a)", () => {
      const product = makeProduct({
        equivalentGroupId: "grp_cmp",
        equivalentCount: 3,
        cheapestPrice: 1.2,
        cheapestEquivalent: {
          price: 0.95,
          supermarketSlug: "dia",
          supermarketName: "Dia",
          brand: "Dia Láctea",
          productId: "p-equiv",
        },
      });
      renderWithIntl(<EquivalentBlock product={product} />);
      const block = screen.getByTestId("equivalent-block");
      expect(block.getAttribute("data-state")).toBe("cheaper-exists");
      expect(screen.getByText("Equivalente más barato")).toBeDefined();
      expect(screen.getByText("0,95 €")).toBeDefined();
      expect(block.querySelector("a")?.getAttribute("href")).toBe(
        "/es/produto/p-equiv",
      );
      // texto de ramo cheapest NÃO aparece.
      expect(screen.queryByText("Ya es el más barato")).toBeNull();
    });

    it("ramo already-cheapest: atual mais barato → copy verde sem link", () => {
      const product = makeProduct({
        equivalentGroupId: "grp_win",
        equivalentCount: 3,
        cheapestPrice: 0.89,
        cheapestEquivalent: {
          price: 0.95,
          supermarketSlug: "dia",
          supermarketName: "Dia",
          brand: "Dia Láctea",
          productId: "p-equiv",
        },
      });
      renderWithIntl(<EquivalentBlock product={product} />);
      const block = screen.getByTestId("equivalent-block");
      expect(block.getAttribute("data-state")).toBe("cheapest");
      expect(block.getAttribute("data-count")).toBe("3");
      expect(screen.getByText("Ya es el más barato")).toBeDefined();
      expect(
        screen.getByText("Es el más barato · 2 equivalentes más caros."),
      ).toBeDefined();
      // sem link, sem preço do outro, sem título cheaper-exists.
      expect(block.querySelector("a")).toBeNull();
      expect(screen.queryByText("0,95 €")).toBeNull();
      expect(screen.queryByText("Equivalente más barato")).toBeNull();
    });

    it("empate currentPrice === cheapest.price → ramo already-cheapest (<=)", () => {
      const product = makeProduct({
        equivalentGroupId: "grp_tie",
        equivalentCount: 2,
        cheapestPrice: 0.95,
        cheapestEquivalent: {
          price: 0.95,
          supermarketSlug: "dia",
          supermarketName: "Dia",
          brand: "Dia Láctea",
          productId: "p-equiv",
        },
      });
      renderWithIntl(<EquivalentBlock product={product} />);
      expect(
        screen.getByTestId("equivalent-block").getAttribute("data-state"),
      ).toBe("cheapest");
      // count=2 → 1 equivalente mais caro singular.
      expect(
        screen.getByText("Es el más barato · 1 equivalente más caro."),
      ).toBeDefined();
    });

    it("cheapestPrice null → cai no ramo cheaper-exists (preserva UX S248a)", () => {
      const product = makeProduct({
        equivalentGroupId: "grp_null_curr",
        equivalentCount: 2,
        cheapestPrice: null,
        cheapestEquivalent: {
          price: 0.95,
          supermarketSlug: "dia",
          supermarketName: "Dia",
          brand: "Dia Láctea",
          productId: "p-equiv",
        },
      });
      renderWithIntl(<EquivalentBlock product={product} />);
      expect(
        screen.getByTestId("equivalent-block").getAttribute("data-state"),
      ).toBe("cheaper-exists");
    });
  });
});
