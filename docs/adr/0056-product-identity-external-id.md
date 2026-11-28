# ADR 0056 — Product identity por fonte `(supermarket, externalId)`

**Sprint**: 252
**Data**: 2026-11-28
**Branch**: `fix/s252-product-identity-external-id`
**Status**: Proposto

## Contexto

S252 abriu como "adapter Mercadona grava `bulk_price` como
`current_price` em packs multi-un". Diagnostic Dev (PR #242 closed,
movido pra PR #243) refutou o framing:

- Adapter lê `price_instructions.unit_price` corretamente (correto pro
  pack total).
- Causa real: **colisão de identidade em `matchProduct`**. Mercadona
  expõe N variantes com o **mesmo `brand + display_name`** (ex: 8
  "Refresco Coca-Cola" com sizes 0.33L/0.5L/1.25L/2L(x2)/2.5L/3.96L/4L).
  `normalizedName = slugify(brand + name)` é `@unique`. Todas as
  variantes colapsam pro mesmo `Product`. Último `UPSERT ProductPrice`
  vence. Resultado: `Product.packageSize` de uma variante +
  `ProductPrice.currentPrice` de outra.

Numbers da auditoria (Mercadona live mad1 2026-11-28 ~21:20Z,
`scripts/audit-identity-collision.mjs`):

| métrica | valor |
|---|---|
| raw products catálogo live | 4422 |
| slugs distintos | 4045 |
| slugs colidindo (N≥2) | **268** |
| colisões realizadas no DB | **268 (100%)** |
| piores | Coca-Cola (N=8), Coca-Cola zero (N=8), Steinburg (N=6) |

Adicionar `packageSize` ao slug **não resolve sozinho**: dois "Refresco
Coca-Cola 2L" diferentes (id=27342 single + id=28113 pack) continuam
colidindo. Cerveza Steinburg idem.

## Decisão

Identidade de produto **por fonte** = `(supermarket, externalId)`.
Migração aditiva + fallback de slug com size+unit pra crowdsourced.

### 1. Schema

Migration aditiva (zero DROP/ALTER de coluna existente) adiciona
coluna `external_id` em `product_prices`:

```sql
ALTER TABLE "product_prices" ADD COLUMN "external_id" TEXT;
CREATE UNIQUE INDEX "product_prices_supermarket_id_external_id_key"
  ON "product_prices"("supermarket_id", "external_id");
```

Postgres permite múltiplos NULLs em `UNIQUE` → crowdsourced
(price-correction receipts, futuro) grava `external_id = NULL` sem
conflito.

### 2. Lookup/upsert flow

`catalog-sync.service.ts::matchProduct`:

```ts
// 1. By EAN (canonical cross-market, inalterado)
if (raw.ean) { const byEan = ...; if (byEan) return { product: byEan, viaEan: true }; }

// 2. NEW: by (supermarket, externalId) ProductPrice → chega no Product
if (raw.externalId) {
  const bySource = await this.repo.findProductBySourceListing(supermarket.id, raw.externalId);
  if (bySource) return { product: bySource, viaEan: false };
}

// 3. Fallback por slug (size+unit-aware) — crowdsourced ou Products pré-S252
const normalized = slugifyProductIdentity(raw);  // brand + name + size + unit
const byName = await this.repo.findProductByNormalizedName(normalized);
if (byName) return { product: byName, viaEan: false };

return { product: null, viaEan: false };
```

`slugifyProductIdentity`:

```ts
export function slugifyProductIdentity(raw: {
  brand?: string | null;
  name: string;
  packageSize: number;
  packageUnit: RawPackageUnit;
}): string {
  return slugifyName(
    `${raw.brand ?? ''} ${raw.name} ${raw.packageSize}${raw.packageUnit.toLowerCase()}`,
  );
}
```

Mantém `slugifyName` (brand+name só) pra uso em contexto onde size não
importa (match reviews, referência em logs).

### 3. Adapters

Todos os adapters (Mercadona/DIA/LIDL/Aldi/Eroski/Froiz) **já expõem**
`externalId` no `RawProduct`. Nenhuma mudança por-adapter necessária.
Service passa `externalId` pro `upsertPrice`.

### 4. Transição de dados

- Deploy migration + código novo.
- Próximo cron sync por supermercado: adapter emite N raws por
  variante. `matchProduct` falha em etapa 2 (externalId não existe
  no `product_prices` legado) e etapa 3 (slug novo != slug legado) →
  **CRIA novo Product por variante**. Preço de cada variante vai pra
  seu próprio Product.
- Products legados (slug `brand+name` velho) ficam órfãos — sem sync
  pra atualizar preço, `isStale` vira true após 1h. UI sempre filtra
  `isStale` sinalizando, mas os products orfãos ainda aparecem.

