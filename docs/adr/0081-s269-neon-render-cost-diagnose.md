# ADR 0081 — Neon CU-h + Render bandwidth cost diagnose (S269)

**Status**: Proposto (diagnose · zero apply · aguarda OK user)
**Data**: 2026-12-04
**Sprint**: S269 (MVP cost control · P1)
**Autor**: Dev (Cesta banda)

## Contexto

Boss observou billing dezembro:
- **Neon**: 16.24 CU-h em 3.5 dias → projeção ~US$4.5/mês · estourando
  envelope US$0/mês.
- **Render**: bandwidth >70% do 5GB free tier · baseline **25MB/h
  CONSTANTE sem user** = ~600MB/dia.

Boss direção S269: diagnose (a) Neon compute CU autoscale + horas
ativas · (b) quem acorda DB · (c) baseline Render 25MB/h quem é.
Zero apply prod sem OK.

## Diagnose

### (a) Neon compute CU scale

**Observação**: sem Neon API Key acessível pelo Dev — inspeção direta
dashboard pendente Boss. Default Neon autoscale **min 0.25 CU · max
16 CU** (free tier) = pode escalar 64x pra queries pesadas (catalog-
sync upsert 8k produtos). 16 CU durante 1h = 16 CU-h.

Hypothesis: catalog-sync daily cron (Mercadona 03:00 UTC, DIA 04:30,
LIDL 05:00, Aldi 07:00) + S241 retry 3× = bursts de 15-30 min cada
que escalam compute pra 4-16 CU. Soma diária: ~2-4 CU-h pode cumprir
observação 16.24 CU-h / 3.5 dias.

**Recomendação (Boss ação dashboard)**: reduzir Neon autoscale **max
16 CU → 1 CU** (ou 2 CU se conservador). Teto compute cap bursty
spikes · catalog-sync é batch-friendly (não precisa SLA sub-second).

### (b) Who wakes Neon DB

Inspeção de código (grep schedulers + health probes):

**Daily crons catalog-sync** (`catalog-sync.schedule.ts` FULL_SCHEDULE):
```
mercadona   0 3 * * *   (UTC daily 03:00)
dia         30 4 * * *  (UTC daily 04:30)
eroski      0 5 * * *   (UTC daily 05:00 · atualmente bloqueado CDN · S268)
froiz       0 6 * * 2   (UTC weekly Tuesday · atualmente stale BullMQ repeat)
lidl        0 6 * * *   (UTC daily 06:00)
aldi        0 7 * * *   (UTC daily 07:00)
```
Cada run = burst de upserts (Mercadona 8k, DIA 8k, LIDL 4k, Aldi 800)
+ retry S241 3× = 30min total sustained compute.

**/health endpoint** (`health.controller.ts`):
- `GET /health`: shallow (no I/O, no DB) · usado por Render polling +
  keep-alive Cloudflare Worker (10min cron). **Não acorda DB**.
- `GET /health/deep` + `GET /ready`: Prisma `SELECT 1` + Redis PING.
  Rate limit 10/min. **ACORDA DB cada request**.

**Alert crons** (`alert-price-check.processor.ts` + `alert-rule-
evaluator.processor.ts`): DISABLED por default
(`ALERT_PRICE_CHECK_CRON_ENABLED=false` · `ALERT_RULE_EVAL_CRON_
ENABLED=false`) desde S257 ADR 0059 Upstash cut. **Não acorda**.

**Backfill-images cron**: DISABLED default (`BACKFILL_IMAGES_ENABLED
=false` · S213 ADR 0025 render bandwidth). GHA workflow `backfill-
images.yml` roda diariamente 03:00 UTC em runner GHA, hits Neon
direto via `scripts/backfill-images-standalone.mjs`. **Acorda
compute 1×/dia** por ~5-15min.

**Grace-reminder + user-cleanup**: crons daily (`0 4 * * *` Madrid
tz). DB queries pontuais.

**Vercel SSR**: fetchCategoriesSSR com `next: { revalidate: 3600 }`
→ 1 call/hora pela edge cache. **Acorda compute ~24×/dia** × ~100ms
= 2.4s compute/dia · negligível.

**Suspect primário**: external monitor pinging `/health/deep` ou
`/ready` em frequência alta.
- UptimeRobot free tier = 5min polling.
- Render internal readiness probe = pode ser 10-30s polling (não
  documentado).
- Better Uptime OR similar: configurável.

Se 1 ping/min × 24h × 60min = 1440/dia probes com `SELECT 1`. Mesmo
que cada query seja ~50ms, compute fica sustained → não hibernation
→ cobrança CU-h contínua.

**Recomendação (Boss ação)**:
1. Confirmar/reconfigurar monitors externos pra bater `/health`
   (shallow) · não `/health/deep` ou `/ready`.
2. Se Render tem internal readiness probe próprio, ajustar
   `readinessProbe` pra path `/health` shallow.
3. Opcional: adicionar `@Public()` throttler rate limit mais agressivo
   em `/health/deep` (hoje 10/min) · forçar queries probe só
   quando genuinamente necessário.

### (c) Render bandwidth 25MB/h baseline

25MB/h × 24h = 600MB/dia × 30d = **18GB/mês**. Free tier 5GB · estoura
~70% (observado Boss).

Suspects (código inspeção):

1. **Sentry traces outbound** (`sentry.init.ts` `tracesSampleRate:
   0.1` default · env `SENTRY_TRACES_SAMPLE_RATE` override). 10% das
   requests geram trace ~1-2KB. Keep-alive Worker 6 req/h + user
   traffic → ~1-5MB/h sampled. Não é 25MB/h sozinho.
