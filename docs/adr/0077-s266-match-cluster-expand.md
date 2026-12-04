# ADR 0077 — Match-cluster expand: inferPrivateLabel + containment ≤3 + variant tokens (S266)

**Status**: Proposto
**Data**: 2026-12-04
**Sprint**: S266 (MVP launch roteiro · matching P0-CORE lado "mismo producto")
**Autor**: Dev (Cesta banda)

## Contexto

Boss observou roteiro MVP: canonical match cross-super via
`scripts/match-cluster.mjs` só tinha 63 links totais em prod. Queria
diagnosticar onde morre o funil (brand NULL em DIA/Eroski/Froiz, size
from name S260c, variant) e expandir recall mantendo precisão.

Baseline main (dry-run `--limit=30000`):

```
SQL pairs 156724 → Brand 3096 → Size 447 → Variant 172 → Jaccard 16
→ Clusters 5 · Duplicates 14 · % multi 2.8% → 2.9%
```

Funil mata:
- SQL → Brand: **-98%** (3096/156724). Maior gargalo. Mercadona NULL
  massivo (private label Hacendado sem nome).
- Brand → Size: **-85%** (447/3096). Dentro esperado (strict pack).
- Size → Variant: **-62%** (172/447). Variant tokens ativos.
- Variant → Jaccard: **-91%** (16/172). Nomes long vs short strip
  deixa few tokens discriminantes.

## Decisão (5 fixes aditivos)

### 1. Brand filter — `extractBrand(name)` prioridade + `inferPrivateLabel` scoped

Antes: `const ba = p.a_brand ?? extractBrand(p.a_name)`. Mercadona
DB.brand=NULL + nome não cita marca (ex: "Leche entera brik 1L") →
fallback null → par rejeitado.

Agora:
```js
let ba = extractBrand(p.a_name) ?? p.a_brand;
ba = inferBrand(ba, p.a_super_slugs);  // STORE_PRIVATE_LABEL
```

- `extractBrand(name)` prio: nome detecta marca (Pascual, Danone etc)
  antes do DB (pode estar em NULL ou store label errado).
- `inferPrivateLabel` scoped single-super: quando brand remain null +
  produto só vive em 1 super conhecido → assume private label desse
  super (mercadona→Hacendado, dia→Dia, eroski/froiz/carrefour/alcampo,
  lidl→Milbona, aldi→Milsani). Mesmo pattern S245d/S260 do
  match-equivalent.

SQL `findCrossMarketPairs` ganha `array_agg(DISTINCT s.slug) AS
super_slugs` pra carregar slug (antes só carregava super_ids UUID).

### 2. `tokenContainment` expand `smaller.size ≤ 3`

