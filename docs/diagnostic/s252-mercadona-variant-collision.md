# S252 — Diagnóstico Mercadona: colisão de variantes em `matchProduct`

**Data**: 2026-11-28
**Branch**: `fix/s252-mercadona-adapter-price-bulk`
**Ferramenta**: `scripts/diagnose-mercadona-price-bulk.mjs`

## TL;DR

Boss framing em `project-sprint-252-mercadona-price-bug`
("adapter grava `bulk_price` como `current_price`") **não bate com a
evidência**. O adapter lê `unit_price` corretamente. A causa real é uma
**colisão de identidade em `matchProduct`**: quando Mercadona expõe N
variantes com o **mesmo `display_name`** porém sizes diferentes (0.33L,
0.5L, 1L, 2L, 3.96L, 4L…), as N variantes colapsam pro **mesmo
`Product`** no DB (unique `normalizedName = slugify(brand + name)`), e
o último iterado vence o `UPSERT`. Resultado: `Product.packageSize` de
uma variante + `ProductPrice.currentPrice` de outra variante → UI mostra
valores incoerentes.

## Evidência prod + API live (mad1, 2026-11-28 ~20:30Z)

### Refresco Coca-Cola

Mercadona API tem **8 variantes** com `display_name = "Refresco Coca-Cola"`:

| API id | size | unit_price | bulk_price | pack |
|---|---|---|---|---|
| 27326 | 0.33 L | **0.99** | 3.00 | false |
| 29360 | 0.5 L | 1.60 | 3.20 | false |
| 28181 | 1.25 L | 1.69 | 1.35 | false |
| 27342 | 2 L | 2.19 | 1.10 | false |
| 28113 | 2 L | 6.00 | 3.00 | true |
| 9886 | 2.5 L | 3.30 | 1.32 | true |
| 27321 | 3.96 L | 10.80 | 2.73 | true |
| 27348 | 4 L | 4.18 | 1.05 | true |

DB (Mercadona, last_synced 2026-11-28 19:16Z):

| products.name | package_size | current_price |
|---|---|---|
| Refresco Coca-Cola | **4** L | **0.99** |

→ `package_size=4` vem da variante id=27348 (4 L pack); `current_price=0.99`
vem da variante id=27326 (0.33 L). **Nenhuma** das 8 variantes casa a
tupla `(4 L, 0.99€)`. Colisão.

### Leche entera Hacendado

API tem **6 variantes**:

| API id | size | unit_price |
|---|---|---|
| 10380 | 1 L | 0.96 |
| 10933 | 1 L | **1.15** |
| 10783 | 1.2 L | 1.71 |
| 10540 | 1.5 L | 1.56 |
| 10379 | 6 L | 5.76 |
| 10533 | 9 L | 9.36 |

DB:

| products.name | package_size | current_price |
|---|---|---|
| Leche entera Hacendado | **6** L | **1.15** |

→ Tupla `(6 L, 1.15€)` **não existe** na API. `size=6` do id=10379,
`price=1.15` do id=10933 (1L). Colisão.

### Aceite de oliva virgen extra Hacendado

API tem **4 variantes**:

| API id | size | unit_price |
|---|---|---|
| 4718 | 0.2 L | 2.60 |
| 4740 | 1 L | 4.10 |
| 4717 | 3 L | 11.25 |
| 14727 | 5 L | **17.50** |

DB:

| products.name | package_size | current_price |
|---|---|---|
| Aceite de oliva virgen extra Hacendado | **3** L | **17.50** |

→ Tupla `(3 L, 17.50€)` não existe. `size=3` do id=4717, `price=17.50`
do id=14727 (5 L). Boss identificou essa linha como "preço CORRETO"
no kickoff — na verdade **também é colisão**: o preço 17.50 pertence
ao 5 L, não ao 3 L.

## Causa raiz (código)

`cesta-api/src/modules/catalog-sync/catalog-sync.service.ts:310-321`:

