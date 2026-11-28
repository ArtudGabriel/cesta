# ADR 0051 — Match-cluster recall fixes para marca nacional cross-super (S248c)

- **Data:** 2026-11-28
- **Sprint:** S248c (Boss opção C pós S248b diagnostic · bug #11 marca nacional
  Coca-Cola / Milka cross-super forma 0 clusters em prod)
- **Status:** Aceito
- **Relaciona:** ADR 0040 (S232 cluster-based match), ADR 0041 (S234 recall
  fix brand/size/seed)

## Contexto

S248b diagnose read-only rodou contra prod 2026-11-28 e reportou:

- 66 produtos ILIKE `%coca%` OR `%milka%` ativos.
- 743 pares cross-super candidatos.
- **0 pares passam todos os gates do match-cluster.**

Boss leu o dump inteiro e escolheu opção C: corrige só os 3 gates reais que
o diagnostic apontou como falhas sistemáticas de pipeline (RC1 size, RC2
brand, RC3 jaccard), sem alterar lógica Milka 150/300 vs 125/250 (tamanhos
reais diferentes — não há overlap de catálogo) OR LIDL pkg=1 para gadgets
(categoria errada — classifier não é o lugar pra filtrar).

## Decisão

### RC1 — SIZE multipack total match (`scripts/lib/brand-normalize.mjs`)

Adapter Mercadona guarda bundle de refresco como volume TOTAL do pack
(`pkg=3.96 LITER` para 12×330 ml). DIA guarda per-unit × count (`name="12 x
330 ml"` → `{value:330, unit:'ml', pack:12}`). Comparação literal falha
porque `3960 ≠ 330`.

Fix: `sizeMatchEff` agora bate quando UM dos lados tem `pack=1` e o outro
tem `pack>1` e o `value` do lado pack=1 é exatamente `value * pack` do
multi-pack. Scope estrito — ambos lados com `pack>1` continuam exigindo
igualdade literal (evita "2×500 g" casar com "4×250 g").

### RC2 — BRAND normalize separador (`scripts/lib/brand-normalize.mjs`)

Adapters estocam brand sem normalização consistente: LIDL "COCA COLA"
(sem hifen, maiúsculas) vs DIA "Coca-Cola" (hifen, title-case).
Comparação `toLowerCase()` sozinha deixa passar: `"coca cola" !== "coca-cola"`.

Fix: nova função `normalizeBrandForMatch(brand)` → lowercase + NFD strip
diacritic + colapsa hyphens/whitespace. `match-cluster` compara
normalizados. `extractBrand` continua retornando a forma canônica do
dicionário (forma amigável para UI/logs).

### RC3 — JACCARD vazio bilateral (`scripts/match-cluster.mjs`)

`normalizeNameForMatch` strip brand+size+generic deixa `"Coca-Cola 2 L"`
com norm = `""` vazio. `tokenJaccard` entre dois sets vazios retornava
0.0 (Set.size === 0 early return) — par com brand+size+variant OK
morria no gate token.

Fix: quando AMBOS os lados normalizam pra `""`, trata como match idêntico
(Jaccard = 1.0). Semanticamente: o nome inteiro era brand+size+variante
(todos já checados); não há palavras discriminantes extras pra debater.
Scope: AMBOS vazios — um lado vazio (outro tem palavras discriminantes)
continua falhando como antes (conservador).

### Script diagnostic incorporado

`scripts/diagnose-coca-milka-cluster.mjs` (originalmente em S248b/PR#236
fechado) agora vive no repo como ferramenta de regressão. Útil pra reavaliar
clusters Coca-Cola / Milka quando adapters mudarem ou após novos sprints de
ingestion.

## Resultado dry-run full prod (post-fix)

**Diagnose (cross-super pair analysis)**:

```
Antes S248c: 0/743 pares passam.
Pós  S248c: 5/743 pares passam.
```

Pares que agora fecham:

| # | DIA | Mercadona | jacc |
|---|-----|-----------|------|
| 1 | Coca-Cola 2 x 2 L | Refresco Coca-Cola (pkg=4 L) | 1.00 |
| 2 | Coca-Cola zero azúcar 12 x 330 ml | Refresco Coca-Cola zero azúcar (pkg=3.96 L) | 1.00 |
| 3 | Coca-Cola zero azúcar 12 x 330 ml | Refresco Coca-Cola zero azúcar zero cafeína (pkg=3.96 L) | 0.67 |
| 4 | Coca-Cola zero azúcar zero cafeína 12 x 330 ml | Refresco Coca-Cola zero azúcar (pkg=3.96 L) | 0.67 |
| 5 | Coca-Cola zero azúcar zero cafeína 12 x 330 ml | Refresco Coca-Cola zero azúcar zero cafeína (pkg=3.96 L) | 1.00 |

**Match-cluster full dry-run**: 2 clusters formados (ambos Coca-Cola).

```
cluster=4 canonical "Refresco Coca-Cola zero azúcar" (Mercadona pkg=3.96L)
   → Coca-Cola zero azúcar 12 x 330 ml (DIA)
   → Coca-Cola zero azúcar zero cafeína 12 x 330 ml (DIA)
   → Refresco Coca-Cola zero azúcar zero cafeína (Mercadona pkg=3.96L)

cluster=2 canonical "Refresco Coca-Cola" (Mercadona pkg=4L)
   → Coca-Cola 2 x 2 L (DIA)
```

**Zero regressão em match-equivalent** (50 grupos / 23 cross-super · igual
pré-fix) e em equivalent-types specs (57/57 pass). Brand-normalize specs
46/46 pass.

## Gap conhecido

Pares #3 e #4 (jacc=0.67) são **falsos positivos parciais**: Mercadona
`"zero azúcar zero cafeína"` deveria ser distinto de DIA `"zero azúcar"`
puro. A regex `VARIANT_TOKENS.sin cafeina` requer o literal `"sin cafeina"`
(hífen/espaço) e não casa `"zero cafeína"` que Mercadona usa. Resultado:
cluster=4 une 4 produtos que deveriam formar 2 clusters de 2.

Impacto: no catálogo atual (apenas 4 produtos Coca-Cola Mercadona/DIA zero-
family), o usuário ainda vê Coca-Cola zero mais barata (preço real, mesmo
produto família). Semântica errada em _which exact SKU_ mas preço ≈ correto
(DIA 12×330ml ≈ Mercadona 3.96L).

Fora de escopo S248c: Boss decidiu os 3 RCs do diagnostic; token variant
extension vira S249+ se Boss quiser.

## Alternativas consideradas

1. **Fix S248c atual (3 RCs mínimos)** ← escolhido.
2. Adicionar `"zero cafeina"` / `"cero cafeina"` / `"descafeinado"` ao
   `VARIANT_TOKENS` — rejeitado por Boss: scope-creep (classifier pode
   abrir outros falsos positivos).
3. Adapter-level fix: Mercadona normaliza pack em ingestion — melhor
   solução, mas requer re-ingest + schema add (`isBundle` etc). Postponed.

## Gate triplo Boss (S245c/d/S247 protocol)

1. **Reviewer gate 3** — code review das 3 mudanças + spec coverage.
2. **Boss dry-run inteiro** — `node scripts/match-cluster.mjs` + ler log.
3. **QA amostra pré-apply** — spot-check 5 pares em `/produto/:id` /
   `/comparar`.
4. **Boss `--apply`** — `node scripts/match-cluster.mjs --apply` + PITR Neon.

## Rollback

```sql
UPDATE products SET canonical_product_id = NULL
WHERE canonical_product_id IS NOT NULL
  AND updated_at > '<PITR timestamp>';
```

Scripts revertíveis via `git revert` dos commits S248c.