2. **NestJS log stream → Render**: Logger default INFO logs cada HTTP
   request. Catalog-sync crons logam cada upsert (`Sync ${slug}:
   itemsProcessed=...`). Backfill-images stdout por produto. Logs
   streams via syslog → Render log drain. **Pode chegar 10-25MB/h
   em dias de sync**.
3. **Keep-alive CF Worker**: `/health` shallow retorna JSON pequeno
   (~500B). 6 req/h × 500B = 3KB/h. Negligível.
4. **Vercel ISR revalidate**: `/categories` 1 req/h. Resposta JSON
   ~5KB. Negligível.
5. **OpenTelemetry/metrics push**: zero código visível.
6. **Possible**: Render bandwidth billing conta *all outbound*
   incluindo stdout/stderr pro log collector? Depends plano.

**Suspect primário**: logger verbose stdout. Daily crons geram
centenas/milhares de log lines. Se Render conta log stream como
outbound, baseline 25MB/h faz sentido.

**Recomendação**:
1. Reduzir NestJS log level prod: `LOG_LEVEL=warn` (hoje provavelmente
   `log`) → cortar INFO lines (upsert loop logs).
2. Catalog-sync service: suprimir per-product logs (manter só sync
   summary). Backfill-images idem.
3. Sentry `tracesSampleRate 0.1 → 0.01` (1%).
4. Confirmar via Render dashboard metrics: bandwidth breakdown por
   protocolo (HTTP responses vs log stream).

## Métricas antes / propostas depois

### Antes (dry-run audit prod 2026-12-04)

**Neon** (Boss billing observação):
```
CU-h consumidas 3.5d:  16.24 CU-h
Projeção/mês:          ~139 CU-h = US$4.17 @ US$0.03/CU-h (Launch tier)
Teto Boss:             US$0/mês (free tier only)
Delta:                 US$4.17 ACIMA
```

**Render** (Boss observação):
```
Bandwidth baseline:    25MB/h × 24h × 30d = 18GB/mês
Free tier:             5GB/mês
Uso previsto:          360% do free · estouro 13GB · US$0.15/GB over
                       = ~US$1.95/mês
```

### Depois (projeção se recomendações aplicadas · aguarda OK Boss/user)

**Neon**:
- Autoscale max 16→1 CU: compute cap 4x menor em bursts · estimado
  **~4-5 CU-h/dia → 150 CU-h/mês** se bursts frequentes.
- + fix monitor pinging `/health/deep`: compute hibernation volta ·
  estimado **~1-2 CU-h/dia → 30-60 CU-h/mês**.
- Projeção US$0-US$1.5/mês · DENTRO envelope US$10/serviço.

**Render**:
- `LOG_LEVEL=warn` + silent per-product logs: baseline cai estimado
  25MB/h → 2-5MB/h · **< 3GB/mês** dentro free 5GB.
- Sentry 10% → 1% reduz outbound ~0.5MB/h.

## Boss decisões pendentes (OK user antes apply)

1. **Neon dashboard**: setar autoscale **max 16 CU → 1 CU**.
2. **Monitors externos**: configurar pra `/health` shallow (não
   `/health/deep`/`/ready`). Lista probable sources: UptimeRobot,
   Render internal readiness, Better Uptime, StatusPage, Pingdom.
3. **Env Render**: setar `LOG_LEVEL=warn` + `SENTRY_TRACES_SAMPLE_
   RATE=0.01`.
4. Opcional: Service-level cronfix sprint própria pra reduzir
   logs catalog-sync.service.ts + backfill-images.service.ts.

## Alternativas descartadas

- **Scale Neon down para Free tier**: Free tier = 0 CU-h idle, mas
  cold start toda query. Impacto user-latency inaceitável durante
  crons.
- **Mover catalog-sync pra GitHub Actions residential**: já feito
  pra backfill-images S216 ADR 0026 · catalog-sync tem custo GHA
  minutes significativo + requer refactor.
- **Prisma Data Proxy**: mais um serviço · custo adicional · não
  resolve raiz (crons são o cost).

## Verificação

- Code audit: scheduled jobs + health probes · todos mapeados.
- Sem acesso Neon API nem Render env vars (`grep` denied) · Boss
  valida dashboard.

Dry-run NÃO aplica mudanças · Boss decide item a item.

## Rollout

1. Dev (este PR): diagnose + ADR + recomendações.
2. Boss confere Neon dashboard + monitors externos + Render env.
3. OK user → aplicar recs em sequência:
   - Neon autoscale → medir Δ CU-h/dia 48h.
   - Fix monitors → medir Δ compute hibernation.
   - LOG_LEVEL=warn → medir Δ bandwidth.
4. Follow-up ADR com números reais pós-aplicação.

## Custo deste PR

Zero (dry-run + código zero · só doc). Diagnose standalone.

**Envelope US\$10/serviço preservado** (meta Boss < US\$0 Neon
+ < 5GB Render).

## Boss guards

- Zero código runtime change neste PR.
- Zero migration · zero schema.
- Zero env change prod (todas sugestões são Boss OK dependent).
- Zero acesso credentials Neon/Render (Dev não tem).
- Recomendações atômicas · podem ser rolled back individualmente.

## Referências

- ADR 0025 — S213 Render bandwidth (RETIRED_SLUGS carrefour/alcampo)
- ADR 0026 — S216 backfill-images → GHA
- ADR 0033 — S225 daily cron schedules
- ADR 0048 — S246 keep-alive CF Worker
- ADR 0059 — S257 Upstash cost cut (cron-only workers)
- Memory `project-mvp-stack-zero-cost` — envelope US$10/serviço
- Memory `project-render-bandwidth-suspended` — histórico billing
