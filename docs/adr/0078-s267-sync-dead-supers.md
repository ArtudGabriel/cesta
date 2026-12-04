# ADR 0078 — Sync dead supers: diagnose + updateRun fix (S267)

**Status**: Proposto
**Data**: 2026-12-04
**Sprint**: S267 (MVP launch roteiro · P0 sync stuck)
**Autor**: Dev (Cesta banda)

## Contexto

Boss observou 2026-12-04: Mercadona/DIA/LIDL/Aldi com `last_synced_at`
atualizado hoje, mas:

```
slug        active total   last_sync
mercadona   true   8249    2026-12-04 03:32
dia         true   8001    2026-12-04 05:25
lidl        true   3911    2026-12-04 05:54
aldi        true    803    2026-12-04 07:05
eroski      true    746    2026-11-24 12:45  ← 10 dias atrás
alcampo     true    120    2026-11-24 14:47  ← 10d · congelado
froiz       true    339    2026-11-24 15:19  ← 10d · congelado
carrefour   true      0    null              ← nunca sincou
```

## Diagnose (via Render logs API)

### 1. Prisma validation error `itemsMergedCanonical` (BLOQUEIO UNIVERSAL)

Todos syncs (incluindo Mercadona/DIA/LIDL/Aldi) lançam no final da
rotina `runFor`:

```
PrismaClientValidationError: Unknown argument `itemsMergedCanonical`.
Available options are marked with ?.
    at CatalogSyncService.runFor (catalog-sync.service.js:219)
    at CatalogSyncProcessor.process (catalog-sync.processor.js:74)
```

Visto prod 2026-11-24 em diante (primeiro error 2026-12-01 05:14 e
2026-12-04 05:12 em LIDL/DIA no window de retry). Catch no service
re-tenta `updateRun(run.id, { ...stats, errorMessage: message })` com
mesmo bad field → loop de falhas recursivas no errorMessage.

**Root cause**: `catalog-sync.service.ts:48,122,181` incrementa
`stats.itemsMergedCanonical` desde S228 (ADR 0037 EAN merge),
mas migration schema (sync_runs table init) NUNCA adicionou essa
coluna. Toda `updateRun(run.id, { ...stats, ... })` fica com
property Prisma rejeita.

**Por que nunca falhou 100%?** Upserts de produtos/preços acontecem
ANTES da `updateRun` final. Então last_synced_at dos ProductPrices
é escrito. Mercadona/DIA/LIDL/Aldi aparecem OK porque retry policy
S241 (3 attempts, exp backoff 5min/10min/20min) acaba fazendo um
retry chegar ao write primeiro. Mas quando adapter demora >35min de
retry window OR adapter falha por conta própria, write nunca ocorre.

### 2. Eroski CDN block (sitemap reCAPTCHA)

Logs 2026-12-04 04:00 UTC (daily cron):

```
EroskiAdapter: Eroski sitemap.xml inválido (len=20536, preview="<!doctype html>
  <html lang="es" dir="ltr"><head><base href="https://www.google.com/
  recaptcha/challengepage/"><link rel="preconnect" h...")
EroskiAdapter: Eroski sitemap source=supermercado.eroski.es/sitemap.xml
  xmlLen=20536 totalLocs=0
EroskiAdapter: Eroski categorias folha (lvl>=3): 0
CatalogSyncService: Sync eroski falhou: Eroski: 0 categorias no sitemap —
  CDN block ou sitemap vazio
```

Eroski CDN agora bloqueia IP datacenter Render (mesmo padrão GHA
runner do S263 DIA 403 ADR 0070). bareFetch retorna reCAPTCHA
challenge page em vez de XML.

**Scope S267**: diagnose apenas. Fix (ScrapingBee ou hotlink path)
deferred — não entra neste PR.

### 3. Froiz (weekly Tuesday 6:00 UTC)

Logs 2026-12-01 (último Tuesday) 06:00 UTC window: NENHUM
`CatalogSyncProcessor Running cron sync for froiz`. Mas Aldi
(daily 07:00 UTC) rodou com múltiplos `jobId` hash distintos
(`repeat:e143.../repeat:01cc.../repeat:4a58...`), indicando BullMQ
tem repeat jobs stale acumulados desde deploys passados.

