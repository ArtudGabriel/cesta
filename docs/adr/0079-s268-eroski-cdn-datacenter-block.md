# ADR 0079 — Eroski sync frozen 10d: CDN datacenter block + ScrapingBee fallback (S268)

**Status**: Proposto
**Data**: 2026-12-04
**Sprint**: S268 (MVP launch roteiro · P0 sync Eroski dead · deferred de S267)
**Autor**: Dev (Cesta banda)

## Contexto

S267 fix (merged a9886ec) resolveu `PrismaClientValidationError
Unknown argument itemsMergedCanonical` que bloqueava TODOS syncs no
update final. Mas Eroski **continua** congelado desde 2026-11-24
(10 dias), apesar do schema fix. Boss diagnose S268 pediu 3 eixos:
(a) logs Render cron últimos 7 dias, (b) erro adapter Eroski scrape,
(c) saúde fila BullMQ.

## Diagnose (via Render Logs API)

### (a) Cron executa diariamente — não é fila

Logs 2026-11-28 a 2026-12-04 (8 dias amostrados): cron `catalog-sync-
eroski` **fired todos os dias às 04:00 UTC** (ajuste de schedule
após S241 retry policy). BullMQ repeat job healthy · processor
consume · adapter entra em runtime.

### (b) Adapter Eroski: CDN reCAPTCHA challenge consistente

Logs mostram padrão idêntico desde 2026-11-28:

```
EroskiAdapter: Eroski sitemap.xml inválido (len=20536,
  preview="<!doctype html><html lang="es" dir="ltr"><head><base
  href="https://www.google.com/recaptcha/challengepage/"><link
  rel="preconnect" h...")
EroskiAdapter: Eroski sitemap source=supermercado.eroski.es/sitemap.xml
  xmlLen=20536 totalLocs=0
EroskiAdapter: Eroski categorias folha (lvl>=3): 0
CatalogSyncService: Sync eroski falhou: Eroski: 0 categorias no
  sitemap — CDN block ou sitemap vazio
```

CDN Eroski retorna página reCAPTCHA (~20.5KB HTML) em vez de XML
sitemap pra TODAS requisições de range datacenter Render. Local
residential IP (verified `curl -A "Mozilla/5.0"
https://supermercado.eroski.es/sitemap.xml` 2026-12-04 Spain):
HTTP 200 + XML válido com ~1800 locs. **Cold confirmation**:
bloqueio é por IP range, não por User-Agent ou headers.

Mesmo padrão que S263 DIA 403 (ADR 0070) · Eroski aplicou o filter
10 dias atrás (coincidência talvez com commercial campanha reCAPTCHA
anti-bot). 

### (c) Fila BullMQ healthy

Logs mostram processor executando sem erros de fila. Cron fire OK.
Adapter throws `Error: 0 categorias no sitemap` · processor captura ·
retry policy S241 (3 attempts, 5min/10min/20min backoff) · todos
retries falham por mesmo CDN block · job marked failed · próximo
cron 24h depois.

**Não há issue BullMQ** · `removeOnFail: 50` mantém histórico curto
· fila não acumula indefinidamente.

## Decisão

**Fix defensivo em este PR**: adicionar fallback ScrapingBee
residential proxy em `EroskiAdapter.loadCategoryUrls` quando
bareFetch + robots.txt fallback ambos falham com HTML inválido.

Código:

```ts
if ((!xml || !xml.includes('<loc>')) && process.env.SCRAPINGBEE_API_KEY) {
  this.logger.warn('Eroski: tentando ScrapingBee residential proxy');
  const bee = await this.scrapingBeeFetch(SITEMAP_URL);
  if (bee && bee.includes('<loc>')) {
    xml = bee;
    source = `${SITEMAP_URL} (via ScrapingBee)`;
  }
}
```

`scrapingBeeFetch` novo método privado chama `app.scrapingbee.com/
api/v1/?api_key=...&url=...&premium_proxy=true&country_code=es`.
Scoped sitemap-only (1 call/dia).

### Quota ScrapingBee atual

Prod teste 2026-12-04: `used_api_credit: 1000 / max 1000` · esgotado
este mês. Renewal `2026-12-05T14:32Z` (amanhã). Pós-renewal
disponível 1000 credits/mês. Sitemap daily cron = ~30 calls/mês =
3% do budget.

### Caveat (não resolve 100%)

Sitemap-only via ScrapingBee retorna ~1800 URLs de categorias.
Adapter então faz **até 300 fetches de página HTML** (`fetchHtml` per
categoria com `politeFetchRaw`). Essas requisições provavelmente
também sofrem CDN block (mesma origem). ScrapingBee pra TODAS seria
~300/dia × 30d = 9000/mês >> quota 1000.

