# ADR 0061 — Matching marca nacional 6 supers (S259)

**Status**: Proposto (dry-run pendente)
**Data**: 2026-12-03
**Sprint**: S259
**Autor**: Dev (Cesta banda)

## Contexto

Produto central Cesta = comparar preço entre mercados. Hoje:

- ~11k produtos ativos em prod.
- 45 links `canonicalProductId` (só Mercadona × DIA, pelo histórico).
- 66 grupos `equivalentGroupId` (piloto 5 categorias S245 + expand S249).

Roteiro MVP passo 10 (preço em cada mercado) falha pra quase tudo que
não seja marca própria Mercadona ou produto já canonicalizado. Memory
`project-product-matching-gap`: **nenhuma feature nova de catálogo
antes do matching**.

Boss direction 2026-12-03: estender `match-cluster.mjs` (S232 G3 →
S234 recall → S248c recall fixes → S255 pack strict) pra cobrir
TODOS os 6 supers em prod: Mercadona · DIA · LIDL · Aldi · Eroski ·
Froiz. Foco: **marcas nacionais** (Coca-Cola · Milka · Danone ·
Nestlé · Pascual · Puleva · ColaCao · Central Lechera · etc).

## Decisão

Mudanças **só no harness + spec**. Pipeline (brand+size+variant+Jaccard)
mantido igual a S248c+S255 — ele já é cross-mercado DISJOINT
(`NOT (d.super_ids && c.super_ids)`), então 6 supers vêm de graça
desde que os preços estejam lá. Prod intacto até Boss rodar `--apply`.

### Ampliações `scripts/match-cluster.mjs`

1. **Baseline inline** (fase `[0/6]`): query SQL por super que mostra
   produtos ativos / # com canonical / # com equivalent / # multi-mercado
   / %. Imprimo ANTES do pipeline. Linha TOTAL agregada.
2. **Nomes COMPLETOS**: remover `.slice(0, 48)` no sample QA. Boss
   kickoff pede nomes inteiros no laudo (verificação manual).
3. **Section dedicada "Clusters N>2"**: atenção extra pra Boss review
   — clusters maiores que par (3+ membros) listados à parte.
4. **Métrica S259 (projeção dry-run)**: links novos projetados +
   % multi-mercado pós-apply hipotético (basePct → projectedPct + delta).
5. **CLI `--sample=N`**: amplia amostra do QA (default 30 preservado).

### Novo spec test set fixo

`scripts/lib/match-cluster-s259.spec.mjs` com 9 testes zero-deps:

**Casos que DEVEM casar** (6):
- Coca-Cola Zero 2 L — Mercadona × DIA
- Coca-Cola Zero lata 330 ml — DIA × LIDL (brand null em um lado)
- Milka Leche 125 g — Eroski × Froiz (brand null em um lado)
- ColaCao — Aldi × Mercadona (separador variante)
- Danone natural pack 4×125 g — DIA × Aldi (multi-pack)
- Puleva Omega 3 1 L — Mercadona × LIDL

**Casos que NÃO devem casar** (3):
- Coca-Cola Zero vs Original (variant diferente)
- Coca-Cola 2 L vs lata 330 ml (size diferente)
- Milka vs Nestlé (brand diferente)

Spec exercita o pipeline inteiro (brand match + size match + variant
match + token Jaccard ≥ 0.6) exatamente como o script real roda.

### Fluxo de rollout

1. **Dev (este PR)**: baseline + script ampliado + spec fixo.
2. **Boss**: `node scripts/match-cluster.mjs --limit=2000 --sample=60`
   em prod (read-only · dry-run default). Inspeciona:
   - Baseline por super no header.
   - Amostra 60 clusters com nomes completos.
   - Section "Clusters N>2" (atenção manual).
   - Métrica final: links novos + % projetado.
3. **DoD gate**: QA sample 30 seed fixo com nomes completos · erro
   ≤ 1/30. Links ≥ 3× atual (≥135). ≥4 supers cobertos.
4. **Apply**: SÓ Boss roda `--apply` após OK do user. PITR snapshot
   impresso no script header + rollback SQL colável no PR.

### Rollback

Impresso automaticamente no header do script quando `--apply`:

```sql
UPDATE products
SET canonical_product_id = NULL
WHERE canonical_product_id IS NOT NULL
  AND updated_at > '<PITR_TIMESTAMP>';
```

PITR Neon serve de salvaguarda adicional.

## Alternativas descartadas

- **Mudar pipeline**: sem evidência de que S248c+S255 falham aqui.
  O gap é cobertura (poucos pares disjuntos) — rodar o harness em
  prod resolve.
- **Baixar threshold Jaccard pra 0.4**: regride contra falsos
  positivos cobertos no spec. Manter 0.6.
- **Filtro explícito "só marca nacional"**: redundante — o pipeline
  já exige `brand_eff != null` em ambos lados, e marca nacional
  está no dicionário S234 (`extractBrand`). Marcas próprias
  (Hacendado, Alcampo, etc) não casam com marca nacional de outra
  rede porque brand_eff difere.

## Custo

Zero fila nova, zero cron novo, zero serviço novo. O harness roda
localmente contra Neon prod (read-only dry-run), 1 conexão Prisma
pontual. Nenhum impacto Upstash/Render KV. **Sem seção de custo
estimado · kickoff explícito ("Zero fila/cron novo → sem seção
custo").**

## Métricas de validação (DoD G/W/T kickoff)

- [ ] G dry-run prod, W QA sample 30 seed fixo com nomes completos,
      T erro ≤ 1/30.
- [ ] G dry-run, W contagem, T links ≥ 3× atual (≥135) cobrindo ≥4 supers.
- [x] G test set, W spec, T todos casam onde existem nos 2 mercados
      (9/9 verde local).
- [ ] G `--apply`, W só Boss roda após OK user · rollback SQL no PR.

## Referências

- ADR 0040 — Match-cluster G3 cluster-based
- ADR 0041 — S234 recall fix brand/size
- ADR 0051 — Match-cluster recall fixes (S248c)
- ADR 0058 — Match-cluster pack strict (S255)
- Memory `project-product-matching-gap` — matching = P0-CORE
- Memory `project-mvp-reached-launch-phase` — pós-MVP loop
