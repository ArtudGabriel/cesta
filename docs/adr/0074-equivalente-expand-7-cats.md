# ADR 0074 — Equivalente piloto expand +7 cats (S264)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S264 (MVP Bloco 3 matching P0-CORE)
**Autor**: Dev (Cesta banda)

## Contexto

Pós-S260c apply: 57 grupos equivalentes 2+ supermarkets em prod · ~2.8%
cross-mercado. Boss meta S264 ≥5% (~100 grupos) pra MVP Bloco 3.

Boss sugestão 2026-12-03: azeite/agua já cobertos · adicionar harina,
salchicha, yogur bebível, galletas, cerveza, vino tinto. Dev probe
prod 2026-12-03:

```
harina:        70 prod · 4 supers (aldi|dia|froiz|mercadona)
salchicha:    113 prod · 6 supers
yogur bebible: 26 prod · 3 supers (aldi|dia|mercadona)
galleta:      438 prod · 5 supers (aldi|dia|froiz|lidl|mercadona)
cerveza:      382 prod · 4 supers (aldi|dia|lidl|mercadona)
vino:         562 prod · 6 supers (incl. froiz)
zumo:          36 prod · 3 supers (bonus · agregado Dev)
```

Sem qualquer uma dessas cats o piloto fica em 2.8%; essas seis todas
+ zumo deveriam destravar cobertura.

## Decisão

Adicionar 7 classifiers em `equivalent-types.mjs`:

### 1. `harina`
- Head: `^harina\b` (OUT panecillos, empanados).
- Variantes obrigatórias: trigo / integral / maíz / repostería / fuerza /
  sin_gluten / almendra / avena / centeno / espelta / garbanzo / arroz /
  semolosa.
- OUT: preparada / mezcla para rebozar / tempura / crujiente / frita /
  bebida lacteada / infantil / panificable.

### 2. `salchichas`
- Head: `^salchichas?\b`.
- OUT: en salsa / guisada / paté / crema / al ajillo / infantil.
- Variantes axis: frankfurt/viena/bratwurst/bocata/pavo/pollo/cerdo/
  ternera/queso/ahumada/cocida/vegana.

### 3. `yogur_bebible` (classify ANTES yogur_natural)
- Head: `^yogur(t)?\b` + REQUIRED `l[ií]quid[oa]|bebible|bebida`.
- Boss S264 rule: sabores aceitos quando formato é bebível (ao
  contrário yogur_natural solid-form). Rotação axis sabor + light.

### 4. `galletas`
- Head: `^galletas?\b`.
- Variantes obrigatórias: maria/digestive/chocolate/avena/integral/
  sin_gluten/rellenas/saladas/mantequilla/caramelizadas/canela/
  principe/oreo/tostadas/tosta_rica/belgas/mini/infantil/clásicas.
- OUT: cheesecake/tarta/pastel/cono/cucurucho/bomba/pan de galleta.

### 5. `cerveza`
- Head: `^cerveza\b`.
- OUT: sabor/aromatizada/michelada/con limón/kit/regalo/vaso/copa/
  caja regalo/artesana (pack-promocional não comparável unit-price).
- Variantes: sin_alcohol/sin_gluten/tostada/rubia/negra/ipa/trigo/
  lager/especial/premium/reserva/radler.

### 6. `vino_tinto`
- Head: `^vino\b` + REQUIRED `\btinto\b`.
- OUT: rosado/blanco/espumoso/cava/champagne/dulce/generoso/vermouth/
  mosto/sin_alcohol/aromatizado/cóctel/sangría/calimocho.
- Variantes: envejecimiento (gran_reserva/reserva/crianza/roble/joven)
  + cepa (tempranillo/syrah/cabernet/merlot/garnacha) + DO (rioja,
  ribera_del_duero, valdepeñas, la_mancha, toro, rueda, somontano).

### 7. `zumo` (bonus Dev)
- Head: `^zumo\b`.
- OUT: néctar/gazpacho/salmorejo/smoothie/concentrado/vegetal_con.
- Variantes axis: fruta (naranja/manzana/melocotón/piña/tomate/uva/
  clementina/mango) + exprimido (fresh squeezed ≠ UHT) + eco.

## Verificação

