# ADR 0092 — Froiz CDN datacenter block: ScrapingBee sitemap fallback (S275)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S275 (MVP launch roteiro · P0 Froiz sync morto 8d)
**Autor**: Dev (Cesta banda)

## Contexto

Boss observou 2026-12-05 Froiz com `last_synced_at` **8 dias atrás**
(2026-11-24 15:19 CET · S267 ADR 0078 audit). S269b (ADR 0089)
migrou Froiz pro master weekly cron (`0 6 * * 2` CET · terça 06:00).

### Diagnose via Render logs API

Tue 2026-12-01 04:00 UTC (= 05:00 CET winter · tolerância cron):

```
04:00:00 [FroizAdapter] Froiz bareFetch https://supermercado.froiz.com/sitemap.xml status=403
04:00:01 [FroizAdapter] Froiz: sitemap body null
04:00:01 [CatalogSyncService] Sync froiz falhou: Froiz: 0 categorias no sitemap — CDN block ou sitemap vazio
04:00:01 [CatalogSyncProcessor] Sync froiz failed
04:00:01 [CatalogSyncProcessor] Running cron sync for froiz (jobId=repeat:e42a4b...)
04:00:02 (mesmo 403, mesma falha)
05:00:00 [CatalogSyncProcessor] Running cron sync for froiz (jobId=repeat:1012dc...)
05:00:02 (mesmo 403)
```

**3 jobIds diferentes** firing `~1h apart` — BullMQ repeatables stale
(deploys anteriores deixaram registros Redis persistidos). S269b deploy
2026-12-04 20:38 CET limpou via `removeJobScheduler(LEGACY_PER_SLUG_SCHEDULER_IDS)`
+ registrou master weekly. Próxima terça (2026-12-08) usa master
apenas.

**Root cause real**: `supermercado.froiz.com/sitemap.xml` responde 403
para IP datacenter Render. Mesmo pattern Eroski (S268 ADR 0079) +
DIA (S263 ADR 0070): CDN filtra range datacenter us-east em recursos
sensíveis. Froiz bareFetch retorna 403 sem body — pipeline aborta em
`0 categorias no sitemap`.

Pageflipping stale repeatables era sintoma; CDN 403 é a causa.

## Decisão

Aplicar pattern S268 Eroski (ADR 0079): ScrapingBee residential
proxy como fallback quando bareFetch sitemap retorna status !ok.

```ts
let xml = await this.bareFetch(SITEMAP_URL, 'application/xml, text/xml');
let source = SITEMAP_URL;
if ((!xml || !xml.includes('<loc>')) && process.env.SCRAPINGBEE_API_KEY) {
  this.logger.warn('Froiz: tentando ScrapingBee residential proxy (S275 ADR 0092)');
  const bee = await this.scrapingBeeFetch(SITEMAP_URL);
  if (bee && bee.includes('<loc>')) {
    xml = bee;
    source = `${SITEMAP_URL} (via ScrapingBee)`;
  }
}
```

Scope **sitemap-only**: 1 call/semana (Froiz cron weekly) · ~4
calls/mês. Combinado com Eroski (~30/mês daily) = ~34/mês total ·
largo margin dentro ScrapingBee free tier 1000/mês.

HTML das categorias (~300 req/cron) continua via `politeFetchRaw`
(user-agent + Accept-Language + jitter). Só o sitemap passa pelo
proxy — compra o preço mais alto só pro recurso que de fato bloqueia.

### Alternativas descartadas

- **Puppeteer self-host**: complexidade + custo RAM/CPU · rebenta
  envelope 512Mi Render (S271 ADR 0082 OOM tolerance já apertada).
- **robots.txt Sitemap directive fallback** (pattern Eroski S268
  intermediate): Froiz `robots.txt` aponta pro mesmo sitemap.xml
  bloqueado; não resolve.
- **Trocar Froiz por scraping HTML páginas públicas da home**:
  imprevisível, não cataloga todo o inventário.

## Verificação

- `froiz.adapter.spec.ts`: **10 pass · 0 fail** (3 novos specs S275):
  - 403 + API_KEY → ScrapingBee entrega sitemap válido.
  - 403 + API_KEY ausente → bubble error (sem falha silenciosa).
  - 200 OK → NÃO chama ScrapingBee (cota preservada).

Smoke pós-deploy:
- Tue 2026-12-08 06:00 CET master weekly cron → espera
  `last_synced_at` atualizado prod.
- ScrapingBee dashboard: 1 call/semana nova (tag Froiz sitemap).

### Dry-run antes (prod 2026-12-05 21:15 UTC)

```
GET /api/v1/supermarkets → froiz listado (isActive=true · lastSyncedAt
                           via DB · aguardando snapshot route pra UI)
Render logs 2026-12-01 → 3× cron froiz fire · 3× 403 sitemap · 3× fail
```

Esperado pós-apply (Tue 2026-12-08 06:00 CET):

```
Render logs → Froiz bareFetch 403 · tentando ScrapingBee → 200 · sitemap
             válido · X categorias leaf · produtos coletados
```

## Rollout

1. Dev (este PR): adapter fix + spec + ADR.
2. Boss review gate 3.
3. Boss merge · Render auto-deploy main.
4. Boss confirma `SCRAPINGBEE_API_KEY` env var presente (compartilhada
   com Eroski · já configurada S268).
5. Aguarda Tue 2026-12-08 06:00 CET · Boss confirma logs Froiz com
   sitemap-via-ScrapingBee entrega + `last_synced_at` DB avança.

## Custo

Zero marginal. +4 calls/mês ScrapingBee · dentro free tier 1000/mês
(uso total projetado ~34/mês).

**Envelope US\$10/serviço preservado · ScrapingBee gratuito**.

## Boss guards

- Scope scoped a sitemap-only (não aplicado nas 300 páginas de
  categoria · risco de estourar cota seria real).
- Gate SCRAPINGBEE_API_KEY: proxy NÃO dispara sem env · fallback é
  opt-in operacional.
- Reversível: revert commit restaura bareFetch-only.

## Referências

- ADR 0070 (S263 DIA ScrapingBee hotlink · pattern original).
- ADR 0079 (S268 Eroski CDN datacenter block · pattern aplicado aqui).
- ADR 0089 (S269b master cron weekly Froiz).
- memory: `project-scrapingbee-api-available` (API key env + free tier).
