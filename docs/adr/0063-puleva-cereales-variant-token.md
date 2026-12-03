# ADR 0063 — Puleva Peques 3 "cereales" como variant token (S259c)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S259c
**Autor**: Dev (Cesta banda)

## Contexto

Dry-run S259b (ADR 0062) em prod (`--limit=30000`) produziu 7
clusters cross-mercado · 19 links novos. Boss review apontou
**cluster Puleva size=6 mistura SKUs distintos**:

```
cluster=6 "Preparado lácteo con cereales de crecimiento +12 meses Peques 3 Puleva 1 L"
     → "Preparado lácteo crecimiento Peques 3 Puleva"                            ← SEM cereales
     → "Preparado lácteo con cereales crecimiento Peques 3 Puleva"               ← COM cereales
     → "Preparado lácteo de crecimiento +12 meses Peques 3 Puleva 1 L"           ← SEM
     → "Preparado lácteo con cereales de crecimiento +12 meses Peques 3 Puleva 1 L"  ← COM
     → "Preparado lácteo de crecimiento +12 meses Peques 3 Puleva 1 L"           ← SEM
```

3 produtos "con cereales" + 3 "sin cereales" · são SKUs Peques 3
distintos. Boss VETO apply · QA sample 7/7 do Dev leu mas não
checou variante "con cereales". Erro real ≥1/7 clusters · 3/19
links.

## Decisão

Adicionar `cereales` e `cereal` ao `VARIANT_TOKENS` em
`scripts/lib/brand-normalize.mjs`:

```js
'cereales', 'cereal',
```

Impacto:

- Produto "con cereales" extrai variant `{cereales}` · produto
  sem cereales extrai `{}`. Gate `variantMatch` rejeita diff.
- Dois produtos "con cereales" (ambos lados extraem `{cereales}`)
  continuam casando.
- Dois produtos sem cereales (ambos `{}`) continuam casando.

## Alternativas descartadas

- **Regex genérico "con X" de ingrediente**: amplo demais · "con
  leche" / "con chocolate" / "con miel" têm centenas de pares
  legit onde ambos lados têm. Falso negativo em cascata.
- **Threshold Jaccard mais alto (0.7+)**: rejeita Pringles e Hero
  Solo já capturados S259b legit.
- **Deixar manual Boss gate**: cluster size 6 não é one-off ·
  regredirá em outros SKUs infantis Nestlé/Nidina/Nutriben.

## Verificação

`scripts/lib/match-cluster-s259.spec.mjs` cresce de 14 → 17
testes com 3 casos Boss:

- Puleva Peques 3 "con cereales" × "sin cereales" → NÃO casa.
- Puleva Peques 3 ambos "con cereales" → casa.
- Puleva Peques 3 ambos "sin cereales" → casa.

`brand-normalize.spec.mjs` 54/54 preservado.

## Dry-run Dev `--limit=30000` em curso

Output vai em PR comment · esperado conforme kickoff Boss: ~16
links · 6-7 clusters · todos limpos.

## Rollout

1. Dev (este PR): fix + spec + ADR + dry-run full em comment.
2. Boss: confere nomes completos no DB → pede OK user → `--apply`.
3. Depois: **S260 P0-CORE** expandir equivalente LIDL/Aldi/Eroski/
   Froiz nas categorias piloto + top básicos → meta % multi ≥5%.

## Custo

Zero fila/cron/serviço novo. **Sem seção de custo estimado**.

## Referências

- ADR 0061 — Matching marca nacional 6 supers (S259)
- ADR 0062 — Matching recall variants + containment (S259b)
- Memory `project-product-matching-gap` — P0-CORE matching