### 5. Cleanup

`scripts/s252-cleanup-collided-products.mjs` (dry-run default):

- Identifica Products órfãos (slugs na lista `collision_slugs` da
  auditoria).
- Para cada órfão:
  - Lista os novos Products criados pós-S252 (slug novo `brand+name+size+unit`).
  - Lista FKs que apontam pro órfão: `favorites`, `alerts`,
    `shopping_list_items`, `receipt_items`, `family_basket_items`,
    `reviews`, `product_match_reviews`, `product_candidates`,
    `product_prices`.
  - Propõe soft-delete (`Product.deletedAt = now()` +
    `ProductPrice.deletedAt = now()`).
  - Propõe migração de FK: `ReviewItem/Favorite/Alert` do órfão
    pro novo Product de size equivalente (match por EAN se houver,
    senão por size mais próximo). Decisão final = Boss.

Idempotente, apply opt-in (`--apply`), rollback via PITR Neon ou
`UPDATE products SET deleted_at = NULL WHERE deleted_at > '<ts>'`.

### 6. Canonical e equivalent revalidação

- `Product.canonicalProductId` (S228 G2): link EAN→canonical. Como a
  identidade por supermercado agora é externalId, canonical continua
  valendo — EAN é cross-market e independente de pack size. Zero
  mudança.
- `Product.equivalentGroupId` (S245 ADR 0046 + S249 ADR 0052): grupos
  "mesmo propósito" indexam por `typeKey + sizeCanon`. Produtos
  colididos no DB pré-S252 têm `packageSize` errado (ex: Coca-Cola
  marcado 4L) → podem ter entrado no grupo errado. Cleanup script
  revalida membros do grupo pós-migração (dry-run).

## Consequências

### Positivas

- Preço real por variante (corrige UI deltas 7× falsos no
  "Equivalente más barato").
- Correto suporte a packs vs unitários dentro da mesma marca.
- Identidade determinística pro adapter (não depende de slug
  mudando se Mercadona rephraseia o display_name).
- Crowdsourced (futuro `price-correction`) tem fallback limpo via
  slug size+unit-aware.

### Negativas

- Catálogo cresce: cada variante um Product. Mercadona vai de ~4000
  → ~4300 Products. Coca-Cola aparece 8 vezes.
- UI precisa agrupamento (já está parcial via `equivalentGroupId`
  S245 — leche/agua/aceite agrupados). Outras categorias (bebidas,
  cerveza, iogurtes) ganham > 1 linha por marca no catálogo —
  **S254 pequeno** segue com agrupamento visual por marca.
- Favorites/alerts apontados pro órfão precisam migração FK
  (cleanup script faz; Boss aprova).

### Mitigações

- Cleanup é dry-run opt-in; nunca aplica sem Boss levar números ao
  user.
- Migração ADITIVA, zero risk de corromper dados legados; rollback
  trivial via `deleted_at = NULL`.
- Reviewer gate 3 exige CI verde (memory
  `feedback-reviewer-ci-green-required`). Boss leva user antes do
  `--apply` (padrão S245c/d).

## Alternativas descartadas

### C — Adapter-only quebra-galho

"Mercadona adapter apende size ao `raw.name`." Descartado: não
resolve DIA/LIDL/Aldi se tiverem padrão similar; viola replace-in-place
(hack); nomes feios na UI.

### A — Só slug com size

"`normalizedName = slugify(brand+name+size+unit)`, sem externalId."
Descartado: Mercadona tem 2+ variantes mesmo `(brand,name,size)` (ex:
"Refresco Coca-Cola" 2L single + 2L pack; Steinburg 0.25L + 0.33L
distinct packs). Mesmo com size no slug, colisão permanece. ExternalId
é chave determinística que a fonte já emite.

### B2 — Tabela nova `product_sources`

`(supermarketId, externalId, productId)` separada de `product_prices`.
Descartado por over-engineering: a tabela virtualmente espelha
`product_prices` (toda listing tem preço). Guardar `external_id` como
coluna extra em `product_prices` é equivalente semanticamente e
economiza um JOIN em todo lookup. Adotar tabela separada só se
futuramente precisarmos de N listings do mesmo supermercado pro
mesmo produto (improvável).

## Referências

- Memory `project-sprint-252-mercadona-price-bug` (reescopo Boss
  2026-11-28).
- Diagnostic `docs/diagnostic/s252-mercadona-variant-collision.md`.
- Auditoria `scripts/audit-identity-collision.mjs`.
- ADR 0037 (canonical via EAN) — compatível.
- ADR 0046 + ADR 0052 (equivalent piloto + expand) — ganha precisão.
- Boss guards S228 G1b: aditivo, LIGA não apaga, PITR Neon antes de
  apply, dry-run default, idempotente.