- `equivalent-types.spec.mjs`: **170 pass · 0 fail** (162 pré-S264 +
  17 novos casos cobrindo happy paths + OUT guards + head-noun checks
  + yogur_bebible vs yogur_natural ordering).

### Dry-run prod `--limit=30000` 2026-12-03 (read-only)

Baseline S260c (pré-S264):

```
Groups total:               92
Total members:              556
Groups 2+ supermarkets:     57  (~2.8%)
```

Pós-S264 dry-run (código deste PR · prod Neon):

```
Groups total:               169   (+77)
Total members:              1169  (+613)
Groups 2+ supermarkets:     87    (+30)
Classified (piloto):        2175
Multipack mismatch:         0 (DoD S260c preservado)
```

Histogram typeKey → #groups:

```
cerveza: 35 · zumo: 11 · agua-mineral-plana: 10 · leche-desnatada: 10 ·
galletas: 10 · vino_tinto: 9 · harina: 9 · leche-semi: 8 · leche-entera: 8 ·
pasta: 8 · cafe_molido: 7 · arroz: 5 · aceite-oliva-ve: 5 · huevos: 5 ·
pan-molde: 4 · papel_higienico: 4 · atun_aceite_girasol: 3 ·
salchichas: 3 · cafe_grano: 2 · aceite-oliva-refinado: 2 · azucar: 2 ·
yogur_natural: 2 · aceite-oliva-virgen: 2 · cafe_soluble: 2 ·
tomate_frito: 2 · atun_aceite_oliva: 1
```

Cross-super delta por nova cat (dry-run):

```
cerveza:        1 cross-super (34 single-super Mercadona-only)
vino_tinto:     1
galletas:       5
harina:         5
salchichas:     ?
yogur_bebible:  0 (26 prod fragmentaram em buckets size<2)
zumo:           9
total novos cross-super: ~21-30
```

### % multi

```
pós-apply projetado: 87 grupos 2+ supers / 2175 classified = 4.00%
                     87 grupos / 2010 Boss denom = 4.33%
Meta Boss ≥5% (≥100 grupos 2+ supers): NÃO atingida (gap -13).
```

Boss decide: aceitar 87 OR expand mais cats (zumo esgotou cross-super
óbvio · próximas candidatas fragmentadas · retorno diminuído).

## Alternativas descartadas

- **Loosen size bucketing**: single `1L` vs pack `6×330ml` iriam colapsar
  · aumenta erro % · Boss S245b regra size strict permanece.
- **Fuzzy name match (trigram)**: mudança arquitetural · S259b já tentou
  Jaccard com cluster=1 errado · defer pra sprint dedicada.
- **Adicionar mantequilla/chocolate/cereales/aceituna**: probe prod
  mostra 1-super apenas (Mercadona-only private label) · zero cross-
  super delta esperado.

## Rollout

1. Dev (este PR): classifiers + variants + 17 specs + ADR + dry-run.
2. Boss confere sample 30 (SAMPLE_GROUPS=30) nomes completos · pede
   OK user → `--apply` prod.
3. Audit pós-apply: 87 grupos 2+ supers em prod · UI selo amarelo
   expande cobertura.

## Custo

- Scripts: zero (dry-run read-only).
- Apply: UPDATE escopado equivalent_group_id (migration ADITIVA S245
  ADR 0046). PITR Neon stamp default no apply.

**Envelope US$10/mês R2 preservado · zero marginal**.

## Boss guards

- Migration ADITIVA (ADR 0046 preservado).
- Dry-run default · `--apply` só Boss após OK user (feedback-dryrun-dev-apply-boss).
- Head-noun strict · OUT guards · variant obrigatória onde fragmentado.
- Multipack mismatch=0 DoD S260c preservado.

## Referências

- ADR 0046 — Equivalente piloto 5 cats (S245)
- ADR 0047 — Classifier refinado (S245b)
- ADR 0052 — Expand +5 cats (S249)
- ADR 0064 — Expand atun + café (S260)
- ADR 0065 — Expand +5 household (S260b)
- ADR 0066 — Multipack size canonical (S260c)
- Memory `project-product-matching-gap`
- Memory `feedback-mvp-first-order`
- Memory `feedback-dryrun-dev-apply-boss`
