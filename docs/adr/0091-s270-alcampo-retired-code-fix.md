# ADR 0091 — Super retired: 4 paths de leitura pública exigem supermarket.isActive (S270)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S270 (Boss veto migration · 2 AJUSTEs Reviewer → PR #279)
**Autor**: Dev (Cesta banda)

## Contexto

PR #279 commit 1 propôs **migration SQL soft-delete de ProductPrice**
de alcampo (ADR 0082 original). Boss VETOU 2026-12-05:

> Refix no código: products.repository buildWhere filtra
> prices.supermarket.isActive=true (46 Alcampo aparecem como card sem
> preço, não deletados).

Razões do veto:
1. Soft-delete em `ProductPrice` apaga histórico de preços — perde
   dado útil pra audit retro ou retomada futura.
2. Alcampo ainda tem `is_active=false` + dados preservados: futuro
   retomar é só flip + reativar cron · migration soft-delete é
   caminho sem volta prático (reverter 46 `deletedAt` manual).
3. Root cause é código, não dado. Dado consistente (isActive=false já
   aplicado prod). Fix correto fecha o leak no filtro.

### Audit prod 2026-12-04 21:15 UTC (preservado)

```
GET /api/v1/products?supermarket=alcampo&limit=100
  → meta.pagination.total = 46  (prices=[] em todos os 46)
GET /api/v1/products?supermarket=carrefour&limit=5
  → meta.pagination.total = 0   (no-op)
GET /api/v1/supermarkets
  → aldi, carrefour, dia, eroski, froiz, lidl, mercadona
    (alcampo ausente · isActive=false já aplicado manualmente)
```

### Root cause (preservado)

`products.repository.ts:buildWhere` matcha prices pelo slug sem exigir
`supermarket.isActive=true`:

```ts
priceFilters.supermarket = { slug: filters.supermarket };
```

`PRICE_INCLUDE` filtra `supermarket.isActive=true` só no INCLUDE das
prices retornadas → produto aparece listado com array `prices=[]`
vazio (card sem preço na UI).

## Decisão

Centralizar price-existence filter em TODAS as 4 queries de leitura
pública (commit 2 AJUSTE Reviewer corrige scope de commit 1 original
que só fechava /products):

```ts
const BASE_PRICE_EXISTENCE: Prisma.ProductPriceWhereInput = {
  isAvailable: true,
  deletedAt: null,
  supermarket: { isActive: true },
};

function buildPriceExistenceOr(priceFilters): Prisma.ProductWhereInput[] {
  return [
    { prices: { some: priceFilters } },
    { duplicates: { some: { deletedAt: null, prices: { some: priceFilters } } } },
  ];
}
```

Aplicado em:

| Path | Método | Aplicação |
|------|--------|-----------|
| `GET /products` | `findMany` buildWhere | priceFilters.supermarket.isActive=true |
| `GET /products/search` | `findForSearch` | `buildPriceExistenceOr(BASE_PRICE_EXISTENCE)` |
| `GET /products/suggest` | `findSuggestions` | `buildPriceExistenceOr(BASE_PRICE_EXISTENCE)` |
| `GET /products/featured-deals` | `findManyWithPrices` | `BASE_PRICE_EXISTENCE` promo+recent |

**Semântica**: super retired (isActive=false · ex alcampo) NÃO aparece
em listagem, busca, autocomplete nem featured deals. Dado prod permanece
intacto · retomada futura é `UPDATE supermarkets SET is_active=true
WHERE slug='alcampo'` + reativar cron.

### AJUSTE Reviewer (commit 2 · 2026-12-05)

Commit 1 original fechava só buildWhere (findMany). Reviewer reportou
que `findForSearch L502`, `findSuggestions L604`, `findManyWithPrices
L444` ainda vazavam alcampo em `/products/search?q=alcampo`,
`/products/suggest?q=alcampo` e `/products/featured-deals`. AJUSTE:
centralizar + aplicar nos 3 paths adicionais.

### Alternativas descartadas

- **Migration soft-delete `ProductPrice`** (commit 1 proposta original ·
  Boss vetado): destrói histórico · reversão manual trabalhosa.
- **Migration SET `isActive=false` só em `Supermarket`**: não resolve —
  buildWhere continuaria ignorando flag.
- **Fiar no CANONICAL_INCLUDE isolado** (status pré-S270): INCLUDE só
  filtra prices retornadas (array vazia) mas produto continua listado
  com card sem preço.

### Carrefour

Fica `is_active=true` prod (0 produtos · zero risco). Fix não muda nada
pra ele porque não há ProductPrice records com supermarket=carrefour.

## Verificação

- `products.repository.spec.ts`: **28 pass · 0 fail** (5 updates +
  3 novos specs S270):
  - "findMany sem filtros adicionais": agora espera
    `supermarket: { isActive: true }` em ambos branches.
  - "findMany com supermarket filter": agora espera
    `supermarket: { isActive: true, slug: 'mercadona' }`.
  - "findForSearch · findSuggestions": agora espera
    `supermarket: { isActive: true }` na expectedPriceExistenceOr shared.
  - **novo** "S270: ?supermarket=alcampo aperta slug + isActive=true".
  - **novo** "S270: supermarkets[] multi + isActive=true".
  - **novo S270 AJUSTE** "findManyWithPrices: supermarket.isActive em
    promo + recent branches".
- Suite completa `src/modules/products/`: **108 pass · 0 fail**.

Smoke pós-deploy esperado prod:
- `GET /products?supermarket=alcampo&limit=1` → `total=0`.
- `GET /products?supermarket=mercadona&limit=1` → `total>0` (inalterado).
- `GET /products` sem filtro → `total` ≈ inalterado (alcampo prices
  não aparecem no OR union porque isActive=false).

## Rollout

1. Dev (commit 2 PR #279): code fix + spec update + ADR 0091 · drop
   migration ADR 0082.
2. Boss review gate 3 PR #279.
3. Boss merge · Render auto-deploy main.
4. Boss smoke prod: `GET /products?supermarket=alcampo&limit=1`.

## Custo

Zero. Mudança TS-only · zero storage delta · zero infra new.

**Envelope US\$10/serviço preservado · zero marginal**.

## Boss guards

- Zero migration (filter TS-only).
- Zero DROP/ALTER (dado prod intacto).
- Reversível: revert commit restaura slug-only match.
- PR mantido SEM `--auto` (Boss OK antes merge).

## Referências

- ADR 0025 (S213 Render bandwidth · Alcampo/Carrefour RETIRED_SLUGS).
- ADR 0044 (S244 price-existence OR union self+duplicates).
- ADR 0078 (S267 sync dead supers audit).
- ADR 0082 original (S270 commit 1 · Boss vetado 2026-12-05 · NÃO publicado).
