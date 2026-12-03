# ADR 0059 — Upstash polling cost cut + Render KV migration

**Sprint**: 257
**Data**: 2026-12-03
**Branch**: `fix/s257-upstash-polling-cost`
**Status**: Aceito
**Supersedes**: ADR 0048 keep-alive (parcial — workers agora dormem apesar do Render acordado)

## Contexto

Upstash cobrou **US$113 em novembro/2026** (52.9M comandos a US$0.20/100k). Medição Boss 2026-12-03: ~500k cmds/dia atual → trajetória ~US$30/mês. User **não pode pagar Upstash** (fatura pendente).

Causa: 12 filas BullMQ (`alert-price-check`, `alert-rule-evaluator`, `backfill-images`, `basket-generation`, `catalog-sync`, `catalog-sync-manual`, `grace-reminder`, `imports`, `price-alerts`, `price-correction`, `receipts`, `user-cleanup`) com worker 24/7 polling Redis. S246 keep-alive (ADR 0048) manteve Render acordado → workers nunca dormem → polling contínuo.

Fora do envelope `project-mvp-stack-zero-cost` (~$16-18/mês).

## Decisão

### Parte A — Cortar polling (deploy imediato)

1. **Workers event-driven** (`price-alerts`, `receipts`, `catalog-sync-manual`, `imports`, `price-correction`, `basket-generation`): `drainDelay=300s` + `stalledInterval=600s` via `withBandwidthOptions`. drainDelay NÃO afeta latência de job novo (Redis notifica BRPOPLPUSH instante do `queue.add`); só controla reconnect quando blocking expira sem job.
2. **Workers cron-only** (`alert-price-check`, `alert-rule-evaluator`, `backfill-images`, `catalog-sync`, `grace-reminder`, `user-cleanup`): `drainDelay=3600s` + `stalledInterval=1800s` via **novo** `withCronOnlyOptions`. Workers acordam só via `@nestjs/schedule` cron tick in-process.

### Parte B — Migrar Upstash → Render Key Value FREE (quando User provisionar)

- User cria Render KV FREE (Oregon · rede interna · 25MB · zero cobrança por comando).
- User manda Internal URL ao Boss.
- Dev troca `REDIS_URL` em env Render `cesta-api` (service `srv-dbst4muc6qcc73a3opr0`). Boss leva se classifier bloquear env.
- Dev valida `/health/deep` + 12 filas BullMQ.
- Boss desliga Upstash depois.

Guards migração (ANTES de trocar REDIS_URL):
- `scripts/measure-bullmq-commands.mjs --dbsize` confirma total BullMQ cabe < 25MB.
- Free tier Render KV tem limite de **conexões** (não cmds) → polling cuts Parte A reduzem conexões simultâneas.

### Parte C — Regra nova pra banda

Toda feature que adiciona fila/cron/polling: body do PR tem seção **`## Custo estimado`** com cálculo `cmds/dia × US$0.20 / 100k = US$/mês`. Reviewer AJUSTE automático se falta. (Memory `feedback-pr-cost-estimate-mandatory`.)

## Projeção (polling idle 12 queues)

| estado | drainDelay | stalledInterval | cmds/dia idle | US$/mês idle |
|---|---|---|---|---|
| **ANTES** (S213 ADR 0025) | 30s | 120s | ~43 000 | ~US$2.60 |
| **DEPOIS Event** (5+1 queues) | 300s | 600s | ~2 160 | ~US$0.13 |
| **DEPOIS Cron** (6 queues) | 3 600s | 1 800s | ~504 | ~US$0.03 |
| **TOTAL idle DEPOIS** | — | — | **~2 664** | **~US$0.17** |

Job runtime adiciona ~10-15k cmds/dia em MVP (100 scans/dia + crons diários). **Total <18k cmds/dia · meta <30k atingida · ~US$1.10/mês PAYG** OU **grátis** no Render KV FREE.

Math idle por queue: `(86400/drainDelay) + (86400/(stalledInterval/1000)) = cmds/dia`.
- Event (300+600000ms): 288 + 144 = 432 cmds/dia/queue × 6 = 2592
- Cron (3600+1800000ms): 24 + 48 = 72 cmds/dia/queue × 6 = 432

## Consequências

Positivas:
- Custo Upstash cortado em **~95%** até migração; **zero** pós Render KV.
- Alertas de preço e sync continuam rodando (crons diários 03:00-07:00 CET).

Negativas:
- Alertas enfileirados fora da janela de cron esperam até próximo tick (acceitável · alerts não são tempo real).
- Render KV 25MB é limite duro — se BullMQ crescer (muitos jobs failed retidos) precisa `removeOnComplete`/`removeOnFail` tight.

Mitigação:
- Script medição valida DBSIZE antes de cada deploy major.
- `removeOnComplete`/`removeOnFail` já configurados em cada processor (varia 50-200).

## Definition of Done

- **G**: Upstash dashboard pré-fix · **W**: `scripts/measure-bullmq-commands.mjs --mins=10` · **T**: relatório anexado ao PR com cmds/fila.
- **G**: Upstash dashboard pós-fix em prod · **W**: medição 10 min mesmas filas · **T**: total extrapolado < 30 000 cmds/dia.
- **G**: Dev fila de cron diário em prod pós-deploy · **W**: dia sem job agendado · **T**: zero comandos Redis desse worker fora do tick in-process.
- **G**: PR body · **W**: seção `## Custo estimado` · **T**: cálculo mensal US$ visível.
- **G**: BullMQ DBSIZE Upstash atual · **W**: `--dbsize` · **T**: < 25MB (cabe em Render KV FREE).
- **G**: Dev troca REDIS_URL pós migration · **W**: `/health/deep` · **T**: todas 12 filas conectam.

## Links

- Memory `project-upstash-cost-incident` (US$113 nov).
- Memory `feedback-pr-cost-estimate-mandatory`.
- Memory `project-sprint-257-render-kv-migration`.
- ADR 0025 (S213) — defaults bandwidth-friendly 30s/120s (bump desta ADR).
- ADR 0048 (S246) — keep-alive CF Worker (não revertido; workers ainda dormem).
