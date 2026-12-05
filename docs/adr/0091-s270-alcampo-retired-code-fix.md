# ADR 0091 — Alcampo retired: buildWhere isActive filter (S270 REFIX)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S270 REFIX (Boss veto migration · PR #279 commit 1)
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

Fix em `buildWhere` · 1 arquivo · 7 linhas efetivas:

```ts
const supermarketFilter: Prisma.SupermarketWhereInput = { isActive: true };
if (filters.supermarkets && filters.supermarkets.length > 0) {
  supermarketFilter.slug = { in: filters.supermarkets };
} else if (filters.supermarket) {
  supermarketFilter.slug = filters.supermarket;
}
priceFilters.supermarket = supermarketFilter;
```

**Semântica**: `supermarket.isActive=true` SEMPRE aplicado em
listagem/busca (com ou sem slug filter). Products com prices só em
super retired (alcampo) saem da listagem porque nenhum price
match `isActive=true` no OR union.

Dado prod permanece intacto · retomada futura é `UPDATE supermarkets
SET is_active=true WHERE slug='alcampo'` + reativar cron.

### Alternativas descartadas

- **Migration soft-delete `ProductPrice`** (commit 1 original · Boss
  vetado): destrói histórico · reversão manual trabalhosa.
- **Migration SET `isActive=false` só em `Supermarket`** (sem
  soft-delete): não resolve — buildWhere continuaria ignorando flag
  e mostrando 46 cards sem preço (bug atual).
- **Filtro em todos os callsites `findSuggestions`/`findForSearch`/
  etc**: já têm `supermarket.isActive=true` nas prices do INCLUDE.
  Problema só existia em buildWhere (filtro OUTER).

### Carrefour

Fica `is_active=true` prod (0 produtos · zero risco). Fix de buildWhere
não muda nada pra ele porque não há ProductPrice records com
supermarket=carrefour.

## Verificação

- `products.repository.spec.ts`: **26 pass · 0 fail** (3 updates +
  2 novos specs S270):
  - "findMany sem filtros adicionais": agora espera
    `supermarket: { isActive: true }` em ambos branches.
  - "findMany com supermarket filter": agora espera
    `supermarket: { isActive: true, slug: 'mercadona' }`.
  - **novo** "S270: ?supermarket=alcampo aperta slug + isActive=true".
  - **novo** "S270: supermarkets[] multi + isActive=true".
- Suite completa `src/modules/products/`: **107 pass · 0 fail**.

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