Froiz 2026-11-24 last sync (Tuesday anterior) sucesseded apesar do
bug `itemsMergedCanonical` — upserts já escreveram last_synced_at.
Mas Froiz 2026-12-01 Tuesday cron NÃO FIROU. Causa provável: cron
repeat job perdeu registro após algum redeploy que trocou jobId
hash. (Mesmo padrão suspeito nas repeat jobs stale do aldi).

**Scope S267**: diagnose. Fix cleanup repeat jobs defer sprint
separada.

### 4. Alcampo (147) + Carrefour (27 / 0 em prod · 0 syncs ever)

Boss `RETIRED_SLUGS` desde S213 (ADR 0025 render bandwidth).
Cron não fire. Produtos stuck em DB com `is_active=true` ainda.

- Alcampo: 120 produtos / 46 available / last 2026-11-24.
- Carrefour: 0 produtos em prod (never synced visível).

**Scope S267**: Boss pede confirmar aparecem busca/lista com preço
velho → se sim, `is_active=false` com OK user. Este PR NÃO aplica
is_active=false (aguarda OK user); apresenta audit no body.

## Decisão (deliverable S267)

**Fix 1 (universal unblock)**: `catalog-sync.repository.ts:updateRun`
filtra `itemsMergedCanonical` do payload Prisma. Shape pública aceita
o field (compatibilidade com `SyncResult` + logs runtime), mas
destructura/omite antes do `prisma.syncRun.update()`.

Alternativa descartada: migration aditiva `ALTER TABLE sync_runs ADD
COLUMN items_merged_canonical INT DEFAULT 0`. Field é observabilidade
pura · não usada em queries nem UI · adiciona column pra guardar
contador que loga mas não lê é overhead. Preferiu-se filter em repo.

**Fix 2 (Eroski/Froiz/Alcampo/Carrefour)**: NÃO aplica aqui.
Documentado em "Rollout" abaixo.

## Verificação

- `catalog-sync.repository.spec.ts`: **11 pass · 0 fail** (2 novos
  cases S267: filtra itemsMergedCanonical + payload sem field passa
  intacto).
- TypeScript check limpo (pre-existente supertest error no e2e-spec
  não relacionado).

Smoke pós-deploy prod esperado:
- Próximo cron (Mercadona 03:00 UTC, DIA 04:30 UTC, etc) completa
  `updateRun` sem Prisma validation error → logs ficam limpos.
- Eroski cron continua falhando por CDN block (separate ADR).
- Alcampo/Carrefour continuam sem cron (RETIRED_SLUGS · esperado).

## Rollout

1. Dev (este PR): fix updateRun + specs + ADR.
2. Boss merge/deploy prod Render auto-trigger.
3. Boss decide:
   - Eroski: ScrapingBee pra sitemap-only (free tier cabe?) OR marcar
     retired tipo Alcampo/Carrefour · ADR separado.
   - Froiz: investigar BullMQ repeat jobs stale · possibly `qu bull
     clean` OR redeploy pra refresh registration · ADR separado.
   - Alcampo + Carrefour: `UPDATE supermarkets SET is_active = false
     WHERE slug IN ('alcampo','carrefour')` com OK user → UI pára
     de mostrar produtos congelados.

## Custo

Zero (filter TS-only). Fix evita 7 syncs/dia falhando (eroski 1 +
mercadona/dia/lidl/aldi 4 + weekly froiz) e elimina ruído de
Sentry/Render error logs.

**Envelope US\$10/mês R2 preservado · zero marginal**.

## Boss guards

- Zero migration (filter em runtime).
- Zero API/client-facing change.
- `SyncResult` shape público preservado (`itemsMergedCanonical`
  continua em logs + audit interna).
- Specs cobrem presence/absence do field.

## Referências

- ADR 0025 — render bandwidth · RETIRED_SLUGS carrefour/alcampo
- ADR 0033 — daily cron schedules
- ADR 0037 — S228 canonical product merge via EAN (introduziu bug)
- ADR 0041 — S241 retry policy
- ADR 0070 — DIA hotlink CDN datacenter block (padrão Eroski)
