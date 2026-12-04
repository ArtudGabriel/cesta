# ADR 0075 — Fuzzy search fallback em GET /products (S265-1)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S265-1 (MVP launch roteiro · C7 bugfix)
**Autor**: Dev (Cesta banda)

## Contexto

QA S265 laudo mobile 390 usecesta.es (Boss 2026-12-03): /?q=lecge e
/?q=yogrt retornam "No encontramos productos" apesar de haver `Leche
entera 1L` e `Yogur natural Hacendado` ativos em prod. Roteiro MVP
passo C7 espera busca fuzzy.

Backend `GET /products` usa `products.findMany` que faz ILIKE
multi-token (`buildMultiTokenNameBrandWhere`). Zero tolerância a typo.
`GET /products/suggest` já tem fuzzy pg_trgm fallback (S180+S182+S185+
S187) mas lá é endpoint separado (autocomplete dropdown), listagem
principal não aproveitava.

Boss direction: pg_trgm similarity OR "Você quis dizer?".

## Decisão

Backend-side fuzzy fallback transparente em `/products` listagem.
Quando ILIKE retorna zero com query search presente, repo chama
`word_similarity > 0.3` (mesmo threshold S180 Postgres default) + boost
rules (prefix / first_word / short typo). UI subtle banner "Resultados
similares a «{query}»" só informa.

### Backend

- `products.repository.findFuzzyProducts(q, limit)`: raw SQL idêntico
  ao findSuggestions trgm path, retorna produtos canonicais com prices
  + duplicates. Preserva order similarity DESC.
- `products.service.fuzzyFallback(filters, q)`: wrapper que mapeia
  pra `ProductResponseDto[]` + retorna `{ fuzzyFallback: true,
  fuzzyQuery }`.
- `findManyWithPostProcess`: dispara fallback quando `filteredTotal=0
  && searchQuery.length >= 3`. Tier 1 ILIKE zero → tier 2 pg_trgm.
- `TransformInterceptor`: `PaginatedResult` aceita `fuzzyFallback?`
  + `fuzzyQuery?`; `ResponseEnvelope.meta.fuzzy = { fallback, query }`
  quando flag presente.

### Frontend

- `catalog.types.Paginated.meta.fuzzy?: { fallback: true; query }`.
- `home-client.tsx`: lê `products.data?.pages[0]?.meta.fuzzy` e exibe
  banner amber `t("home.fuzzyFallback", { query })` acima do grid.
- i18n ES + PT-BR: "Resultados similares a «{query}»".

## Verificação

- `products.repository.spec.ts` + `products.service.spec.ts`: **89/89
  pass** (nenhuma regressão).
- `image-hosts.test.ts`: **4/4 pass** (unrelated, confirma ambiente).
- TypeScript check: zero erros nos arquivos tocados (único erro
  pré-existente em `app.e2e-spec.ts` supertest import).

Smoke manual pós-deploy prod (QA gate 4):
- `/?q=lecge` → banner "Resultados similares a «lecge»" + lista com
  "Leche entera 1L" primeiro.
- `/?q=yogrt` → banner + lista com "Yogur natural Hacendado".
- `/?q=leche` (sem typo) → sem banner, resultado normal.

## Alternativas descartadas

- **"¿Quisiste decir?" link explícito**: exigiria segunda query do
  usuário (`/?q=lecge` → clique → `/?q=leche`). Fallback transparente
  entrega resultados direto · menos atrito.
- **Mover logic pra buildWhere direto**: pg_trgm `word_similarity`
  não é indexável via Prisma, exigiria raw SQL misturado com Prisma
  query object · frágil. Separar em dois passes (ILIKE → fallback raw)
  mantém main path idêntico.
- **Expandir ILIKE pra tolerar 1 char diff**: Postgres não tem
  operador nativo pra isso · `similarity()` ou `word_similarity()`
  são o caminho pg_trgm correto.

## Custo

- Compute: 1 query extra só quando ILIKE retorna zero. Rota comum
  (busca com match) zero overhead.
- pg_trgm GIN indexes `idx_product_name_trgm` + `idx_product_brand_
  trgm` já existentes (S180). Fallback raw usa esses.
- Zero storage · zero network extra.

**Envelope US$10/mês preservado · zero marginal**.

## Boss guards

- Backend-only addition · migration zero.
- Fallback lê, não escreve (read-only).
- Threshold 0.3 Postgres default · boost rules preservadas de S182/
  S185/S187.
- Frontend banner é visual · não altera dados.

## Referências

- ADR S180 fuzzy fallback em findSuggestions (sprint 180)
- ADR 0046 — Equivalente piloto (S245)
- QA S265 laudo mobile (nota Cesta — Sprints · roteiro MVP C7)
- Memory `project-mvp-reached-launch-phase`
