# ADR 0096 — Aldi cobertura sitemap full 300→2966 (S280)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S280 (MVP launch roteiro · cobertura Aldi · P0-CORE)
**Autor**: Dev (Cesta banda)

## Contexto

Baseline empírico 2026-12-05 prod:

| Supermercado | DB produtos | Sitemap/ceiling | Cobertura |
|--------------|-------------|-----------------|-----------|
| Aldi         | 838         | 2966 (sitemap)  | **28%** ✗ |
| Mercadona    | ~4000       | ~4669 live mad1 | 85%       |
| Eroski       | ~4500       | ~6000           | 75%       |
| Dia          | ~12000      | SEED_QUERIES    | ~        |
| Froiz        | 366         | ~2010           | 18% (S275 pt2 deferred CF Worker spike) |
| LIDL         | SEED_QUERIES 81 | ~                 | ~        |

Aldi 28% cobertura = segundo pior · bloqueador MVP (memory
`project-mvp-definition`: catálogo real + preços reais + fotos). Pattern S219
(ADR 0028) nasceu com cap `ALDI_MAX_PRODUCTS=300` pra rollout incremental
("remover cap em sprint seguinte quando empírico confirmar estabilidade",
aldi.adapter.ts:26 pré-S280). 6 sprints passaram, cron noturno 07:00 CET
(S225 ADR 0033) estável · zero incidente Aldi.

Boss 2026-12-05:
> S280 Aldi cobertura AGORA. 838 → teto sitemap 2966. Fotos ≥90% backfill
> SEM OK (regra `feedback-image-enrichment-no-ok`). Pattern idêntico
> S275 Froiz (expand cap + backfill fotos).

## Decisão

### 1. Remover cap default

`aldi.adapter.ts:30`:
```ts
const DEFAULT_MAX_PRODUCTS = Number.POSITIVE_INFINITY;
```

Env `ALDI_MAX_PRODUCTS` **preservada** pra rollback/teste (passa int válido
positivo). Quando ausente → full sitemap (~2966 URLs).

### 2. Backfill fotos (zero código novo)

`backfill-images.service.scanAndBackfill(limit)` já resolve `sourceImageUrl`
prioritário (adapter JSON-LD `image[0]`) · fallback OpenFoodFacts via EAN
pra legacy. Aldi JSON-LD popula imageUrl desde S219.

Workflow GitHub Actions `.github/workflows/backfill-images.yml` dispara
workflow_dispatch manual pós-merge. Pattern idêntico S216 (ADR 0026):
Render fica dentro orçamento bandwidth · R2 PUTs saem runner GHA (free tier
2000min/mês).

### 3. Timing (polite rate preservada)

- Jitter politeFetchRaw 1000-3000ms × 2966 URLs ≈ **50min-2.5h** por sync.
- Cron Aldi 07:00 CET isolado (nenhum outro cron overlap · S225 ADR 0033).
- Zero mudança de rate · Aldi.es nunca reclamou de 300 URLs em 10-25min · 2966
  URLs em 50min-2.5h segue abaixo de 1 req/s médio.

## Alternativas descartadas

### Paginação em múltiplos runs

Rollover N dias (300/dia × 10 dias) descartado:
- Preço só atualiza 1x/dia per adapter · daily cron Aldi serve freshness.
- Produtos "velhos" (fora da fatia do dia) teriam preço stale 10 dias.
- Complexidade state em DB (offset persistido) · baixo ganho vs full sync.

### Paralelismo (`Promise.allSettled` chunks)

Não compatível com `politeFetchRaw` serial jitter 1-3s inter-call. Burst de
N paralelos derrotaria polite rate · risco CDN rate-limit. Aldi tolerou 300
em 10-25min sequencial · 2966 em 50min-2.5h segue mesmo RPS médio.

### Puppeteer

Não precisa. JSON-LD é SSR · zero JS necessário.

## Verificação

`aldi.adapter.spec.ts`: **10 pass · 0 fail**.
- Spec `respeita ALDI_MAX_PRODUCTS cap` preservado (env `='1'` honrada).
- Specs default (sem env) usam `cap=Infinity` · todos sitemaps mock de 1-5
  URLs passam sem truncate (comportamento esperado · pre-S280 com cap 300
  também passava).

## Smoke esperado (pós merge + deploy)

Cron Aldi próxima terça 07:00 CET (ou workflow_dispatch manual se Boss quiser
antecipar):

```
Aldi: sitemap 2966 URLs · processando 2966 (cap=Infinity)
Aldi: overlay ofertas ~192 tiles
Aldi: ~2400-2800 produtos coletados · dropouts fetch=~50 nojsonld=~20 noprice=~80 badid=0
```

DB Aldi: 838 → ~2500-2800 (>=80% sitemap).

Backfill fotos (workflow_dispatch pós-sync):
```
scanAndBackfill: ~2500 produtos sem imagem (limit=3000)
scanAndBackfill done: uploaded=~2200 fallback=~100 errored=~200
```

Target: Aldi photo-coverage ≥90% (uploaded / total Aldi DB).

## Rollout

1. Dev (este PR): adapter cap removal + ADR + specs verificados.
2. Boss review gate 3.
3. Merge · Render auto-deploy main.
4. **Backfill fotos (sem OK Boss · regra `feedback-image-enrichment-no-ok`)**:
   - Dev dispara `workflow_dispatch` manual `backfill-images.yml` com
     `limit=3000`.
   - Opcional: Dev pode antecipar sync Aldi manual via
     `node scripts/sync-aldi.ts` (se existir) ou aguardar cron 07:00 CET.
5. QA grava baseline Aldi DB prod pós-sync + fotos.

## Custo

Zero código novo. Zero infra nova.
- Aldi outbound: 2966 HTML fetches × ~15KB ≈ 45MB uma vez ao dia · dentro
  orçamento Render.
- R2 PUTs: ~2500 × 30KB ≈ 75MB storage · zero egress (R2 free egress). Free
  tier 10GB R2 preserva margem ~95%.

**Envelope US\$10/serviço preservado** · R2 free tier intocado.

## Referências

- ADR 0028 S219 (Aldi adapter nasceu).
- ADR 0026 S216 (backfill-images standalone GHA pattern).
- ADR 0033 S225 (crons noturnos agendamento).
- Memory `project-aldi-adapter-architecture`.
- Memory `feedback-image-enrichment-no-ok` (sem OK pra backfill imagem).
