import { describe, expect, it } from "vitest";
import { shouldUnoptimizeImage } from "./image-hosts";

describe("shouldUnoptimizeImage", () => {
  it("eroski.es subdomains unoptimized", () => {
    expect(
      shouldUnoptimizeImage(
        "https://supermercado.eroski.es/images/1537.jpg",
      ),
    ).toBe(true);
    expect(shouldUnoptimizeImage("https://www.eroski.es/foo.png")).toBe(true);
  });

  it("outros hosts optimized", () => {
    expect(
      shouldUnoptimizeImage(
        "https://froiz.com/cdn-cgi/imagedelivery/abc/desktop",
      ),
    ).toBe(false);
    expect(
      shouldUnoptimizeImage("https://www.dia.es/product_images/foo.jpg"),
    ).toBe(false);
    expect(
      shouldUnoptimizeImage(
        "https://cesta-products.r2.dev/products/abc.webp",
      ),
    ).toBe(false);
  });

  it("src inválido/vazio → false", () => {
    expect(shouldUnoptimizeImage(null)).toBe(false);
    expect(shouldUnoptimizeImage(undefined)).toBe(false);
    expect(shouldUnoptimizeImage("")).toBe(false);
    expect(shouldUnoptimizeImage("not a url")).toBe(false);
  });

  it("eroski.es match é por sufixo (não por substring)", () => {
    expect(
      shouldUnoptimizeImage("https://eroski-fake.example.com/foo.jpg"),
    ).toBe(false);
  });
});
