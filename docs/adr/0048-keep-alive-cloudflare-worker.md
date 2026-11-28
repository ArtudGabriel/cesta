# ADR 0048 — Keep-alive via Cloudflare Worker (substitui GH Actions cron)

- **Data:** 2026-11-28
- **Sprint:** S246 (Boss oversight · cold start 34.7s+36s observado em /health)
- **Status:** Aceito
- **Relaciona:** S236 (observação do throttling em GH Actions), ADR 0000 (hosting free tier)

## Contexto

Render free tier faz spin-down após 15 min idle. Primeira request pós-idle
paga ~30 s de cold start. User observou em 2026-11-28: dois GETs
`/health` consecutivos levaram 34,7 s e 36,0 s (duas instâncias friamente
inicializadas em sequência), confirmando que o cron do GitHub Actions
(`*/10 * * * *`) está **não rodando com a frequência configurada**.

Investigação:

- `.github/workflows/keep-alive.yml` configurado para rodar a cada 10 min.
- `gh run list --workflow=keep-alive.yml` mostra runs reais com gaps de
  horas (inclusive >9 h em dias de baixa atividade).
- Comportamento documentado: GitHub Actions throttla cron em repos privados
  com baixa atividade de push ([GH docs — scheduled events](https://docs.github.com/en/actions/using-workflows/events-that-trigger-workflows#schedule))
  e já tinha sido notado em S236 (comentário em `keep-alive.yml`).
- Resultado prático: Render fica frio várias horas por dia; primeira
  request de usuário real paga cold start.

Objetivo da sprint: substituir o cron por um agendador que **de fato** dispare
a cada 10 min.

## Alternativas consideradas

1. **UptimeRobot free** (5 min interval, 50 monitors)
   - Prós: zero código, 5 min intervalo.
   - Contras: cria dependência externa de conta pessoal; dashboard fora do
     perímetro Cesta; não versionável no repo.
2. **cron-job.org / EasyCron free**
   - Mesmos prós/contras do UptimeRobot.
3. **Upstash QStash**
   - Prós: já usado para BullMQ queue.
   - Contras: billing baseado em mensagens; cron a cada 10 min queima ~4,3k
     msgs/mês do free tier (500/dia na PAYG), e mistura "fila de app" com
     "infra" num único recurso.
4. **Cloudflare Worker Cron Trigger** ← **escolhido**
   - Prós: 100k req/dia free, cron em infra da Cloudflare (SLA real, sem
     throttling por repo privado), versionado em `infra/keep-alive-worker/`
     junto do resto do projeto, dashboard dedicado, logs retidos via
     `[observability]` no `wrangler.toml`.
   - Contras: mais uma plataforma (mas R2 já está lá — ver `project-cloudflare-r2-available.md`), precisa de token com `Workers Scripts:Edit`.

## Decisão

Criar Worker `cesta-keep-alive` em `infra/keep-alive-worker/`:

- `wrangler.toml` com `triggers.crons = ["*/10 * * * *"]` e
  `compatibility_date = "2026-11-28"`.
- `src/worker.js` exportando `scheduled()` (cron) e `fetch()` (debug manual).
  Ambos chamam `pingHealth(env)` que faz `GET HEALTH_URL` com timeout de 60 s
  (absorve cold start residual durante transição) e loga `{ ok, status,
  elapsedMs, bodyPreview }`. Fail soft: nunca lança.
- Env vars: `HEALTH_URL`, `TIMEOUT_MS` definidas em `[vars]`.

Deploy via `wrangler deploy` autenticado com o mesmo token usado para R2
(`R2_API_TOKEN` tem escopo `Workers Scripts:Edit` — validado em S246 com
`GET /accounts/{id}/workers/scripts` → HTTP 200).

**Replace in place** no cron existente do GH Actions: `.github/workflows/keep-alive.yml`
perde o `schedule:` trigger e fica só com `workflow_dispatch`, servindo como
botão de pânico manual (ex.: CF dashboard inacessível). Sem dois mecanismos
agendando em paralelo.

## Consequências

Positivas:

- Dyno Render fica realmente quente 24/7 (cron não throttla).
- Primeira request de usuário real vira ~200 ms em vez de ~30 s.
- Observabilidade centralizada na dashboard CF com retention.
- Custo marginal zero (free tier CF + Render free 750 h/mês — cobertura 24/7
  pede ~720 h, folga confortável).

Negativas / tradeoffs:

- Mais uma plataforma a autenticar e monitorar (mitigado: já tínhamos R2
  deployado pela mesma conta e token).
- Se CF Worker tem incident, keep-alive para. Monitor via
  Render metrics em paralelo (se dyno dormir, fica óbvio).

Operacional:

- DoD S246: três execuções consecutivas do cron Worker com intervalo ≥15 min
  e `/health` < 2 s em todas (evidência via `wrangler tail` ou dashboard
  Cron Events).
- Manual trigger GH Actions `keep-alive.yml` fica como fallback se CF cair.
- Se token R2 não tiver `Workers Scripts:Edit`, gerar novo token com os dois
  escopos (R2 + Workers) e rotacionar em
  `$env:USERPROFILE\.claude\secrets\cloudflare-r2.env` (não commitar).

## Evidência (preencher após deploy)

- Deploy inicial: _(URL + versão wrangler)_
- 3 runs consecutivos ≥15 min apart:
  1. _(timestamp, status, elapsedMs)_
  2. _(timestamp, status, elapsedMs)_
  3. _(timestamp, status, elapsedMs)_
