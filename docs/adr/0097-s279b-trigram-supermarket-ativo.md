# ADR 0097 — Trigram fallback exige supermarket ativo (S279b)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S279b (QA gate 4 REPROVA #279 · P0 bloqueador MVP)
**Autor**: Dev (Cesta banda)

## Contexto

QA gate 4 PR #279 (S270 price-existence filter em 4 paths) REPROVA
2026-12-05 prod:

> busca/suggest 'alcampo' ainda traz 2 produtos ALCAMPO prices=[] via
> /products?search + /suggest · leche/coca OK

Diagnose: S270 cobriu `findMany.buildWhere`, `findForSearch`,
`findSuggestions`, `findManyWithPrices` com `BASE_PRICE_EXISTENCE`
(isAvailable + deletedAt + `supermarket.isActive=true`). Falta cobertura:
**raw $queryRaw trigram fallback** em `findSuggestions` (L749) e
`findFuzzyProducts` (L184).

Pre-S279b raw SQL EXISTS correlated subquery:

```sql
EXISTS (
  SELECT 1 FROM "product_prices" pp
  WHERE pp."product_id" = "products"."id"
    AND pp."is_available" = true
    AND pp."deleted_at" IS NULL
)
```

**NÃO filtrava** `supermarket.is_active`. Produto com price exclusivo em
super retired (alcampo/carrefour) passava trigram quando ILIKE path
retornava zero (q='alcampo' típicamente zero no ILIKE porque S270 filtro
Prisma elimina os produtos; trigram então dispara via word_similarity
`word_similarity('alcampo', name) > 0.3`).

Flow do bug:
1. `/products/suggest?q=alcampo` → ILIKE `name/brand contains 'alcampo'`
   com price-existence active-super = 0 rows (S270 filtrou).
2. Fallback trigram: `word_similarity('alcampo', "name") > 0.3`. Produto
   "Papel higiénico Alcampo" (name LIKE 'Alcampo') bate word_similarity=1.0.
3. EXISTS price check sem supermarket.isActive → passa (produto tem price
   em super alcampo isActive=true pré-cleanup OR alcampo deflipado).
4. Segunda query `product.findMany where id IN (trgmIds)` com include
   CANONICAL_INCLUDE.prices filtered via PRICE_WHERE (`supermarket.isActive
   = true`) → **zero prices retornadas**.
5. DTO/service retorna produto com `prices: []`.

User-visible: 2 produtos ALCAMPO aparecendo com prices=[] · UI quebrada
(cheapestPrice=null, badge inválido).

## Decisão

Fix simétrico em ambos raw queries · JOIN `supermarkets s ON s.id =
pp.supermarket_id` + `AND s.is_active = true` em cada EXISTS branch
(canonical + duplicate).

### `findSuggestions` trigram (L749)

```sql
EXISTS (
  SELECT 1 FROM "product_prices" pp
  JOIN "supermarkets" s ON s."id" = pp."supermarket_id"
  WHERE pp."product_id" = "products"."id"
    AND pp."is_available" = true
    AND pp."deleted_at" IS NULL
    AND s."is_active" = true
)
OR EXISTS (
  SELECT 1 FROM "products" d
  JOIN "product_prices" pp ON pp."product_id" = d."id"
  JOIN "supermarkets" s ON s."id" = pp."supermarket_id"
  WHERE d."canonical_product_id" = "products"."id"
    AND d."deleted_at" IS NULL
    AND pp."is_available" = true
    AND pp."deleted_at" IS NULL
    AND s."is_active" = true
)
```

### `findFuzzyProducts` trigram (L184)

Fix idêntico. Simétrico com `findSuggestions` pra manter superfície
consistente.

## Alternativas descartadas

### Substituir raw por Prisma `product.findMany`

`word_similarity` + boost CASE expression (S180-S187) não têm equivalente
Prisma 1:1. Portar implicaria perder GIN index acceleration e reranking
determinístico. Fora escopo S279b.

### Flipar Supermarket.isActive no DB prod

Supermarket.isActive já é `false` pra alcampo/carrefour (confirmado
`RETIRED_SLUGS` ADR 0025). Fix tem que ser em código — trigram vazava
porque não respeitava a flag, não porque flag estivesse errada.

### Hardcoded blacklist `NOT IN ('alcampo','carrefour')`

Viola DRY · toda nova super retired requer edit em múltiplos lugares.
Prefiro single source of truth = `Supermarket.isActive`.

### Filtrar em memória pós raw

Raw retorna ids · segunda query Prisma filtered. Filtro em memória
duplica responsabilidade. Melhor consertar o raw diretamente.

## Verificação

`products.repository.spec.ts`: **32 pass · 0 fail**.

Novos specs:
- `findSuggestions` S279b: SQL inclui `JOIN "supermarkets" s` e
  `s."is_active" = true` em ambos EXISTS (canonical + duplicate · count=2).
- `findFuzzyProducts` S279b (novo describe): mesmos 2 asserts + 3 base
  (q<3 guard · raw empty → no-op · preservação ordem).

Smoke esperado pós-merge:

```
GET /products/suggest?q=alcampo
Response: { suggestions: [] }  # produtos retired não vazam
```

```
GET /products?search=alcampo
Response: { items: [], total: 0 }
```

QA baseline reroda prod pós-deploy.

## Rollout

1. Dev (este PR): fix 2 raw queries + 5 specs + ADR.
2. Boss review gate 3.
3. Merge · Render auto-deploy main.
4. QA gate 4 re-run: `/products?search=alcampo` + `/suggest` retornam
   zero produtos ALCAMPO.

## Custo

Zero código novo. Zero infra. 2 JOINs extras nos raw queries · Postgres
plan usa index `product_prices_supermarket_id_idx` + PK supermarket ·
custo marginal <1ms. GIN trgm index acceleration preservada.

## Referências

- ADR 0091 S270 (S279 original · 4 Prisma paths cobertos).
- ADR 0075 S265-1 (trigram fallback principal · findFuzzyProducts).
- ADR 0025 (RETIRED_SLUGS carrefour+alcampo).
- Memory `project-mvp-definition` (MVP catálogo real sem super retired).
