/**
 * Sprint 180 — regression findSuggestions fuzzy fallback pg_trgm.
 *
 * ADR 0012: ILIKE primeiro (hot path sem typo). Zero matches + q>=3 → fallback
 * raw $queryRaw com similarity() > 0.3 + GIN idx_product_name_trgm +
 * idx_product_brand_trgm. Preserva ordem similarity DESC do raw.
 */
import { ProductsRepository } from './products.repository';
import type { PrismaService } from '../../database/prisma.service';

describe('ProductsRepository.findSuggestions (Sprint 180 fuzzy fallback)', () => {
  let repo: ProductsRepository;
  let prisma: {
    product: {
      findMany: jest.Mock;
    };
    $queryRaw: jest.Mock;
  };

  beforeEach(() => {
    prisma = {
      product: { findMany: jest.fn() },
      $queryRaw: jest.fn(),
    };
    repo = new ProductsRepository(prisma as unknown as PrismaService);
  });

  it('ILIKE path: rows > 0 → retorna scored normal, NÃO chama $queryRaw', async () => {
    prisma.product.findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: 'Leche entera 1L',
        brand: 'Hacendado',
        imageUrl: null,
        prices: [],
      },
    ]);
    const res = await repo.findSuggestions('leche', 8);
    expect(res).toHaveLength(1);
    expect(res[0].id).toBe('p1');
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('fuzzy fallback: rows=[] + q>=3 → $queryRaw trigram + segundo ORM query', async () => {
    prisma.product.findMany
      .mockResolvedValueOnce([]) // ILIKE zero matches
      .mockResolvedValueOnce([
        // Segundo query shape completo
        {
          id: 'p-leche',
          name: 'Leche entera 1L',
          brand: null,
          imageUrl: null,
          prices: [],
        },
      ]);
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p-leche' }]);

    const res = await repo.findSuggestions('lecge', 8);
    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    expect(res).toHaveLength(1);
    expect(res[0].id).toBe('p-leche');
  });

  it('fuzzy fallback: q<3 char NÃO dispara $queryRaw (ILIKE vazio fica vazio)', async () => {
    prisma.product.findMany.mockResolvedValueOnce([]);
    const res = await repo.findSuggestions('ab', 8);
    expect(res).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('fuzzy fallback: $queryRaw retorna [] → retorna [] sem erro', async () => {
    prisma.product.findMany.mockResolvedValueOnce([]);
    prisma.$queryRaw.mockResolvedValueOnce([]);
    const res = await repo.findSuggestions('xyz987', 8);
    expect(res).toEqual([]);
  });

  it('fuzzy fallback: preserva ordem similarity DESC do raw', async () => {
    prisma.product.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'p-b', name: 'Yogur B', brand: null, imageUrl: null, prices: [] },
        { id: 'p-a', name: 'Yogur A', brand: null, imageUrl: null, prices: [] },
      ]);
    // Raw retorna A primeiro (similarity maior)
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p-a' }, { id: 'p-b' }]);
    const res = await repo.findSuggestions('yogrt', 8);
    // Ordem preservada do raw: A primeiro
    expect(res.map((r) => r.id)).toEqual(['p-a', 'p-b']);
  });

  // Sprint 185 — rerank determinístico (S182 P3 nit: lecge→Lechuga top1 Leche #2).
  // O boost3 "short direct-typo" (LEFT(first_word,3)=LEFT(q,3) + |len diff|<=1)
  // + tiebreak char_length ASC + alfabético é SQL-side; esses specs cobrem o
  // contrato acima dele (preservação da ordem retornada pelo raw).
  // Sprint 187 (nit S185 P3 a): spec valida SQL contract que compõe o rerank
  // (não só pass-through da ordem retornada). Quebra se S188+ remover/renomear
  // boost CASE, tiebreak columns ou cap LEAST.
  it('fuzzy fallback S187: SQL rerank inclui 3 boosts + LEAST cap + tiebreak', async () => {
    prisma.product.findMany
      .mockResolvedValueOnce([]) // ILIKE zero
      .mockResolvedValueOnce([
        { id: 'p1', name: 'Leche entera 1L', brand: null, imageUrl: null, prices: [] },
      ]);
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p1' }]);

    await repo.findSuggestions('lecge', 8);

    expect(prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const [strings] = prisma.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = Array.from(strings).join(' ');

    // Baseline fuzzy: word_similarity em name + brand, threshold 0.3
    expect(sql).toMatch(/word_similarity\(/);
    expect(sql).toMatch(/> 0\.3/);
    expect(sql).toMatch(/GREATEST\(/);

    // Boost (a) prefix exact: LOWER LIKE '%' prefix + regex boundary
    expect(sql).toMatch(/LOWER\("name"\) LIKE LOWER\(/);

    // Boost (b) first-word word_similarity >= 0.5
    expect(sql).toMatch(/SPLIT_PART\("name", ' ', 1\)/);
    expect(sql).toMatch(/>= 0\.5/);

    // Boost (c) S185 short direct-typo: LEFT(first_word,3) + ABS len diff <=1
    expect(sql).toMatch(/LEFT\(LOWER\(SPLIT_PART/);
    expect(sql).toMatch(/ABS\(char_length\(SPLIT_PART/);
    expect(sql).toMatch(/<= 1/);

    // Boost cap S187: LEAST(..., 1.0) envolvendo soma dos 3 boosts
    expect(sql).toMatch(/\+ LEAST\(/);
    expect(sql).toMatch(/, 1\.0\)/);

    // Tiebreak S185: char_length ASC, name ASC
    expect(sql).toMatch(/char_length\("name"\) ASC/);
    expect(sql).toMatch(/"name" ASC/);

    // DESC score + LIMIT bound
    expect(sql).toMatch(/\) DESC,/);
    expect(sql).toMatch(/LIMIT/);
  });

  // Sprint 279b (ADR 0097): EXISTS correlated subquery exige supermarket
  // ativo. Pre-S279b trigram fallback vazava produtos com prices em super
  // retired (alcampo/carrefour). /products/suggest?q=alcampo retornava
  // 2 produtos ALCAMPO · include CANONICAL_INCLUDE.prices filtrava via
  // PRICE_WHERE (isActive=true) · response saía prices=[].
  it('S279b: $queryRaw EXISTS inclui JOIN supermarkets ON is_active=true', async () => {
    prisma.product.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          id: 'p1',
          name: 'Papel higiénico Alcampo',
          brand: null,
          imageUrl: null,
          prices: [],
        },
      ]);
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p1' }]);

    await repo.findSuggestions('alcampo', 8);
    const [strings] = prisma.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = Array.from(strings).join(' ');

    // Ambos EXISTS branches (canonical + duplicate) exigem supermarket ativo
    expect(sql).toMatch(/JOIN "supermarkets" s ON s\."id" = pp\."supermarket_id"/);
    expect(sql).toMatch(/s\."is_active" = true/);
    // Count: 2 ocorrências de JOIN supermarkets (canonical EXISTS + duplicate EXISTS)
    const joinMatches = sql.match(/JOIN "supermarkets" s/g) ?? [];
    expect(joinMatches.length).toBe(2);
    const isActiveMatches = sql.match(/s\."is_active" = true/g) ?? [];
    expect(isActiveMatches.length).toBe(2);
  });

  // Sprint 187 (nit S185 P3 a cont.): valida interpolação de valores no raw tag.
  // Mock recebe (strings, ...values) — garante query q entra como param + take.
  it('fuzzy fallback S187: $queryRaw recebe q + take como interpolações', async () => {
    prisma.product.findMany
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        { id: 'p1', name: 'Leche entera 1L', brand: null, imageUrl: null, prices: [] },
      ]);
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p1' }]);

    await repo.findSuggestions('lecge', 5);

    const call = prisma.$queryRaw.mock.calls[0];
    const values = (call as unknown[]).slice(1);
    // q aparece 6x no SQL (where name, where brand, GREATEST name, GREATEST brand,
    // LIKE boost, word_sim boost (b), LEFT boost (c) etc.); take 1x. Checa presença.
    expect(values).toContain('lecge');
    // take = min(limit*2, 40) pra sampling ampliado antes do rerank client-side
    expect(values).toContain(10);
  });

  it('fuzzy fallback S185: honra ordem raw com 3 candidatos (lecge→Leche top sobre Lechuga)', async () => {
    prisma.product.findMany
      .mockResolvedValueOnce([]) // ILIKE zero
      .mockResolvedValueOnce([
        {
          id: 'p-lechuga',
          name: 'Lechuga iceberg 500g',
          brand: null,
          imageUrl: null,
          prices: [],
        },
        {
          id: 'p-leche',
          name: 'Leche entera 1L',
          brand: null,
          imageUrl: null,
          prices: [],
        },
        {
          id: 'p-lechon',
          name: 'Lechón asado',
          brand: null,
          imageUrl: null,
          prices: [],
        },
      ]);
    // Raw ORDER BY (score + boosts) DESC, char_length ASC, name ASC:
    // - Leche (len 5, diff 0) boost3 fires + word_sim boost2 fires → top
    // - Lechón (len 6, diff 1) boost3 fires mas word_sim first_word ~0.3 → #2
    // - Lechuga (len 7, diff 2) boost3 NÃO fires → #3
    prisma.$queryRaw.mockResolvedValueOnce([
      { id: 'p-leche' },
      { id: 'p-lechon' },
      { id: 'p-lechuga' },
    ]);

    const res = await repo.findSuggestions('lecge', 8);
    expect(res.map((r) => r.id)).toEqual(['p-leche', 'p-lechon', 'p-lechuga']);
  });
});