Antes (S259b): só `smaller.size === 1` (ex: "original" ⊆ "patata
original").

Agora: até 3 tokens smaller ⊆ bigger. Brand+size+variant já são
sinal forte · relaxar containment pro caso "coca cola zero" (3
tokens) ⊆ "coca cola zero azucar" (4) sem precisar baixar
`tokenMin=0.6`.

### 3. `VARIANT_TOKENS` add

- `'0 0'` → `extractVariants` pre-strip `.,;:%` normaliza "0,0%" →
  "0 0 " · token discrimina cerveza "0,0% alcohol" de regular lager.
- `'tinto'`, `'rosado'`, `'espumoso'`, `'cava'` → vinho SKU types.
  Antes "Viñas del Vero tinto 75cl" colapsava com "rosado 75cl" (same
  brand+size+variant default).

### 4. `extractVariants` pre-strip pontuação

Adicionado `.replace(/[.,;:%]/g, ' ')` após NFD strip de acentos.
Permite tokens tipo `'0 0'` matchearem "0,0%" após normalização.

### 5. `dedupeMembersForSample` visual output

`(name|brand|sizeKey)` dedupe no sample visual. DB tem produtos
sync-duplicados (diferentes IDs mesmo SKU) · bucket member push
2x · sample ficava inflado. Apply idempotente (updateMany) funciona
independente · dedupe é só visual pra Boss revisar.

## Métricas dry-run v4 (prod Neon · 2026-12-04 · read-only)

| Métrica | Baseline main | **S266 v4** | Δ |
|---|---|---|---|
| SQL pairs | 156724 | 158563 | +1839 |
| Brand match | 3096 | **3315** | +219 (+7%) |
| Size match | 447 | 490 | +43 |
| Variant match | 172 | **195** | +23 |
| Token Jaccard ≥0.6 | 16 | **44** | +28 (+175%) |
| Clusters N≥2 | 5 | **14** | +9 |
| Duplicates (links novos) | 14 | **37** | +23 (+164%) |
| % multi-mercado proj | 2.8% → 2.9% | **3.3% → 3.5%** | +0.2pt |

Histogram size → #clusters: `size=3: 7 · size=4: 5 · size=5: 2`.

Baseline por super (pre-match):
```
slug           total   canon   equiv   multi  %multi
mercadona       8249      25     137     162  2.0%
dia             8001      30     522     552  6.9%
lidl            3911       0       0       0  0.0%
aldi             803       0       2       2  0.2%
eroski           746       2      11      13  1.7%
froiz            339       6       3       9  2.7%
alcampo          120       0       0       0  0.0%
TOTAL          22169       -       -     738  3.3%
```

## Nits P3 (Reviewer gate 3 flagged · documentar)

### Nit 1 — Cluster "5 Estrellas" false positive potential

Sample cluster 5 inclui:
```
cluster=5 canonical: "Cerveza sin gluten Mahou 33 cl" [Mahou|330ml]
  → "Cerveza sin gluten Mahou 5 Estrellas 33 cl" [Mahou|330ml]
  → "Cerveza sin gluten Mahou 33 cl" [Mahou|330ml]
```

"5 Estrellas" é linha premium Mahou — potencial SKU separado ser
regular. Variant_tokens adicionais `'5 estrellas'` / `'premium'`
refinariam. Deferred: Boss decide se discriminante no --apply.

### Nit 2 — Containment ≤ 3 risco false positive

`smaller.size ≤ 3` pode passar pares onde variant discriminante cai
no normalize strip. Mitigação atual: fase Variant tokens strict
(fase 3.5) já roda **antes** de Jaccard · containment só ativa
pós-variant-match. Então par só vira false positive se BOTH:
  (a) variant token discriminante miss do VARIANT_TOKENS,
  (b) tokens discriminantes caem no normalizeNameForMatch strip.

Deferred: expandir VARIANT_TOKENS conforme Boss review ou revert
containment pra `size === 1` se precisão cair.

## Alternativas descartadas

- **Lower `tokenMin` default 0.6 → 0.4**: aumenta recall mas também
  false positives (brand+size matching wrong SKU com similar words).
  Containment ≤3 é mais cirúrgico.
- **Fuzzy brand match (Jaccard brands)**: brand é dicionário discreto,
  ou mesma OR diferente. normalizeBrandForMatch já colapsa separadores
  (Coca-Cola ≡ COCA COLA) · fuzzy adicionaria "Coca Zero" ≡ "Coca
  Cola" false pos.
- **ADD column `items_merged_canonical`**: discutido no ADR 0078 (bug
  sync), não escopo S266.

## Rollout

1. Dev (este PR): fixes + spec + ADR + dry-run full prod.
2. Reviewer gate 3 · Boss audit sample 14/14 completo.
3. Boss OK user → `--apply` prod em sprint separada (não mergear este
   antes de Boss apply, ou mergear mas rodar --apply depois).

## Custo

Zero (dry-run prod read-only). Apply em sprint separada: UPDATE
batch `canonicalProductId` idempotente. Rollback SQL inline no
script header (padrão ADR 0040).

**Envelope US\$10/mês R2 preservado · zero marginal**.

## Boss guards

- Zero apply · zero migration.
- VARIANT_TOKENS adds são **aditivos strict** (nunca relaxa — mais
  discriminação).
- `inferPrivateLabel` scoped single-super: evita cross-contaminação
  (produto já cross-super tem brand real DB).
- `dedupeMembersForSample` só visual: apply idempotente independente.
- 2 nits documentados pra follow-up se precisão cair pós-apply.

## Referências

- ADR 0040 — match-cluster G3 (S232)
- ADR 0041 — recall fix (S234)
- ADR 0046 — match-equivalent piloto (S245)
- ADR 0047 — classifier refinado + inferPrivateLabel (S245d)
- ADR 0056 — product identity by (supermarket, externalId) (S252)
- ADR 0061 — matching marca nacional 6 supers (S259)
- ADR 0062 — recall Jaccard containment 1-token (S259b)
- ADR 0074 — equivalente expand 7 cats (S264/S264b)
