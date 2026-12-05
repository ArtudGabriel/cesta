import {
  brandMatch,
  normalize,
  parseOffQuantity,
  pickStrictMatch,
  significantTokens,
  sizeMatch,
  tokensMatch,
  type OffSearchProduct,
} from './off-name-search';

describe('normalize (S277 ADR 0094)', () => {
  it('lowercase + sem acentos + espaços únicos', () => {
    expect(normalize('  Aceite  Virgen  Extra')).toBe('aceite virgen extra');
    expect(normalize('Café con Leche®')).toBe('cafe con leche');
    expect(normalize('ARROZ ¡Bueno!')).toBe('arroz bueno');
  });
});

describe('significantTokens', () => {
  it('top-3 tokens · dropa stopwords e números puros', () => {
    expect(significantTokens('Leche entera Hacendado pack 1L')).toEqual([
      'leche',
      'entera',
      'hacendado',
    ]);
  });

  it('respeita topN=2', () => {
    expect(significantTokens('Galletas María Fontaneda', 2)).toEqual([
      'galletas',
      'maria',
    ]);
  });

  it('nome curto → menos tokens', () => {
    expect(significantTokens('Agua')).toEqual(['agua']);
  });
});

describe('parseOffQuantity', () => {
  it('"1 L" → mls=1000', () => {
    expect(parseOffQuantity('1 L')).toEqual({
      grams: null,
      mls: 1000,
      units: null,
    });
  });

  it('"1,5 L" → mls=1500 (vírgula decimal)', () => {
    expect(parseOffQuantity('1,5 L')).toEqual({
      grams: null,
      mls: 1500,
      units: null,
    });
  });

  it('"500 g" → grams=500', () => {
    expect(parseOffQuantity('500 g')).toEqual({
      grams: 500,
      mls: null,
      units: null,
    });
  });

  it('"500ml" (sem espaço) → mls=500', () => {
    expect(parseOffQuantity('500ml')).toEqual({
      grams: null,
      mls: 500,
      units: null,
    });
  });

  it('"1kg" → grams=1000', () => {
    expect(parseOffQuantity('1kg')).toEqual({
      grams: 1000,
      mls: null,
      units: null,
    });
  });

  it('"6 x 250 g" → grams=1500 (multiplicador)', () => {
    expect(parseOffQuantity('6 x 250 g')).toEqual({
      grams: 1500,
      mls: null,
      units: null,
    });
  });

  it('null/empty/unknown → null', () => {
    expect(parseOffQuantity(null)).toBeNull();
    expect(parseOffQuantity('')).toBeNull();
    expect(parseOffQuantity('aproximadamente')).toBeNull();
    expect(parseOffQuantity('mediano')).toBeNull();
  });
});

describe('sizeMatch', () => {
  it('match exato gram ↔ g', () => {
    const res = sizeMatch(
      { name: 'x', brand: null, packageSize: 500, packageUnit: 'GRAM' },
      '500 g',
    );
    expect(res).toEqual({ ok: true, delta: 0 });
  });

  it('match ±10% liter ↔ L', () => {
    // Product 1L · OFF 1.05L → delta +5% · ok
    const res = sizeMatch(
      { name: 'x', brand: null, packageSize: 1, packageUnit: 'LITER' },
      '1,05 L',
    );
    expect(res.ok).toBe(true);
    expect(res.delta).toBeCloseTo(5, 1);
  });

  it('não bate quando delta > 10%', () => {
    const res = sizeMatch(
      { name: 'x', brand: null, packageSize: 500, packageUnit: 'GRAM' },
      '750 g',
    );
    expect(res.ok).toBe(false);
    expect(res.delta).toBe(50);
  });

  it('unit mismatch (g vs L) → ok false · delta null', () => {
    const res = sizeMatch(
      { name: 'x', brand: null, packageSize: 500, packageUnit: 'GRAM' },
      '1 L',
    );
    expect(res).toEqual({ ok: false, delta: null });
  });

  it('OFF quantity não parseável → ok false · delta null', () => {
    const res = sizeMatch(
      { name: 'x', brand: null, packageSize: 500, packageUnit: 'GRAM' },
      'variable',
    );
    expect(res).toEqual({ ok: false, delta: null });
  });
});

