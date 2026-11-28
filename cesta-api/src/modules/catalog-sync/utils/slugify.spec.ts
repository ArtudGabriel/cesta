/**
 * Sprint 252 (ADR 0056) — slugifyProductIdentity.
 *
 * Fallback de `matchProduct` pós-externalId. Garante que variantes
 * mesmo `brand + display_name` mas sizes diferentes produzem slugs
 * distintos (ex: Coca-Cola 0.33L vs 2L vs 4L).
 */
import { slugifyName, slugifyProductIdentity } from './slugify';

describe('slugifyName (pré-S252, mantido pra uso legado)', () => {
  it('lowercases + strip acentos + dash sep', () => {
    expect(slugifyName('Aceite de oliva virgen extra')).toBe(
      'aceite-de-oliva-virgen-extra',
    );
  });
});

describe('slugifyProductIdentity (Sprint 252 ADR 0056)', () => {
  it('inclui packageSize + packageUnit', () => {
    expect(
      slugifyProductIdentity({
        brand: null,
        name: 'Refresco Coca-Cola',
        packageSize: 4,
        packageUnit: 'LITER',
      }),
    ).toBe('refresco-coca-cola-4liter');
  });

  it('variantes mesmo nome diferentes sizes = slugs distintos', () => {
    const s033 = slugifyProductIdentity({
      brand: null,
      name: 'Refresco Coca-Cola',
      packageSize: 0.33,
      packageUnit: 'LITER',
    });
    const s2 = slugifyProductIdentity({
      brand: null,
      name: 'Refresco Coca-Cola',
      packageSize: 2,
      packageUnit: 'LITER',
    });
    const s4 = slugifyProductIdentity({
      brand: null,
      name: 'Refresco Coca-Cola',
      packageSize: 4,
      packageUnit: 'LITER',
    });
    expect(new Set([s033, s2, s4]).size).toBe(3);
  });

  it('brand null OK (Mercadona não popula brand pra muitos produtos)', () => {
    expect(
      slugifyProductIdentity({
        brand: null,
        name: 'Leche entera Hacendado',
        packageSize: 1,
        packageUnit: 'LITER',
      }),
    ).toBe('leche-entera-hacendado-1liter');
  });

  it('brand preenchido entra no slug', () => {
    expect(
      slugifyProductIdentity({
        brand: 'Hacendado',
        name: 'Pan Bagel',
        packageSize: 0.3,
        packageUnit: 'KILOGRAM',
      }),
    ).toBe('hacendado-pan-bagel-0-3kilogram');
  });
});
