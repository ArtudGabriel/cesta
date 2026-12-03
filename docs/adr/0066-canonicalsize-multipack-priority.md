# ADR 0066 — canonicalSize multipack priority (S260c)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S260c (Boss VETO apply S260/S260b)
**Autor**: Dev (Cesta banda)

## Contexto

Boss review dry-run S260b em prod identificou **14 membros multipack
misturados em grupos de unidade** (7 grupos):

- `[atun_aceite_girasol · 52g]` contém "Isabel 6×52g" + "Isabel 3×52g"
  + "Isabel 52g" (single).
- `[cafe_molido · 250g]` contém "Dia Cafetería 2×250g" + "La Estrella
  2×250g" + "Marcilla 250g" (single).
- `[yogur_natural · 110g]` contém "Danone 4×110g" + "Oikos 4×110g".
- `[atun_natural · 56g]` contém "Calvo 3×56g".

Esses são SKUs distintos no mundo real: um lata vs pack-3 vs pack-6.
UI mostraria o preço do single/pack ao usuário misturando, induzindo
erro de decisão. QA sample 30 não pegou (amostra pequena).

## Raiz

```js
// scripts/lib/equivalent-types.mjs (pre-S260c)
export function canonicalSize(name, packageSize, packageUnit) {
  const fromDb = sizeFromDb(packageSize, packageUnit);
  if (fromDb) return fromDb;           // ← DB ganha sempre
  return parseSize(name);
}
```

Adapter Eroski/Froiz guarda `packageSize=52` + `packageUnit=GRAM`
pra "Atún Isabel 6 x 52 g" (não há coluna `pack` na tabela Product).
`sizeFromDb` retorna `{value:52, unit:'g', pack:1}` idêntico ao
single "Atún 52 g". Multipack extração do name é skipada porque DB
tem valor.

## Decisão

Priorizar `parseSize(name)` SÓ quando ele detecta multipack
(`pack>1`). Single-pack continua regra 6 ADR 0047 (DB autoritativo).

```js
export function canonicalSize(name, packageSize, packageUnit) {
  const fromName = parseSize(name);
  // S260c: multipack só vem do name (DB guarda unidade). Prioritário.
  if (fromName && fromName.pack > 1) return fromName;
  // S245b (ADR 0047 rule 6): single-pack → DB authoritative.
  const fromDb = sizeFromDb(packageSize, packageUnit);
  if (fromDb) return fromDb;
  return fromName;
}
```

Effect: `canonicalSize("Atún Isabel 6 x 52 g", 52, "GRAM")` agora
retorna `{value:52, unit:'g', pack:6}` · `sizeCanon` serializa
`52g×6` · bucket separado do `52g` single.

### Sanity check inline no harness

`scripts/match-equivalent.mjs` imprime nova métrica após MÉTRICAS
S245b:

```
Multipack mismatch:  N membros em M grupos  ← S260c DoD = 0
```

Heurística estreita (reduz false positive):

- Se member name tem `N x M UNIT` explícito → pack real = N.
- Se N ≠ pack do bucket → MISMATCH.
- Formatos alternativos (`N unidades`, `N+M uds`, `huevo_qty_12`)
  NÃO são comparados (vêm via `sizeFromDb` UNIT ou variantCanon —
  flagar falso positivo histórico).

## Verificação

`equivalent-types.spec.mjs`: 144 → **151 pass** (7 novos S260c
cobrindo Atún 6×52, 3×52 · Café 2×250 · Yogur 4×110 · Atún 3×56 ·
sizeCanon serializer · equivalentGroupKey separa single de multi).

Preservado: brand-normalize 54/54 · match-cluster-s259 17/17.

## Dry-run Dev full `--limit=30000` em prod pós-fix

```
Buckets únicos: 342 → 367  (+25 buckets por separação multipack)
Groups total:    94 → 92   (-2 grupos que mesclavam erradamente)
Total members:   596 → 556 (-40 members no bucket certo, alguns
                              ficaram single/pack-isolado < 2 brands)
Groups 2+ supers: 72 → 57  (-15)
Groups com Mercadona: 68 → 54  (-14)

Multipack mismatch:  0 membros em 0 grupos  ← DoD atingido
```

Métricas caíram porque alguns grupos cross-super eram FALSOS
(misturavam single e multipack). Grupos reais preservados.
Projeção % multi: 3.2% → ~2.8%. Boss decide: apply correto ou
expandir (S260c-b).

## Rollout

1. Dev (este PR): fix canonicalSize + check inline + spec + ADR +
   dry-run full com "mismatch = 0" comprovado.
2. Boss confere DB → pede OK user → `--apply`.
3. Depois: S261 MVP Bloco 2 fotos (parado mas pronto no branch
   feat/s261-image-coverage).

## Custo

Zero fila/cron/serviço novo. **Sem seção de custo estimado**.

## Referências

- ADR 0047 — Classifier refinement (regra 6 DB authoritative)
- ADR 0064 — Equivalente expand 6 supers + atún + café
- ADR 0065 — Equivalente expand +5 cats household
- Boss direction 2026-12-03 ~15:45 CET — VETO S260/S260b apply
