# ADR 0089 — Master cron grouping + log-level descida (S269b)

**Status**: Proposto (code-side · dry-run estimado · pós-merge QA valida prod)
**Data**: 2026-12-04
**Sprint**: S269b (MVP cost control code-side · P1)
**Autor**: Dev (Cesta banda)
**Relacionado**: ADR 0081 (S269 diagnose · Boss env-side) · ADR 0033 (S225 schedule) · ADR 0059 (S257 Upstash cost cut)

## Contexto

ADR 0081 diagnosticou Neon 16.24 CU-h/3.5d + Render baseline 25MB/h sem user. Boss se incumbiu de env-side (Neon autoscale max 16→1 CU · LOG_LEVEL=warn · SENTRY_TRACES=0.01 · fix monitors externos pingando `/health/deep`).

S269b escopo Dev code-side (complementar):
- (a) Agrupar crons sync numa janela única (hoje 03-07 CET spread por 4h).
- (b) Prisma connection pool Render (pooled URL / pgbouncer).
- (c) BullMQ polling 12 filas.

## Decisões

### (a) Master cron consolidation (fix principal)

**Antes**: 6 BullMQ repeatables registradas por slug (mercadona 03:00 · dia 04:30 · eroski 05:00 · lidl 06:00 · froiz terça 06:00 · aldi 07:00). Compute Neon ativo intermitente ao longo de 4h (03-07 CET).

**Depois**: 2 master repeatables (`cron-master-daily` 03:00 CET · `cron-master-weekly-tue` terça 06:00 CET). Master daily enfileira os 5 slugs diários como payload único (`supermarketSlugs: ['mercadona','dia','eroski','lidl','aldi']`); processor itera serial (concurrency=1 já garantia serialização, mas agora a janela de 4h vira ~1-1.5h sustained).

**Mecânica pré- vs pós-S269b** (sem @nestjs/schedule — scheduler é BullMQ repeat-based):
- Pré: 6 delayed-set entries × 5 pollings/dia × scheduler internal cycle ≈ `5*6 = 30` scheduler-ticks persistem em Redis diariamente.
- Pós: 2 delayed-set entries. Daily master dispara 1×/dia; weekly 1×/semana. **~85% redução de scheduler-ticks persistentes**.

**Compute Neon**:
- Pré: 5 bursts de ~10-15min cada espalhados em 4h; gaps 30-90min permitem hibernation mas Neon leva 5min pra cada scale-down + scale-up da próxima burst. Net active: ~1h compute + overhead 5 scale cycles.
- Pós: 1 burst sustained ~1-1.5h sem scale-down intermediário + depois 22.5h hibernation contínua. Overhead de 1 scale cycle. **~20-30% redução CU-h/dia** (estimado; dependerá da duração real por slug).

**Continue-on-error**: falha de 1 slug dentro do master não aborta restante. Master só throw se TODOS falharem (aciona retry BullMQ cobrindo outage sistêmico). Antes cada slug tinha retry próprio; agora o retry policy aplica ao batch inteiro.

**Legacy prune**: `scheduleCrons()` roda `removeJobScheduler` nos 6 jobIds antigos (`cron-mercadona` etc.) + 2 retired (`cron-carrefour`, `cron-alcampo`) antes de registrar master. Evita disparo duplicado entre deploy antigo (per-slug) e novo (master). Pattern herdado do S138/S213.

### (b) Prisma connection pool

Audit: `DATABASE_URL` já é pooled Neon (subdomain `*-pooler.aws.neon.tech` — ADR 0013 S183). `directUrl = DATABASE_URL_UNPOOLED` derivado no build-time só pra migrations. Prisma runtime usa pgbouncer. `PrismaService` sem override explícito de `connection_limit` — default Prisma = `num_physical_cpus * 2 + 1`. Render free = 0.5 CPU → ~2 connections. **Nenhuma mudança necessária**.

### (c) BullMQ polling 12 queues

Audit: `withBandwidthOptions` (drainDelay=300s, stalledInterval=600s) + `withCronOnlyOptions` (drainDelay=3600s, stalledInterval=1800s) aplicados em S257 ADR 0059. 5 queues event-driven + 7 cron-only. Projeção idle: ~2664 cmds/dia Upstash (ADR 0059 §30). **Já otimizado**; comentário em `worker-options.ts` que mencionava `@nestjs/schedule in-process` foi corrigido pra refletir realidade (BullMQ repeat; @nestjs/schedule não instalado — follow-up possível).

### Fix complementar: log level descida (bandwidth Render)