// ────────────────────────────────────────────────────────────────────
// Sprint 228 #7 — multi-token tokenize AND-of-OR em findSuggestions +
// findForSearch. Bug user: busca "coca zero" retornava vazio porque
// single ILIKE '%coca zero%' não achava "Coca-Cola Zero Azucar 2L"
// (hyphen + "Cola " entre). Tokenize + AND resolve sem pg_trgm.
// ────────────────────────────────────────────────────────────────────

describe('ProductsRepository multi-token tokenize (Sprint 228 #7)', () => {
  let repo: ProductsRepository;
  let prisma: {
    product: {
      findMany: jest.Mock;
      count: jest.Mock;
      findFirst: jest.Mock;
    };
    category: { findFirst: jest.Mock };
    $queryRaw: jest.Mock;
  };

  beforeEach(() => {
    prisma = {
      product: {
        findMany: jest.fn(),
        count: jest.fn(),
        findFirst: jest.fn(),
      },
      category: { findFirst: jest.fn() },
      $queryRaw: jest.fn(),
    };
    repo = new ProductsRepository(prisma as unknown as PrismaService);
  });

  it('findSuggestions "coca zero": tokenize → AND com 2 tokens; cada token OR(name,brand) [S244 nested AND]', async () => {
    prisma.product.findMany.mockResolvedValueOnce([
      {
        id: 'p-coca',
        name: 'Coca-Cola Zero Azucar 2L',
        brand: 'Coca-Cola',
        imageUrl: null,
        prices: [],
        duplicates: [],
      },
    ]);
    const res = await repo.findSuggestions('coca zero', 8);
    expect(res).toHaveLength(1);
    expect(res[0].id).toBe('p-coca');
    // S244 (ADR 0044): outer AND = [tokens-wrapper, price-existence-OR].
    // tokens-wrapper = {AND: [{OR: tok1}, {OR: tok2}]} pro multi-token.
    const call = prisma.product.findMany.mock.calls[0][0];
    expect(call.where.AND).toHaveLength(2);
    expect(call.where.AND[0].AND).toHaveLength(2);
    expect(call.where.AND[0].AND[0].OR).toEqual([
      { name: { contains: 'coca', mode: 'insensitive' } },
      { brand: { contains: 'coca', mode: 'insensitive' } },
    ]);
    expect(call.where.AND[0].AND[1].OR).toEqual([
      { name: { contains: 'zero', mode: 'insensitive' } },
      { brand: { contains: 'zero', mode: 'insensitive' } },
    ]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('findSuggestions "coca": single-token → legado OR(name,brand) preservado dentro de AND[0] (S244)', async () => {
    prisma.product.findMany.mockResolvedValueOnce([
      {
        id: 'p-coca',
        name: 'Coca-Cola 2L',
        brand: 'Coca-Cola',
        imageUrl: null,
        prices: [],
        duplicates: [],
      },
    ]);
    await repo.findSuggestions('coca', 8);
    const call = prisma.product.findMany.mock.calls[0][0];
    // S244 (ADR 0044): name/brand OR fica em AND[0]; price-existence OR em AND[1].
    expect(call.where.AND).toHaveLength(2);
    expect(call.where.AND[0].OR).toEqual([
      { name: { contains: 'coca', mode: 'insensitive' } },
      { brand: { contains: 'coca', mode: 'insensitive' } },
    ]);
  });

  it('findSuggestions "  coca   zero  milka  ": trim + split por whitespace múltiplos tokens', async () => {
    prisma.product.findMany.mockResolvedValueOnce([]);
    prisma.$queryRaw.mockResolvedValueOnce([]);
    await repo.findSuggestions('  coca   zero  milka  ', 8);
    const call = prisma.product.findMany.mock.calls[0][0];
    // S244 (ADR 0044): tokens wrapped em AND[0].AND (helper retorna AND
    // multi-token); price-existence OR em AND[1].
    expect(call.where.AND).toHaveLength(2);
    expect(call.where.AND[0].AND).toHaveLength(3);
    expect(call.where.AND[0].AND[0].OR[0]).toEqual({
      name: { contains: 'coca', mode: 'insensitive' },
    });
    expect(call.where.AND[0].AND[1].OR[0]).toEqual({
      name: { contains: 'zero', mode: 'insensitive' },
    });
    expect(call.where.AND[0].AND[2].OR[0]).toEqual({
      name: { contains: 'milka', mode: 'insensitive' },
    });
  });

  it('findForSearch "coca zero": mesma tokenização aplicada', async () => {
    prisma.product.findMany.mockResolvedValueOnce([
      {
        id: 'p-coca',
        name: 'Coca-Cola Zero Azucar 2L',
        imageUrl: null,
        prices: [{ currentPrice: 1.89 }],
        duplicates: [],
      },
    ]);
    prisma.product.count.mockResolvedValueOnce(1);
    const res = await repo.findForSearch('coca zero', 10);
    expect(res.items).toHaveLength(1);
    expect(res.items[0].id).toBe('p-coca');
    expect(res.total).toBe(1);
    const call = prisma.product.findMany.mock.calls[0][0];
    // S244: AND[0] = {AND: [token1, token2]}, AND[1] = price-existence OR.
    expect(call.where.AND).toHaveLength(2);
    expect(call.where.AND[0].AND).toHaveLength(2);
    expect(call.where.deletedAt).toBeNull();
  });

  it('findSuggestions "": query vazia → match-nothing guard (sem explodir)', async () => {
    prisma.product.findMany.mockResolvedValueOnce([]);
    const res = await repo.findSuggestions('', 8);
    expect(res).toEqual([]);
    const call = prisma.product.findMany.mock.calls[0][0];
    // S244: helper retorna {id: '__none__'} wrapped em AND[0].
    expect(call.where.AND[0].id).toBe('__none__');
  });

  describe('Sprint 243b + 244: exclui produto sem price ativo (public endpoints)', () => {
    // S270 AJUSTE Reviewer: BASE_PRICE_EXISTENCE inclui supermarket.isActive
    // em TODAS as 3 queries de leitura pública (findForSearch · findSuggestions
    // · findManyWithPrices). /products/search?q=alcampo e
    // /products/suggest?q=alcampo não vazam mais produtos retired.
    const expectedPriceExistenceOr = [
      {
        prices: {
          some: {
            isAvailable: true,
            deletedAt: null,
            supermarket: { isActive: true },
          },
        },
      },
      {
        duplicates: {
          some: {
            deletedAt: null,
            prices: {
              some: {
                isAvailable: true,
                deletedAt: null,
                supermarket: { isActive: true },
              },
            },
          },
        },
      },
    ];

    it('findForSearch: where.AND[1].OR union + canonical-only + supermarket.isActive (S270 AJUSTE)', async () => {
      prisma.product.findMany.mockResolvedValueOnce([]);
      prisma.product.count.mockResolvedValueOnce(0);
      await repo.findForSearch('leche', 10);
      const call = prisma.product.findMany.mock.calls[0][0];
      expect(call.where.canonicalProductId).toBeNull();
      expect(call.where.AND[1].OR).toEqual(expectedPriceExistenceOr);
    });

    it('findSuggestions: where.AND[1].OR union + canonical-only + supermarket.isActive (S270 AJUSTE)', async () => {
      // ILIKE primeiro path (rows > 0) — evita cair no trgm raw query.
      prisma.product.findMany.mockResolvedValueOnce([
        {
          id: 'p1',
          name: 'Leche entera 1L',
          brand: 'Hacendado',
          imageUrl: null,
          prices: [],
          duplicates: [],
        },
      ]);
      await repo.findSuggestions('leche', 8);
      const call = prisma.product.findMany.mock.calls[0][0];
      expect(call.where.canonicalProductId).toBeNull();
      expect(call.where.AND[1].OR).toEqual(expectedPriceExistenceOr);
    });

    it('findManyWithPrices: inclui supermarket.isActive em promo + recent branches (S270 AJUSTE)', async () => {
      prisma.product.findMany.mockResolvedValue([]);
      await repo.findManyWithPrices(100);
      // 2 queries em Promise.all: [0] promo, [1] recent
      const promoWhere = prisma.product.findMany.mock.calls[0][0].where;
      const recentWhere = prisma.product.findMany.mock.calls[1][0].where;
      expect(promoWhere.prices.some.supermarket).toEqual({ isActive: true });
      expect(promoWhere.prices.some.previousPrice).toEqual({ not: null });
      expect(recentWhere.prices.some.supermarket).toEqual({ isActive: true });
    });

    it('findMany sem filtros adicionais: where.AND[0].OR union + canonical-only (S244 ADR 0044) + supermarket.isActive (S270 ADR 0091)', async () => {
      prisma.product.findMany.mockResolvedValueOnce([]);
      prisma.product.count.mockResolvedValueOnce(0);
      await repo.findMany({
        skip: 0,
        limit: 20,
        page: 1,
      } as any);
      const call = prisma.product.findMany.mock.calls[0][0];
      expect(call.where.canonicalProductId).toBeNull();
      // S270 (ADR 0091): supermarket.isActive=true sempre, mesmo sem slug filter.
      expect(call.where.AND[0].OR).toEqual([
        {
          prices: {
            some: {
              isAvailable: true,
              deletedAt: null,
              supermarket: { isActive: true },
            },
          },
        },
        {
          duplicates: {
            some: {
              deletedAt: null,
              prices: {
                some: {
                  isAvailable: true,
                  deletedAt: null,
                  supermarket: { isActive: true },
                },
              },
            },
          },
        },
      ]);
    });

    it('findMany com supermarket filter: aperta price-existence OR + slug + isActive (S270 ADR 0091)', async () => {
      prisma.product.findMany.mockResolvedValueOnce([]);
      prisma.product.count.mockResolvedValueOnce(0);
      await repo.findMany({
        skip: 0,
        limit: 20,
        page: 1,
        supermarket: 'mercadona',
      } as any);
      const call = prisma.product.findMany.mock.calls[0][0];
      // S244 (ADR 0044): OR union em AND[0]; self + duplicates recebem o
      // mesmo priceFilters (supermarket.slug + isActive=true).
      expect(call.where.AND[0].OR).toEqual([
        {
          prices: {
            some: {
              isAvailable: true,
              deletedAt: null,
              supermarket: { isActive: true, slug: 'mercadona' },
            },
          },
        },
        {
          duplicates: {
            some: {
              deletedAt: null,
              prices: {
                some: {
                  isAvailable: true,
                  deletedAt: null,
                  supermarket: { isActive: true, slug: 'mercadona' },
                },
              },
            },
          },
        },
      ]);
    });

    it('findMany com onPromotion: aperta price-existence OR mantendo onPromotion em ambos lados', async () => {
      prisma.product.findMany.mockResolvedValueOnce([]);
      prisma.product.count.mockResolvedValueOnce(0);
      await repo.findMany({
        skip: 0,
        limit: 20,
        page: 1,
        onPromotion: true,
      } as any);
      const call = prisma.product.findMany.mock.calls[0][0];
      // S244 (ADR 0044): priceFilters aplicado em self.prices.some E em
      // duplicates.some.prices.some.
      const selfBranch = call.where.AND[0].OR[0].prices.some;
      const dupBranch = call.where.AND[0].OR[1].duplicates.some.prices.some;
      expect(selfBranch.isAvailable).toBe(true);
      expect(selfBranch.deletedAt).toBeNull();
      expect(selfBranch.onPromotion).toBe(true);
      expect(dupBranch.isAvailable).toBe(true);
      expect(dupBranch.deletedAt).toBeNull();
      expect(dupBranch.onPromotion).toBe(true);
    });

    it('findById / findManyByIds: NÃO exige price ativo (preserva comportamento debug/admin)', async () => {
      prisma.product.findFirst.mockResolvedValueOnce(null);
      await repo.findById('p-admin');
      const firstCall = prisma.product.findFirst.mock.calls[0][0];
      expect(firstCall.where.prices).toBeUndefined();

      prisma.product.findMany.mockResolvedValueOnce([]);
      await repo.findManyByIds(['p-admin']);
      const manyCall = prisma.product.findMany.mock.calls[0][0];
      expect(manyCall.where.prices).toBeUndefined();
    });

    // Sprint 270 (ADR 0091): REFIX Boss veto migration. Produtos de super
    // retired (Supermarket.isActive=false) saem da listagem/busca pública
    // via filtro priceFilters.supermarket.isActive=true. Prod audit: GET
    // /products?supermarket=alcampo retornava 46 cards sem preço (alcampo
    // já isActive=false mas buildWhere matchava pelo slug ignorando flag).
    it('S270: ?supermarket=alcampo aperta slug + isActive=true (retired super sai)', async () => {
      prisma.product.findMany.mockResolvedValueOnce([]);
      prisma.product.count.mockResolvedValueOnce(0);
      await repo.findMany({
        skip: 0,
        limit: 20,
        page: 1,
        supermarket: 'alcampo',
      } as any);
      const call = prisma.product.findMany.mock.calls[0][0];
      const selfBranch = call.where.AND[0].OR[0].prices.some;
      const dupBranch = call.where.AND[0].OR[1].duplicates.some.prices.some;
      expect(selfBranch.supermarket).toEqual({
        isActive: true,
        slug: 'alcampo',
      });
      expect(dupBranch.supermarket).toEqual({
        isActive: true,
        slug: 'alcampo',
      });
    });

    it('S270: supermarkets[] multi + isActive=true (filtra retired em bundle)', async () => {
      prisma.product.findMany.mockResolvedValueOnce([]);
      prisma.product.count.mockResolvedValueOnce(0);
      await repo.findMany({
        skip: 0,
        limit: 20,
        page: 1,
        supermarkets: ['mercadona', 'alcampo', 'dia'],
      } as any);
      const call = prisma.product.findMany.mock.calls[0][0];
      const selfBranch = call.where.AND[0].OR[0].prices.some;
      expect(selfBranch.supermarket).toEqual({
        isActive: true,
        slug: { in: ['mercadona', 'alcampo', 'dia'] },
      });
    });
  });
});

describe('ProductsRepository.attachEquivalentMeta (S273 D10 ADR 0087)', () => {
  let repo: ProductsRepository;
  let prisma: {
    product: {
      findMany: jest.Mock;
    };
  };

  beforeEach(() => {
    prisma = { product: { findMany: jest.fn() } };
    repo = new ProductsRepository(prisma as unknown as PrismaService);
  });

  function member(opts: {
    id: string;
    brand: string | null;
    gid: string;
    canonicalProductId?: string | null;
    price?: number | null;
    slug?: string;
  }) {
    return {
      id: opts.id,
      brand: opts.brand,
      equivalentGroupId: opts.gid,
      canonicalProductId: opts.canonicalProductId ?? null,
      prices:
        opts.price != null
          ? [
              {
                currentPrice: { toString: () => opts.price!.toFixed(2) },
                supermarket: {
                  slug: opts.slug ?? 'mercadona',
                  name: opts.slug ?? 'Mercadona',
                },
              },
            ]
          : [],
    };
  }

  it('filtra membro com canonicalProductId apontando pro produto atual (same-product duplicate)', async () => {
    const current = {
      id: 'p-current',
      canonicalProductId: null,
      equivalentGroupId: 'g1',
    } as any;
    prisma.product.findMany.mockResolvedValueOnce([
      // same-product cross-super (duplicate deste)
      member({ id: 'p-dup', brand: 'Hacendado', gid: 'g1', canonicalProductId: 'p-current', price: 0.8, slug: 'dia' }),
      // equivalente de verdade (outra marca)
      member({ id: 'p-eq', brand: 'DIA', gid: 'g1', canonicalProductId: null, price: 0.9, slug: 'dia' }),
      // ele mesmo
      member({ id: 'p-current', brand: 'Hacendado', gid: 'g1', canonicalProductId: null, price: 1.0 }),
    ]);
    await repo.attachEquivalentMeta([current]);
    expect(current.equivalentMeta.cheapest).not.toBeNull();
    expect(current.equivalentMeta.cheapest.productId).toBe('p-eq');
    expect(current.equivalentMeta.count).toBe(2); // ele + p-eq (p-dup filtrado)
  });

  it('filtra membro onde o produto atual aponta como canonical head', async () => {
    const current = {
      id: 'p-dup',
      canonicalProductId: 'p-canonical',
      equivalentGroupId: 'g1',
    } as any;
    prisma.product.findMany.mockResolvedValueOnce([
      // head canônico — same product
      member({ id: 'p-canonical', brand: 'Hacendado', gid: 'g1', canonicalProductId: null, price: 0.9 }),
      // equivalente real
      member({ id: 'p-eq', brand: 'DIA', gid: 'g1', canonicalProductId: null, price: 1.0, slug: 'dia' }),
    ]);
    await repo.attachEquivalentMeta([current]);
    expect(current.equivalentMeta.cheapest.productId).toBe('p-eq');
  });

  it('filtra membro que compartilha canonicalProductId não-nulo', async () => {
    const current = {
      id: 'p-dupA',
      canonicalProductId: 'p-head',
      equivalentGroupId: 'g1',
    } as any;
    prisma.product.findMany.mockResolvedValueOnce([
      // mesmo canonical head → same product
      member({ id: 'p-dupB', brand: 'Hacendado', gid: 'g1', canonicalProductId: 'p-head', price: 0.7 }),
      // equivalente de verdade
      member({ id: 'p-eq', brand: 'Marca X', gid: 'g1', canonicalProductId: null, price: 1.1, slug: 'dia' }),
    ]);
    await repo.attachEquivalentMeta([current]);
    expect(current.equivalentMeta.cheapest.productId).toBe('p-eq');
  });

  it('grupo inteiro é same-product → cheapest=null, count=1 (bloco não renderiza client-side)', async () => {
    const current = {
      id: 'p-head',
      canonicalProductId: null,
      equivalentGroupId: 'g1',
    } as any;
    prisma.product.findMany.mockResolvedValueOnce([
      member({ id: 'p-dup1', brand: 'Hacendado', gid: 'g1', canonicalProductId: 'p-head', price: 0.8 }),
      member({ id: 'p-dup2', brand: 'Hacendado', gid: 'g1', canonicalProductId: 'p-head', price: 0.9, slug: 'dia' }),
    ]);
    await repo.attachEquivalentMeta([current]);
    expect(current.equivalentMeta.cheapest).toBeNull();
    expect(current.equivalentMeta.count).toBe(1);
  });

  it('cenário clássico (sem canonical duplicate): cheapest aponta outra marca válida', async () => {
    const current = {
      id: 'p-current',
      canonicalProductId: null,
      equivalentGroupId: 'g1',
    } as any;
    prisma.product.findMany.mockResolvedValueOnce([
      member({ id: 'p-current', brand: 'Hacendado', gid: 'g1', price: 1.5 }),
      member({ id: 'p-dia', brand: 'DIA', gid: 'g1', price: 1.2, slug: 'dia' }),
      member({ id: 'p-lidl', brand: 'Lidl', gid: 'g1', price: 1.1, slug: 'lidl' }),
    ]);
    await repo.attachEquivalentMeta([current]);
    expect(current.equivalentMeta.cheapest.productId).toBe('p-lidl');
    expect(current.equivalentMeta.count).toBe(3);
  });
});

// ────────────────────────────────────────────────────────────────────
// Sprint 279b (ADR 0097) — findFuzzyProducts trigram fallback exige
// supermarket ativo no EXISTS correlated. Simétrico ao fix findSuggestions
// (ambos usam mesmo raw SQL pattern).
// ────────────────────────────────────────────────────────────────────
describe('ProductsRepository.findFuzzyProducts (Sprint 279b supermarket ativo)', () => {
  let repo: ProductsRepository;
  let prisma: {
    product: { findMany: jest.Mock };
    $queryRaw: jest.Mock;
  };

  beforeEach(() => {
    prisma = {
      product: { findMany: jest.fn() },
      $queryRaw: jest.fn(),
    };
    repo = new ProductsRepository(prisma as unknown as PrismaService);
  });

  it('q<3 → retorna [] sem raw query', async () => {
    const res = await repo.findFuzzyProducts('ab', 8);
    expect(res).toEqual([]);
    expect(prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('raw query inclui JOIN supermarkets ON is_active=true nos 2 EXISTS', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p1' }]);
    prisma.product.findMany.mockResolvedValueOnce([
      {
        id: 'p1',
        name: 'Papel higiénico Alcampo',
        brand: null,
        imageUrl: null,
        prices: [],
        duplicates: [],
      },
    ]);

    await repo.findFuzzyProducts('alcampo', 8);

    const [strings] = prisma.$queryRaw.mock.calls[0] as [TemplateStringsArray, ...unknown[]];
    const sql = Array.from(strings).join(' ');

    const joinMatches = sql.match(/JOIN "supermarkets" s/g) ?? [];
    expect(joinMatches.length).toBe(2);
    const isActiveMatches = sql.match(/s\."is_active" = true/g) ?? [];
    expect(isActiveMatches.length).toBe(2);
  });

  it('raw query retorna [] → sem segunda query', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([]);
    const res = await repo.findFuzzyProducts('xyz987', 8);
    expect(res).toEqual([]);
    expect(prisma.product.findMany).not.toHaveBeenCalled();
  });

  it('preserva ordem similarity DESC do raw', async () => {
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'p-a' }, { id: 'p-b' }]);
    prisma.product.findMany.mockResolvedValueOnce([
      {
        id: 'p-b',
        name: 'Yogur B',
        brand: null,
        imageUrl: null,
        prices: [],
        duplicates: [],
      },
      {
        id: 'p-a',
        name: 'Yogur A',
        brand: null,
        imageUrl: null,
        prices: [],
        duplicates: [],
      },
    ]);
    const res = await repo.findFuzzyProducts('yogrt', 8);
    expect(res.map((r) => r.id)).toEqual(['p-a', 'p-b']);
  });
});