```ts
private async matchProduct(raw: RawProduct) {
  if (raw.ean) {
    const byEan = await this.repo.findProductByEan(raw.ean);
    if (byEan) return { product: byEan, viaEan: true };
  }
  const normalized = slugifyName(`${raw.brand ?? ''} ${raw.name}`);
  const byName = await this.repo.findProductByNormalizedName(normalized);
  if (byName) return { product: byName, viaEan: false };
  return { product: null, viaEan: false };
}
```

`normalizedName` é `@unique` no DB (`schema.prisma:190`). Com EAN null
(Mercadona raramente expõe EAN na list) e `brand+name` idênticos entre
variantes, todas convergem pro mesmo Product. O loop do `runFor` em
`catalog-sync.service.ts:139-242` itera ordem das categorias e faz
UPSERT em `ProductPrice (productId, supermarketId)` — único também.
Último write vence.

## Escopo não é "adapter Mercadona"

Pattern se aplica a **qualquer adapter** cujos listings expõem múltiplas
SKUs com mesmo `brand + display_name`. Aldi/LIDL/DIA podem ter o mesmo
sintoma em menor grau (menos variantes por nome). Fix só no adapter
Mercadona não resolve o root cause.

## Opções de fix (pra Boss escolher)

### A — Incluir tamanho no `normalizedName`

Mudar `matchProduct`:
```ts
const normalized = slugifyName(
  `${raw.brand ?? ''} ${raw.name} ${raw.packageSize}${raw.packageUnit}`,
);
```

- **Prós**: cirúrgico, 1 linha. Nenhuma migração de schema.
- **Contras**: migração de DADOS (products.normalizedName) necessária;
  Products atuais mergeados precisam ser re-split via re-sync.
  Canonical matching (S228 G2 via EAN) continua funcionando. Scripts
  de match equivalente (S245/S249) podem precisar revisar fingerprints
  (`typeKey + sizeCanon`).
- **Impacto UX**: produtos deixam de colapsar → app mostrará N linhas
  "Refresco Coca-Cola" com sizes distintos no catálogo. Equivalente
  (S245) já agrupa por `equivalentGroupId` cross-marca · size-aware,
  então UI final ganha precisão. Pode exigir UI extra de desambiguação.

### B — Chave composta `(supermarket, externalId)` na `Product`

Nova coluna `Product.externalId` ou tabela `ProductSupermarketListing`:

- **Prós**: separa identidade canônica (do catálogo) do SKU por
  supermercado. Alinha com S228 G2 (canonicalProductId).
- **Contras**: schema change + migração grande; refactor em catalog-sync
  + matching trigram + canonical logic.

### C — Fix só nome Mercadona (quebra-galho)

Adapter Mercadona apende size ao `raw.name` quando `is_pack=true` ou
quando há `total_units`:
```ts
name: `${raw.display_name} ${unit_size}${size_format}`,
```

- **Prós**: mínimo; não toca matchProduct nem outros adapters.
- **Contras**: inconsistente, não resolve DIA/LIDL/Aldi se tiverem o
  mesmo padrão; nomes feios na UI; viola MVP-first (hack, não fix).

## Recomendação Dev

**Opção A**, porque:
- Resolve root cause em 1 linha + migração scripted.
- Zero schema changes.
- Compatível com S228 G2 (EAN tem prioridade antes do normalizedName).
- Adapters que já normalizam bem (produtos únicos por nome) não sofrem.

Migração: `scripts/s252-remerge-variants.mjs` dry-run/apply — re-slug
todos os Products, cria novos onde `(brand, name, size, unit)` difere,
migra `ProductPrice` do antigo pro novo, soft-deleta antigos
(deletedAt). Boss guards S228 G1b (aditivo + rollback via PITR).

## Dados brutos

Reproduzir com:

```sh
node scripts/diagnose-mercadona-price-bulk.mjs
```

Script read-only. Zero writes. ~2 min (walk completo 152 categorias).
