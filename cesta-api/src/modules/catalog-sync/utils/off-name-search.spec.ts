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

  // S277 AJUSTE Reviewer (#282): `sin`/`con` NÃO são stopwords.
  it('S277 AJUSTE: `sin` preservado (negação nutricional)', () => {
    expect(significantTokens('Yogur Danone sin azucar')).toEqual([
      'yogur',
      'danone',
      'sin',
    ]);
  });

  it('S277 AJUSTE: `con` preservado (negação inversa)', () => {
    expect(significantTokens('Leche Pascual con calcio')).toEqual([
      'leche',
      'pascual',
      'con',
    ]);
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

  // S277 AJUSTE 2 Reviewer (#282): substring includes bug.
  describe('S277 AJUSTE 2: word-boundary (not substring includes)', () => {
    it('`Dia` NÃO casa OFF `Diamante` (substring intocado pre-AJUSTE2)', () => {
      expect(brandMatch('Dia', 'Diamante')).toBe(false);
    });

    it('`Dia` casa OFF `Dia España` (whole-word em multi-word brand)', () => {
      expect(brandMatch('Dia', 'Dia España')).toBe(true);
    });

    it('`Nestle` NÃO casa OFF `Nestleado` (prefixo substring)', () => {
      expect(brandMatch('Nestle', 'Nestleado')).toBe(false);
    });

    it('`Nestle` casa OFF `Nestle,Mercadona` (CSV + exact token)', () => {
      expect(brandMatch('Nestle', 'Nestle,Mercadona')).toBe(true);
    });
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

  // S277 AJUSTE Reviewer (#282): bug negação + substring
  describe('S277 AJUSTE: negação + word-boundary', () => {
    it('sin açúcar (SEM) NÃO casa com OFF "con açúcar" (COM)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Yogur Danone con azucar',
      };
      // Produto "sin" exige token "sin" em OFF; OFF só tem "con"
      expect(tokensMatch('Yogur Danone sin azucar', off)).toBe(false);
    });

    it('sin açúcar casa com OFF "sin açúcar" (negação equivalente)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Yogur Danone sin azucar añadido',
      };
      expect(tokensMatch('Yogur Danone sin azucar', off)).toBe(true);
    });

    it('con calcio NÃO casa com OFF "sin calcio"', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Leche Pascual sin calcio',
      };
      expect(tokensMatch('Leche Pascual con calcio', off)).toBe(false);
    });

    it('word-boundary: token `sin` NÃO casa com "singular" (substring falha)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Yogur Danone singular azucar',
      };
      expect(tokensMatch('Yogur Danone sin azucar', off)).toBe(false);
    });

    it('word-boundary: token `coca` casa com "Coca-Cola" (hífen = boundary)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Coca-Cola zero original',
      };
      // normalize vira "coca cola zero original" → \bcoca\b bate
      expect(tokensMatch('Coca zero original', off)).toBe(true);
    });

    it('word-boundary: token `ral` NÃO casa com "integral" (prefixo substring)', () => {
      // Produto fake pra testar isolado: token `ral` (3 chars · passa min).
      const off: OffSearchProduct = {
        product_name_es: 'Pan integral 500g',
      };
      // Fabricar nome com só `ral` sig token
      expect(tokensMatch('Pan ral grande', off)).toBe(false);
    });
  });

  // S277 AJUSTE 2 Reviewer (#282): top-3 corta qualificador no fim ·
  // exige TODOS tokens significativos.
  describe('S277 AJUSTE 2: todos tokens significativos (não só top-3)', () => {
    it('`Yogur natural Danone sin azucar` NÃO casa OFF `Yogur natural Danone con azucar`', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Yogur natural Danone con azucar',
      };
      // Pre-AJUSTE2: top-3 = yogur, natural, danone · todos presentes
      // em OFF · match TRUE falso-positivo. Pós: ALL inclui sin · OFF
      // tem `con` não `sin` · match FALSE.
      expect(tokensMatch('Yogur natural Danone sin azucar', off)).toBe(false);
    });

    it('`Yogur natural Danone sin azucar` CASA OFF `Yogur natural Danone sin azucar`', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Yogur natural Danone sin azucar añadido 125g',
      };
      expect(tokensMatch('Yogur natural Danone sin azucar', off)).toBe(true);
    });

    it('`Leche semidesnatada Pascual sin lactosa` NÃO casa OFF `... con lactosa`', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Leche semidesnatada Pascual con lactosa 1L',
      };
      expect(
        tokensMatch('Leche semidesnatada Pascual sin lactosa', off),
      ).toBe(false);
    });

    it('`Leche semidesnatada Pascual sin lactosa` CASA OFF com mesmo qualificador', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Leche semidesnatada Pascual sin lactosa 1L',
      };
      expect(
        tokensMatch('Leche semidesnatada Pascual sin lactosa', off),
      ).toBe(true);
    });

    it('topN explícito=3 + AJUSTE 3 simétrico ainda protege contra sin/con mismatch', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Yogur natural Danone con azucar',
      };
      // Caller passa topN=3 (só yogur/natural/danone checados em all-in).
      // Pré-AJUSTE 3 esse legacy caller aceitaria false-positive. Pós-AJUSTE
      // 3: scan simétrico percorre nome completo · produto tem `sin`, OFF
      // tem `con` · qualifier mismatch · reject. Dado saúde protegido mesmo
      // com caller legado.
      expect(
        tokensMatch('Yogur natural Danone sin azucar', off, 3),
      ).toBe(false);
    });
  });

  // S277 AJUSTE 3 Reviewer (#282): checagem simétrica de qualificadores.
  // Qualifier só no OFF (produto não tem) passava pré-AJUSTE 3 porque
  // all-in TRUE. Fix: SYMMETRIC_QUALIFIERS set · ausência em um lado =
  // reject.
  describe('S277 AJUSTE 3: qualificador simétrico (OFF extra → reject)', () => {
    it('`Leche semi` NÃO casa OFF `Leche semi sin lactosa` (qualifier extra OFF)', () => {
      // Produto tokens = [leche, semi] · OFF all-in TRUE pre-AJUSTE 3.
      // Pós: OFF tem `sin` + `lactosa` qualifier · produto não → reject.
      const off: OffSearchProduct = {
        product_name_es: 'Leche semi sin lactosa 1L',
      };
      expect(tokensMatch('Leche semi', off)).toBe(false);
    });

    it('`Pan` NÃO casa OFF `Pan integral` (qualifier integral extra OFF)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Pan integral de centeno 500g',
      };
      expect(tokensMatch('Pan', off)).toBe(false);
    });

    it('`Coca-Cola` NÃO casa OFF `Coca-Cola zero` (qualifier zero extra OFF)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Coca-Cola zero azucares 330ml',
      };
      expect(tokensMatch('Coca-Cola', off)).toBe(false);
    });

    it('qualifier simétrico ambos lados → match (leche semi vs leche semi)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Leche semi desnatada Hacendado 1L',
      };
      // "semi" presente nos dois · "desnatada" extra no OFF reject porque
      // é SYMMETRIC_QUALIFIER. Assert conservador com OFF mínimo.
      const offMinimal: OffSearchProduct = {
        product_name_es: 'Leche semi 1L',
      };
      expect(tokensMatch('Leche semi', offMinimal)).toBe(true);
    });

    it('qualifier só no produto → reject (produto `Pan integral` vs OFF `Pan`)', () => {
      const off: OffSearchProduct = {
        product_name_es: 'Pan de molde 500g',
      };
      // Produto all tokens: pan, integral. OFF tem "pan" mas não "integral".
      // Já reject por all-in (integral ausente no OFF). AJUSTE 3 teste é
      // simétrico redundante aqui mas garante cobertura.
      expect(tokensMatch('Pan integral', off)).toBe(false);
    });

    it('caso benigno: `Yogur natural Danone` casa OFF `Yogur natural Danone 125g` (qualifier natural simétrico)', () => {
      // Regressão AJUSTE 3: `natural` é qualifier presente nos dois · match.
      const off: OffSearchProduct = {
        product_name_es: 'Yogur natural Danone 125g',
      };
      expect(tokensMatch('Yogur natural Danone', off)).toBe(true);
    });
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

  // S277 AJUSTE Reviewer (#282): STRICT rejeita falso-positivo de negação.
  it('S277 AJUSTE: "Yogur sin azucar" NÃO bate OFF "Yogur con azucar"', () => {
    const input = {
      name: 'Yogur Danone sin azucar',
      brand: 'Danone',
      packageSize: 125,
      packageUnit: 'GRAM',
    };
    const results: OffSearchProduct[] = [
      {
        product_name_es: 'Yogur Danone con azucar 125g',
        brands: 'Danone',
        quantity: '125 g',
      },
    ];
    expect(pickStrictMatch(input, results)).toBeNull();
  });

  it('S277 AJUSTE: "Yogur sin azucar" bate OFF "Yogur sin azucar"', () => {
    const input = {
      name: 'Yogur Danone sin azucar',
      brand: 'Danone',
      packageSize: 125,
      packageUnit: 'GRAM',
    };
    const results: OffSearchProduct[] = [
      {
        code: 'OK',
        product_name_es: 'Yogur Danone sin azucar añadido 125g',
        brands: 'Danone',
        quantity: '125 g',
      },
    ];
    const match = pickStrictMatch(input, results);
    expect(match?.match.code).toBe('OK');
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
