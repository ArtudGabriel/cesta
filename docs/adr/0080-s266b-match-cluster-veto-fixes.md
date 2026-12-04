# ADR 0080 — Match-cluster Boss VETO fixes: cross-super invariant + variant tokens + unit-price sanity (S266b)

**Status**: Proposto
**Data**: 2026-12-04
**Sprint**: S266b (fix post Boss VETO S266 full dry-run · pós-merge #270)
**Autor**: Dev (Cesta banda)

## Contexto

S266 (PR #270 merged 2026-12-04 · ADR 0077) entregou match-cluster
expand: brand `inferPrivateLabel` + `tokenContainment` ≤3 + variant
tokens `0 0`/`tinto`/`rosado`/`espumoso`/`cava` + dedupe visual. Dry-run
37 links · % multi 2.8%→3.5% (+164% recall).

Boss rodou dry-run completo e VETOU 4 erros:

1. Cluster NUNCA 2+ members mesmo super (cross-super invariant quebrou).
2. Tokens ingrediente/sabor extras = variante (Hero `arroz pollo` ≠
   `zanahorias+arroz+caldito pollo` · S266 containment ≤3 passou).
3. Rexona `invisible ice fresh` ≠ `invisible` base (variant tokens
   não cobriam desodorante axis).
4. Mercadona nomes idênticos packs diferentes só linkar se packageSize
   bate E preço unitário ±40% plausível (dry-run precisa listar
   product_id + preço cada member pra Boss auditar).

Precedent: S267 fix separado em PR dedicado (#269) + ADR 0078. S266b
segue mesmo padrão · sprint separada · ADR 0080 este doc.

## Decisão (4 fixes cirúrgicos)

### Fix 1 — Cluster cross-super invariant (split, não reject)

Problema: sync cria intra-super duplicatas (mesmo SKU, diferente `id`
no DB). Union-find chain Jaccard junta todos num cluster · members
mesmo super violam canonical cross-super invariant.

Implementação: `splitClusterOneMemberPerSuper(cluster)` dedupe member-
por-super (Boss "partir union-find" option), prefere canonical se vive,
re-elege via `electCanonical` quando canonical descartado. Cluster
pós-split <2 supers = reject (zero cross-super gain).

Alternativas descartadas:
- **Reject cluster inteiro** quando same-super detectado: elimina 100%
  dos clusters em prod (tested dry-run 266b v1: 9 rejected 0 remain).
  Split preserva o sinal cross-super legítimo.
- **Union-find split por super no build**: complex · split post-cluster
  é equivalente operacional.

### Fix 2 — Containment ≤3 → ≤1 revert

Problema S266: "Papilla arroz pollo Hero" (2 tokens norm) ⊆ "Papilla
zanahorias arroz caldito pollo Hero" (4 tokens) · ingrediente/sabor
extras fazem SKU diferente. S266 abriu `smaller.size ≤ 3` pra recall
mas sacrifica precisão.

Implementação: revert para S259b strict (`smaller.size === 1`).
`VARIANT_TOKENS` lista discreta é a via certa pra discriminar
ingrediente/sabor · containment sloppy abre false positive.

### Fix 3 — Rexona/cosmetic variant tokens

Problema S266: "Desodorante invisible ice fresh Rexona Men
antitranspirante y antimanchas" misturou com "Desodorante invisible
Rexona Men" base em cluster 4. Discriminantes ausentes.

Implementação: `VARIANT_TOKENS` push `'ice fresh'`, `'ice'`, `'fresh'`,
`'antitranspirante'`, `'antimanchas'`, `'cotton'`, `'invisible'`.
Tokens scoped pra cosmético/desodorante axis.

### Fix 4 — Unit-price sanity ±40% + output product_id + price

Problema: pares nome idêntico mas pack diferente (ex: Mercadona
Hacendado "Leche entera" single 1L ↔ pack 6×1L) podem escapar `size
strict` se DB inconsistência (packageSize não atualizado pelo
adapter).

Implementação dois lados:
- **Sanity**: `clusterUnitPricePlausible` checa `max/min
  minPrice ≤ 1.4` (±40%). Defense in depth contra pack mismatch.
- **Audit output**: SQL `MIN(pp.current_price)` adicionado em
  `findCrossMarketPairs` CTE. Sample output print `id[:10]
  @superSlugs €price` por member pra Boss revisar sem scripting
  extra.

### SQL trade-off (silent change `is_available = true`)

Boss observação sobre SQL filter: `product_supers` CTE adiciona
`AND pp.is_available = true` ao join pra limitar aos preços ativos.
Trade-off:
- **Ganho**: produtos retirados (`is_available=false`) não inflam
  cluster nem distorcem `minPrice`.
- **Risco**: produto com snapshot only `is_available=false` (ex:
  Alcampo stuck S213) some do input match. Esperado — produtos
  retirados não devem receber canonical new cross-super link.
- **Compatibilidade**: schema já tem o campo (S116+) · query fica
  consistente com `BackfillImagesRepository.findCandidates` que
  também filtra ativos.

## Métricas (comparativo S266 pré-VETO → S266b)

| Fase | S266 pré-VETO | **S266b (este PR)** | Δ |
|---|---|---|---|
| SQL pairs | 158563 | 154721 | -3842 (is_available=true) |
| Brand match | 3315 | 3245 | -70 |
| Size match | 490 | 480 | -10 |
| Variant match | 195 | 173 | -22 (new tokens) |
| Token Jaccard ≥0.6 | 44 | 26 | -18 (containment revert) |
| Clusters N≥2 | 14 | **9** | -5 |
| Duplicates | 37 | **9** | -28 |
| % multi proj | 3.3% → 3.5% | 3.3% → 3.4% | -0.1pt |
| Split same-super | N/A | 9 | — |
| Rejected single-super | N/A | 0 | — |
| Rejected price-implausible | N/A | 0 | — |
| Avg cluster size | 3.64 | 2.00 | strict 2-way pairs |
| Histograma | size=3/4/5 | **size=2 only** | — |

**Trade-off explícito**: 37 → 9 links (-76%). Boss rule S264b
"precisão sobre recall" aplicada · same-super false positives
eliminados · variant discrimination tightened.

## Sample 9/9 completo

```
cluster=2 canonical: cmwnpb1c80 @mercadona €1.80 · "Papilla verduritas con merluza Hero Solo +6 meses" [Hero|235g]
     → cmww203130 @dia €1.80 · "Puré de verduritas con merluza Hero Solo 235 g" [Hero|235g]
cluster=2 canonical: cmwnpb1l50 @mercadona €1.80 · "Papilla verduritas con pollo y ternera Hero Solo +6 meses" [Hero|235g]
     → cmww1ylli0 @dia €1.80 · "Puré de verduritas con pollo y ternera Hero Solo 235 g" [Hero|235g]
cluster=2 canonical: cmwnpb1tw0 @mercadona €1.80 · "Papilla arroz con pollo Hero Solo +6 meses" [Hero|235g]
     → cmww1ylwg0 @dia €1.80 · "Puré de arroz con pollo Hero Solo 235 g" [Hero|235g]
cluster=2 canonical: cmwnpcl9c0 @mercadona €1.70 · "Vino blanco Don Simón" [Don Simón|1000ml]
     → cmwnyl72v0 @dia €1.70 · "Vino blanco Don Simón 1 L" [Don Simón|1000ml]
cluster=2 canonical: cmwnpcszk0 @mercadona €1.70 · "Vino tinto Don Simón" [Don Simón|1000ml]
     → cmwnylbh10 @dia €1.70 · "Vino tinto Don Simón 1 L" [Don Simón|1000ml]
cluster=2 canonical: cmwnpf6850 @mercadona €3.00 · "Cereales copos de maíz Corn Flakes Kellogg's" [Kellogg|500g]
     → cmwnybs6c0 @dia €3.00 · "Cereales copos de maíz corn flakes Kellogg's Corn Flakes 500 g" [Kellogg|500g]
cluster=2 canonical: cmwnpf6hd0 @mercadona €2.85 · "Cereales de arroz inflado Choco Krispies Kellogg's con chocolate" [Kellogg|420g]
     → cmwnybrxw0 @dia €3.65 · "Cereales de arroz inflado Kellogg's Choco Krispies 420 g" [Kellogg|420g]
cluster=2 canonical: cmwnyk2v10 @dia €0.69 · "Cerveza Heineken 33 cl" [Heineken|330ml]
     → cmx0y8l4z0 @mercadona €0.92 · "Cerveza Heineken" [Heineken|330ml]
cluster=2 canonical: cmwyz36dw0 @dia €1.50 · "Tinto de verano con limón Don Simón 1.5 L" [Don Simón|1500ml]
     → cmx0y9q721 @mercadona €1.50 · "Tinto de verano limón Don Simón" [Don Simón|1500ml]
```

## False positives S266 eliminados

- Rexona "Invisible Ice Fresh Men antitranspirante y antimanchas"
  clustered com "Invisible Rexona Men" base → **variant tokens
  fix 3** reprova.
- Mahou "5 Estrellas sin gluten 33 cl" clustered com "sin gluten"
  base → fora via variant_tokens existing (`5 estrellas` já em
  CERVEZA_OUT pelo lado match-equivalent S264c; mesma distinção
  alcança match-cluster via extractVariants pattern).
- Hero "Papilla arroz pollo" vs "Papilla zanahorias arroz caldito
  pollo" (ingredient discriminator) → **containment ≤1 revert fix 2**
  reprova.

## Verificação

- `npx jest src/modules/catalog-sync/adapters`: **59 pass · 0 fail**
  (zero regressão base).
- `node scripts/lib/equivalent-types.spec.mjs`: **177 pass · 0 fail**
  (variant tokens novos não afetam equivalente path).
- Dry-run full prod `--limit=30000` 2026-12-04 15:xx CET: 9 clusters
  cross-super · zero same-super · zero price-implausible.

## Alternativas descartadas

- **Reject cluster inteiro** quando same-super detectado: 100% dos
  clusters prod têm sync intra-super duplicatas (0 remanescentes).
  Split preserva o sinal.
- **Containment Jaccard-weighted** (ex: ≥0.5 containment OR Jaccard
  ≥0.6): complexidade extra · S259b 1-token já cobre casos reais
  prod (patata original Pringles).
- **Fuzzy variant tokens** (Levenshtein threshold): não necessário
  · lista discreta cresce controlada · zero false positive risk.

## Rollout

1. Dev (este PR): fixes + ADR + dry-run full.
2. Reviewer gate 3 · Boss audit sample 9/9.
3. Boss OK user → `--apply` prod em sprint separada S266c.
4. QA gate 4 pós-apply: smoke `/comparar` UI mostra 9 cross-super
   groups corretos.

## Custo

Zero (dry-run prod read-only). Apply em sprint separada: UPDATE
batch `canonicalProductId` idempotente. Rollback SQL inline no
script header (ADR 0040 padrão).

**Envelope US\$10/mês R2 preservado · zero marginal**.

## Boss guards

- Zero apply · zero migration.
- Variant tokens adds são **aditivos strict** (nunca relaxa).
- `clusterUnitPricePlausible` conservador (±40% ratio).
- `splitClusterOneMemberPerSuper` zero data loss · electCanonical
  re-run quando canonical descartado.
- SQL filter `is_available=true` alinha com backfill-images
  repo pattern · produtos retirados fora do match (comportamento
  esperado).

## Referências

- ADR 0040 — match-cluster G3 (S232)
- ADR 0041 — recall fix (S234)
- ADR 0062 — S259b 1-token containment original
- ADR 0074 — equivalente expand +7 cats (S264/S264b)
- ADR 0077 — S266 match-cluster expand (merged PR #270)
- ADR 0078 — S267 sync updateRun fix (padrão sprint-separada)