**Deliverable S268**: fix sitemap fallback + diagnose. Se Eroski CDN
também bloqueia category pages (confirmar só pós-renewal 2026-12-05),
3 paths pro Boss decidir sprint-separada:

1. **Marcar Eroski retired** (`RETIRED_SLUGS.push('eroski')` como
   Alcampo/Carrefour · S213 ADR 0025): catálogo DB stuck 10d
   preserva produtos visíveis com stale badge; cron pára.
2. **ScrapingBee premium** (~US$30-50/mês · estoura envelope US$10
   per service `project-mvp-stack-zero-cost`): viabiliza full sync
   mas requer OK user upgrade.
3. **Residential proxy alternativo**: Bright Data / Oxylabs (pagos)
   ou GitHub Actions residential runners (uncertain IP range).

## Verificação

### Dry-run prod antes (último_update por super)

```
slug        total   last_sync
mercadona   8249    2026-12-04 03:32  ✓
dia         8001    2026-12-04 05:25  ✓
lidl        3911    2026-12-04 05:54  ✓
aldi         803    2026-12-04 07:05  ✓
eroski       746    2026-11-24 12:45  ❌ 10d (CDN block)
alcampo      120    2026-11-24 14:47  ❌ RETIRED
froiz        339    2026-11-24 15:19  ❌ cron BullMQ repeat stale
carrefour      0    null              ❌ RETIRED
```

### Dry-run prod depois (projeção com ScrapingBee ativado)

- Com SCRAPINGBEE_API_KEY env + quota disponível (pós 2026-12-05
  renewal): sitemap retorna 1800 locs · filtered 1317 leaves · tenta
  300 cats via politeFetchRaw.
- Se cats passam: sync completa · Eroski last_sync = today.
- Se cats bloqueiam: sync fail após "0 produtos" · last_sync
  permanece 2026-11-24.

**Zero apply prod sem OK** (Boss rule).

### Test coverage

- `cesta-api/src/modules/catalog-sync/adapters`: **59 pass · 0 fail**
  (zero regressão · scrapingBeeFetch novo método privado defensivo).
- `tsc --noEmit`: zero erros nos arquivos tocados.

## Boss decisões pendentes

1. **Adicionar `SCRAPINGBEE_API_KEY` env no Render** (pós-renewal
   2026-12-05 14:32 UTC quando quota volta).
2. Após 1ª tentativa pós-env, Boss confere logs:
   - Se Eroski sync completa → done.
   - Se cats bloqueiam → decide path 1/2/3 acima.
3. **Follow-up**: S268b (Froiz BullMQ repeat stale) + S268c
   (Alcampo/Carrefour `is_active=false` com OK user) estão em
   backlog pós-S267 ADR 0078.

## Alternativas descartadas

- **Puppeteer local no Render**: S128 OOM história · abandonado por
  memory.
- **GitHub Actions moving entire Eroski sync**: incerto se range
  Azure GH runners é bloqueado · não testável sem deploy.
- **Fix só documentar sem código**: Boss pediu "Fix em PR separado".
  Fallback ScrapingBee é zero-risk (env absent = no-op).

## Rollout

1. Dev (este PR): fallback ScrapingBee + ADR + diagnose.
2. Reviewer gate 3 · Boss audit.
3. Pós-merge: Boss decide quando setar `SCRAPINGBEE_API_KEY` env no
   Render (após renewal 2026-12-05 14:32 UTC).
4. Observar primeiro cron pós-env · laudo em 24h.

## Custo

- Código: zero (env absent = branch no-op).
- Runtime pós-env: ScrapingBee sitemap-only ~30 calls/mês = 3%
  quota 1000/mês · dentro envelope.

**Envelope US\$10/mês R2 preservado · zero marginal**.

## Boss guards

- Env guard: `if (process.env.SCRAPINGBEE_API_KEY)` · ausente = branch
  nunca executa.
- Timeout 30s · AbortSignal protege contra ScrapingBee down.
- Catch block retorna null · adapter fallback original (0 produtos +
  error throw) preservado.
- Scoped sitemap-only · category HTML continua politeFetchRaw (zero
  gasto ScrapingBee extra).

## Referências

- ADR 0025 — RETIRED_SLUGS carrefour/alcampo (S213)
- ADR 0070 — DIA hotlink CDN datacenter 403 (S263 · mesma assinatura)
- ADR 0078 — S267 sync updateRun fix (universal unblock)
- Memory `project-scrapingbee-api-available` (1000/mês free tier)
- Memory `project-mvp-stack-zero-cost` (envelope US$10/service)
