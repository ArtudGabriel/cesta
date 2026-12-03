# ADR 0065 — Equivalente expand +5 cats household (S260b)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S260b (P0-CORE)
**Autor**: Dev (Cesta banda)

## Contexto

S260 (ADR 0064) subiu grupos equivalente 66 → 90 · % multi
projetado ~3% < meta Boss 5%. Boss decisão linha 45: **expandir
categorias** até ≥5%.

S260b adiciona 5 cats household ao piloto:

1. **queso lonchas/fatiado** (Hacendado · Milbona · El Caserío).
2. **pollo** (pechuga · muslos · entero · alitas).
3. **papel higiénico** (3/4/5-capa).
4. **verduras congeladas** (guisantes · judías · menestra · brócoli).
5. **detergente** (ropa · lavavajillas · suelos).

## Decisão

### 5 novos classifiers em `scripts/lib/equivalent-types.mjs`

Head noun + guards OUT + variants scoped. Padrão herdado
S245+S249+S260.

| Classifier | typeKeys | Variants |
|---|---|---|
| `classifyQuesoLonchas` | `queso_lonchas` | tierno · curado · semicurado · edam · gouda · havarti · cheddar · emmental · light · sin_lactosa |
| `classifyPollo` | `pollo_pechuga` · `pollo_muslos` · `pollo_entero` · `pollo_alitas` | corral · bio · fileteado · canal · sin_piel |
| `classifyPapelHigienico` | `papel_higienico` | 2/3/4/5-capa · perfumado · húmedo · reciclado |
| `classifyVerdurasCongeladas` | `verdura_guisantes/judias/espinacas/menestra/brocoli/coliflor/pimiento` | natural · salteada · microondas · baby · fina |
| `classifyDetergente` | `detergente_ropa` · `detergente_lavavajillas` · `detergente_suelos` | líquido · polvo · cápsulas · concentrado · sensible |

### Guards OUT críticas

- **Queso**: rallado · crema (Philadelphia) · fresco Burgos · cuña
  parmesano · tarrina · bola (format diferente).
- **Pollo**: empanado · nugget · asado · relleno · marinado ·
  frito (ready-to-cook deli).
- **Papel higiénico**: cocina · servilletas · pañuelos · 
  desenrollable.
- **Verduras**: requer `congelad[oa]s?` — frescas FORA.
- **Detergente**: contexto ambíguo → FORA (ropa/vajillas/suelos
  obrigatório).

## Verificação

`equivalent-types.spec.mjs`: 113 → **144 pass** (31 novos).
Preservado: brand-normalize 54/54 · match-cluster-s259 17/17.

## Dry-run Dev full `--limit=30000` em prod

```
Candidates: 21727
Classified (piloto + size válido): 1104  (vs 998 pre-S260b · +106)
Buckets únicos: 342                       (vs 299 · +43)

=== MÉTRICAS ===
Groups total:                94   (vs 90 pre-S260b · +4)
Total members:               596  (vs 579 · +17)
Groups com 2+ supermarkets:  72   (vs 71 · +1)
Groups com Mercadona:        68   (vs 67 · +1)

Histogram typeKey (novos S260b):
  papel_higienico: 4  ← novo
```

Projeção % multi-mercado pós-apply: ~3.0% → ~3.2% (+0.2 pts).

Meta ≥5% **ainda NÃO atingida**. Papel higiênico foi única cat
com cross-super match no dry-run. Queso/pollo/verduras/detergente
classificam produtos mas poucos passam filter 2+ brands distintas
(pollo Hacendado só em Mercadona · verdura congelada LIDL private
em 1 super só · etc).

## Caminho pra ≥5%

Opções não cobertas pelo S260b (defer S260c):

1. **Ampliar extração de brand** em categorias household (hoje
   extractBrand foca food; marcas higiene/limpeza ausentes do
   dicionário).
2. **Adicionar supers faltantes** (Carrefour · Alcampo não têm
   catalog ativo). Boss já rejeitou em B linha 86.
3. **Relaxar guards** · risco de falso positivo.
4. **Novas cats** (snack · cerveja · pañales · desinfectante).

## Rollout

1. Dev (este PR): fix + spec + ADR + dry-run full.
2. Boss confere DB → pede OK user → `--apply`.
3. Pós-apply: medir % multi real · se < 5% iterar S260c (ampliar
   brand dict OR novas cats).

## Custo

Zero fila/cron/serviço novo. **Sem seção de custo estimado**.

## Referências

- ADR 0064 — Equivalente expand 6 supers + atún + café (S260)
- Memory `project-mvp-reached-launch-phase` — pós-MVP loop