describe('brandMatch', () => {
  it('exato case-insensitive', () => {
    expect(brandMatch('Hacendado', 'Hacendado')).toBe(true);
    expect(brandMatch('hacendado', 'HACENDADO')).toBe(true);
  });

  it('CSV OFF brands → match em qualquer um', () => {
    expect(brandMatch('Hacendado', 'Hacendado,Mercadona')).toBe(true);
    expect(brandMatch('Mercadona', 'Hacendado,Mercadona')).toBe(true);
    expect(brandMatch('Nestlé', 'Hacendado,Mercadona')).toBe(false);
  });

  it('acento normalize', () => {
    expect(brandMatch('Nestlé', 'nestle')).toBe(true);
  });

  it('null product OR off brands → false', () => {
    expect(brandMatch(null, 'Hacendado')).toBe(false);
    expect(brandMatch('Hacendado', null)).toBe(false);
    expect(brandMatch('Hacendado', '')).toBe(false);
  });
});

describe('tokensMatch', () => {
  it('todos top-3 tokens aparecem no OFF name_es → true', () => {
    const off: OffSearchProduct = {
      product_name_es: 'Leche entera brick Hacendado 1 L',
    };
    expect(tokensMatch('Leche entera Hacendado pack 1L', off)).toBe(true);
  });

  it('1 token missing → false', () => {
    const off: OffSearchProduct = {
      product_name_es: 'Leche desnatada brick 1 L',
    };
    expect(tokensMatch('Leche entera Hacendado', off)).toBe(false);
  });

  it('fallback product_name quando name_es ausente', () => {
    const off: OffSearchProduct = {
      product_name: 'Leche entera Hacendado brick 1 L',
    };
    expect(tokensMatch('Leche entera Hacendado', off)).toBe(true);
  });

  it('OFF sem nome → false', () => {
    expect(tokensMatch('Leche entera Hacendado', {})).toBe(false);
  });
});

describe('pickStrictMatch', () => {
  it('ALL 3 passam → match', () => {
    const input = {
      name: 'Leche entera Hacendado',
      brand: 'Hacendado',
      packageSize: 1,
      packageUnit: 'LITER',
    };
    const results: OffSearchProduct[] = [
      {
        code: '8480000123456',
        product_name_es: 'Leche entera brick Hacendado 1L',
        brands: 'Hacendado,Mercadona',
        quantity: '1 L',
      },
    ];
    const match = pickStrictMatch(input, results);
    expect(match?.match.code).toBe('8480000123456');
    expect(match?.score.brand).toBe(true);
    expect(match?.score.tokens).toBe(true);
    expect(match?.score.size).toBe(true);
  });

  it('brand mismatch → null (zero false-positive)', () => {
    const input = {
      name: 'Leche entera Hacendado',
      brand: 'Hacendado',
      packageSize: 1,
      packageUnit: 'LITER',
    };
    const results: OffSearchProduct[] = [
      {
        product_name_es: 'Leche entera brick 1L',
        brands: 'Pascual',
        quantity: '1 L',
      },
    ];
    expect(pickStrictMatch(input, results)).toBeNull();
  });

  it('size mismatch 50% → null', () => {
    const input = {
      name: 'Leche entera Hacendado',
      brand: 'Hacendado',
      packageSize: 1,
      packageUnit: 'LITER',
    };
    const results: OffSearchProduct[] = [
      {
        product_name_es: 'Leche entera brick Hacendado 500ml',
        brands: 'Hacendado',
        quantity: '500ml',
      },
    ];
    expect(pickStrictMatch(input, results)).toBeNull();
  });

  it('tokens missing → null', () => {
    const input = {
      name: 'Galletas María Fontaneda',
      brand: 'Fontaneda',
      packageSize: 300,
      packageUnit: 'GRAM',
    };
    const results: OffSearchProduct[] = [
      {
        product_name_es: 'Galletas chocolate Fontaneda 300g',
        brands: 'Fontaneda',
        quantity: '300 g',
      },
    ];
    expect(pickStrictMatch(input, results)).toBeNull();
  });

  it('percorre results e para no primeiro que passa', () => {
    const input = {
      name: 'Agua mineral Lanjaron',
      brand: 'Lanjaron',
      packageSize: 1.5,
      packageUnit: 'LITER',
    };
    const results: OffSearchProduct[] = [
      // 1º fail (brand diferente)
      {
        product_name_es: 'Agua mineral Lanjaron 1.5L',
        brands: 'Bezoya',
        quantity: '1,5 L',
      },
      // 2º pass
      {
        code: 'MATCH',
        product_name_es: 'Agua mineral Lanjaron botella 1.5L',
        brands: 'Lanjaron',
        quantity: '1,5 L',
      },
    ];
    const match = pickStrictMatch(input, results);
    expect(match?.match.code).toBe('MATCH');
  });
});
