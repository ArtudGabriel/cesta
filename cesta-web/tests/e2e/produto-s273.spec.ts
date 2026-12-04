import { expect, test, type Page } from "@playwright/test";
import { dismissCookieBanner, envelope, fulfillJson } from "./helpers/auth";

/**
 * Sprint 273 — E2E 2 fixes produto roteiro:
 *   (D10 ADR 0087) Equivalente misdirect — card "Equivalente más barato"
 *     mostra subtítulo "Otra marca, mismo tipo y tamaño", linka pra outro
 *     productId (não o canonical dup do atual).
 *   (D11 ADR 0088) Nutrição via OFF — quando `calories != null`, bloco
 *     "Información nutricional" renderiza campos; produto sem calories →
 *     bloco oculto.
 *
 * Mock strategy: route `/api/v1/products/:id` com produtos construídos
 * in-line; zero dependência backend/DB.
 */

type ProductFixture = {
  id: string;
  name: string;
  brand: string | null;
  canonicalProductId: string | null;
  calories: number | null;
  equivalentGroupId: string | null;
  equivalentCount: number;
  cheapestEquivalent: {
    price: number;
    supermarketSlug: string;
    supermarketName: string;
    brand: string | null;
    productId: string;
  } | null;
};

function makeProduct(fx: ProductFixture) {
  return {
    id: fx.id,
    name: fx.name,
    brand: fx.brand,
    imageUrl: null,
    categoryId: null,
    packageSize: 1,
    packageUnit: "LITER",
    comparisonUnit: "LITER",
    calories: fx.calories,
    protein: fx.calories ? 3.2 : null,
    fat: fx.calories ? 1.5 : null,
    saturatedFat: fx.calories ? 0.9 : null,
    carbs: fx.calories ? 4.8 : null,
    sugar: fx.calories ? 4.8 : null,
    salt: fx.calories ? 0.1 : null,
    fiber: fx.calories ? 0 : null,
    nutritionPer: fx.calories ? 100 : null,
    nutriScore: null,
    isVegan: false,
    isVegetarian: true,
    isGlutenFree: true,
    isLactoseFree: false,
    prices: [
      {
        supermarketId: "sm-mercadona",
        supermarketSlug: "mercadona",
        supermarketName: "Mercadona",
        supermarketColor: null,
        price: 1.2,
        unitPrice: null,
        onPromotion: false,
        previousPrice: null,
        isAvailable: true,
        isStale: false,
        lastSyncedAt: "2026-12-04T00:00:00.000Z",
        confidenceScore: 1,
      },
    ],
    cheapestSupermarketSlug: "mercadona",
    cheapestPrice: 1.2,
    cheapestUnitPrice: null,
    isStale: false,
    canonicalProductId: fx.canonicalProductId,
    canonicalGroupSize: 1,
    isSameProduct: false,
    equivalentGroupId: fx.equivalentGroupId,
    equivalentCount: fx.equivalentCount,
    cheapestEquivalent: fx.cheapestEquivalent,
  };
}

async function mockProduct(page: Page, product: ReturnType<typeof makeProduct>) {
  await page.route(`**/api/v1/products/${product.id}`, async (route) => {
    await fulfillJson(route, 200, envelope(product));
  });
}

test.describe("Sprint 273 produto", () => {
  test.beforeEach(async ({ page }) => {
    await dismissCookieBanner(page);
  });

  test("D10 ADR 0087: bloco equivalente mostra subtítulo + linka pra OUTRO produto (não canonical dup)", async ({
    page,
  }) => {
    const current = makeProduct({
      id: "p-leche-hacendado",
      name: "Leche entera Hacendado 1L",
      brand: "Hacendado",
      canonicalProductId: null,
      calories: null,
      equivalentGroupId: "grp-leche",
      equivalentCount: 3,
      cheapestEquivalent: {
        price: 0.95,
        supermarketSlug: "dia",
        supermarketName: "Dia",
        brand: "Dia Láctea",
        productId: "p-leche-dia",
      },
    });
    await mockProduct(page, current);

    await page.goto(`/es/produto/${current.id}`);
    const block = page.getByTestId("equivalent-block");
    await expect(block).toBeVisible();
    await expect(
      page.getByText("Otra marca, mismo tipo y tamaño"),
    ).toBeVisible();
    const link = block.locator("a");
    const href = await link.getAttribute("href");
    expect(href).toBe(`/es/produto/p-leche-dia`);
    expect(href).not.toContain(current.id);
  });

  test("D11 ADR 0088: produto com calories renderiza bloco nutricional", async ({
    page,
  }) => {
    const enriched = makeProduct({
      id: "p-leche-enriched",
      name: "Leche entera Hacendado 1L",
      brand: "Hacendado",
      canonicalProductId: null,
      calories: 65,
      equivalentGroupId: null,
      equivalentCount: 1,
      cheapestEquivalent: null,
    });
    await mockProduct(page, enriched);

    await page.goto(`/es/produto/${enriched.id}`);
    await expect(page.getByText("Información nutricional")).toBeVisible();
    // calorias (65) devem aparecer no bloco
    await expect(page.getByText(/65/).first()).toBeVisible();
  });

  test("D11 ADR 0088: produto sem calories oculta bloco nutricional", async ({
    page,
  }) => {
    const empty = makeProduct({
      id: "p-leche-nocal",
      name: "Leche entera Hacendado 1L",
      brand: "Hacendado",
      canonicalProductId: null,
      calories: null,
      equivalentGroupId: null,
      equivalentCount: 1,
      cheapestEquivalent: null,
    });
    await mockProduct(page, empty);

    await page.goto(`/es/produto/${empty.id}`);
    // Sem calories → NutritionBlock retorna null (guarda existente).
    await expect(page.getByText("Información nutricional")).not.toBeVisible();
  });
});