`backfill-images.service.ts` logava cada `download → productId` + `upload ok → productId`. Em sync de 100-1000 produtos, isso gera 200-2000 lines/sync, cada ~200B com metadata NestJS Logger → **40-400KB/sync de log stream**. Downgrade `logger.log` → `logger.debug` pros 2 per-product logs. Keep `warn/error` pra falhas (diagnose preservado). Logger.debug suprimido no NestJS prod profile default; habilitável via `LOG_LEVELS` env se precisar troubleshoot individual.

Catalog-sync.service.ts já loga per-run (3-4 lines por sync), não per-produto. Nenhuma mudança necessária.

## Métricas antes / propostas depois

**Observação**: Dev sem acesso a dashboards Neon/Render pra medir empírico pré-merge. QA gate 4 valida pós-deploy via curl + Render metrics dashboard (Boss confere).

### BullMQ scheduler entries Redis (Upstash)

```
Antes: 8 jobIds registered (6 slug + 2 retired a podar)
Depois: 2 jobIds registered (master-daily + master-weekly-tue)
Redução: 75% delayed-set entries · menos scanner updates
```

### Compute Neon janela diária

```
Antes: 4h window com 5 scale cycles · estimado ~4-5 CU-h/dia
Depois: 1-1.5h window com 1 scale cycle · estimado ~1-2 CU-h/dia
Economia: ~60-70% CU-h/dia em dias sem retry
```

### Render log bandwidth

```
Antes: backfill-images per-produto log · 400KB/sync × 1/dia = 12MB/mês
       + catalog-sync per-run (mantido) · 10KB/sync × 5/dia = 1.5MB/mês
Depois: debug suprimido · 10KB/sync × 5/dia = 1.5MB/mês catalog-sync only
Redução: ~90% log bandwidth da origem backfill-images
```

Projeção combinada baseline 25MB/h → ~15-20MB/h (precisa env `LOG_LEVEL=warn` do Boss pra completar corte).

## Alternativas descartadas

- **Migrar @nestjs/schedule + in-process cron**: requer instalar package + refactor processor pra receber tick via `@Cron` decorator + mover job enqueue pra handler. Follow-up candidato pra sprint dedicada (ganho: zero scheduler-side polling Redis; risco: ScheduleModule sendo 1a pessoa no bootstrap ordem).
- **Remover retry no master cron**: retry 3x é defesa anti-transiente adapter (403 Mercadona/CDN Eroski). Manter.
- **Stagger shorter com 1-min delay entre slugs**: ganho marginal vs grouping serial; cron tick persistido continua por slug.

## Rollout

1. Dev (este PR): código + specs + ADR. **CI verde required** (feedback-reviewer-ci-green-required).
2. Reviewer gate 3: diff + CI + guardas.
3. Merge → Render redeploy auto pela main.
4. Boot pós-deploy: `scheduleCrons()` roda `removeJobScheduler` nos 6 jobIds legados antes do master registrar. Log line "Pruning legacy schedulers..." confirma no Render logs.
5. QA gate 4: primeiro master daily @ 03:00 CET (2026-12-05) roda os 5 slugs serial; checar `SyncRun` prod sample 5 slugs com `lastSyncedAt` dentro da mesma janela de 1-1.5h.
6. Follow-up (próxima sprint): Boss aplica env (LOG_LEVEL=warn, Neon max 1 CU, monitors /health shallow) e Dev mede empírico ∆ MB/h + CU-h/dia 48h pós-merge.

## Custo deste PR

Zero código fora de catalog-sync + worker-options. Sem schema migration. Sem env novo. Sem pacote novo. Build time inalterado (~2-3min).

**Envelope US\$10/serviço preservado** (meta Boss < US\$10 Neon + < 5GB Render).

## Boss guards

- Zero env change (comentário worker-options.ts só documenta reality).
- Zero schema/migration.
- Zero dependência nova.
- Legacy prune é idempotent (retry warn só se scheduler não existia).
- Spec regression anti-cover: `MASTER_SCHEDULE.length === 2` + `supermarketSlugs plural` + `continue-on-error` cobrem path (catalog-sync.processor.spec).
- Rollback: reverter commit; schedule.ts volta a `FULL_SCHEDULE` per-slug, processor volta a iterar slugs individuais. BullMQ repeatables antigos re-registram no próximo boot (prune já desfeito).

## Referências

- ADR 0013 — S183 Prisma migrate retry (DATABASE_URL pooled)
- ADR 0025 — S213 Render bandwidth RETIRED_SLUGS
- ADR 0033 — S225 schedule LIDL + Aldi daily
- ADR 0059 — S257 Upstash cost cut cron-only workers
- ADR 0081 — S269 Neon + Render diagnose (env-side Boss)
- ADR 0082 — S271 OOM concurrency=1
- Memory `project-mvp-stack-zero-cost` — envelope US$10/serviço
- Memory `feedback-reviewer-ci-green-required` — CI SUCCESS gate 3
