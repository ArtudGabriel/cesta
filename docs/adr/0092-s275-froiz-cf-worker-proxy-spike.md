# ADR 0092 — Froiz CDN block → Cloudflare Worker fetch-proxy (S275 spike)

**Status**: Proposto (spike)
**Data**: 2026-12-05
**Sprint**: S275 (Froiz sync morto 8d · Boss 2026-12-05 veto ScrapingBee)
**Autor**: Dev (Cesta banda)

## Contexto

Diagnose S275 2026-12-05 confirmou:
- Froiz last_update prod: 2026-11-27 (8d stale).
- Cron weekly master (terça 06:00 CET) rodou 2026-12-02 · logs mostram
  bareFetch sitemap retornando 403 CDN block IP Render us-east.
- Eroski já tinha mesmo sintoma (S268 ADR 0079 · resolvido via SB).

Commit 1 original (abandonado): ScrapingBee fallback no Froiz sitemap
(1 call/semana). Boss 2026-12-05:

> NÃO paga, abandona ScrapingBee. Aplica AJUSTEs Reviewer nos 4 PRs;
> #280/#281 sem SB (remove fallback, remove código SB morto). Froiz:
> spike Cloudflare Worker fetch-proxy (token secreto, free tier) pro
> sitemap+páginas; se 403 também, reporta.

Trial SB 1000cr esgotado · premium 10cr/call fora envelope US\$10
([[feedback-budget-10usd-per-service]]). Cloudflare Workers free tier
= 100k req/dia · edge IP ≠ datacenter Render · zero marginal.

## Decisão (spike)

Spike em 3 artefatos:

### 1. `infra/fetch-proxy-worker/` — Worker Cloudflare

- `wrangler.toml` config + allowlist hostnames (`supermercado.froiz.com`,
  `www.eroski.es` reservado).
- `src/worker.js` — GET-only · X-Proxy-Token header · hostname
  allowlist · `redirect:'manual'` (SSRF defense) · timeout 30s.
- Deploy Boss: `wrangler secret put PROXY_TOKEN` + `wrangler deploy`.
- README.md com smoke test manual + custo (0.47% da cota free).

### 2. `cesta-api/src/modules/catalog-sync/utils/cf-worker-proxy.ts`

- `cfWorkerFetch(url, {label, timeoutMs, accept, userAgent})` util.
- Lê env `CF_WORKER_PROXY_URL` + `CF_WORKER_PROXY_TOKEN` · retorna
  null se não configurado (fail soft · caller segue sem fallback).
- Propaga UA + Accept via headers `X-Forwarded-UA` / `X-Forwarded-Accept`
  pro Worker preservar fingerprint do adapter original.
- Timeout default 35s · log warn em 4xx/5xx proxy ou thrown error.

### 3. Wire `froiz.adapter.ts`

- `loadCategoryUrls()`: bareFetch primeiro · se vazio/falha, tenta
  `cfWorkerFetch(SITEMAP_URL, {label:'froiz-sitemap'})`. Log fonte.
- `fetchHtml(url)` (category pages): se politeFetchRaw não retorna 200,
  tenta `cfWorkerFetch(url, {label:'froiz-category'})`.
- Zero mudança de contract externa · se env ausente, comportamento
  idêntico ao pre-spike (Froiz continua stuck).

## Alternativas descartadas

- **Puppeteer local scripts** (S138 pattern Carrefour): manual · Boss
  teria que rodar `npm run sync:froiz` toda semana · Render fica
  stale. Spike escolhe path automático.
- **Residential proxy pago** (Smartproxy ~US\$30/mês): acima teto
  US\$10/serviço.
- **Mudar IP Render** (deploy em outra região Oregon/Frankfurt):
  mesmo range datacenter · CDNs filtram todos.
- **Scraperless/BrightData/Oxylabs trial**: substituiria SB mas mesma
  armadilha (trial esgota · cobra depois).

## Verificação

- `cf-worker-proxy.spec.ts`: **12 pass · 0 fail**:
  - `isCfWorkerProxyConfigured`: 4 cases (ambos env · só URL · só token · nenhum).
  - `cfWorkerFetch`: 8 cases (null sem env · URL encoded · token header ·
    X-Forwarded headers · 401 · 502 · thrown · timeout opcional).
- `froiz.adapter.spec.ts`: **6 pass · 0 fail** (preservados · novo log
  `[Froiz sitemap] fonte=X` não colide com prefixo final dropouts).

## Smoke esperado (pós-deploy worker + env Render)

### Caso A — spike bem-sucedido

Cron Froiz 2026-12-09 06:00 CET:
```
[Froiz sitemap] fonte=cf-worker-proxy
Froiz sitemap xmlLen=~500000 totalLocs=~8287 categoriasLeaf=~1130
Froiz: ~2000 produtos coletados
```
Boss promove spike pra escopo Eroski também (ADR 0093 cleanup fica
reverse-ready).

### Caso B — CF edge IP também bloqueado

Log: `[cf-worker-proxy] label=froiz-sitemap target=... proxy_status=403`.
Spike reporta falha · opções próximas:
- Puppeteer local scripts (manual periodic).
- Residential proxy pago (requer budget review · acima US\$10).
- Negociar cesta como "boa cidadã" direto com Froiz (contact page).

## Rollout

1. Dev (este PR): worker + util + wire + ADR + specs.
2. Boss review gate 3.
3. Boss `wrangler deploy` + `wrangler secret put PROXY_TOKEN`.
4. Boss adiciona env no Render service cesta-gsvc:
   - `CF_WORKER_PROXY_URL`
   - `CF_WORKER_PROXY_TOKEN`
5. Boss merge · Render auto-deploy main.
6. Monitorar logs Froiz cron próximo ciclo (2026-12-09 terça 06:00 CET).
7. Se Caso A: expandir pra Eroski. Se Caso B: Dev abre follow-up spike.

## Custo

- Cloudflare Workers: free tier 100k/dia. Worst-case Froiz = ~286/dia
  (0.28% cota). Zero marginal (CF já em uso pro keep-alive).
- cesta-api: TS util + 1 wire = zero infra novo.
- **Envelope US\$10/serviço preservado · stack $0 marginal**.

## Boss guards

- Fail soft: env ausente → comportamento legado (Froiz stuck · badge
  stale vai firar post-S278 per-slug threshold weekly 192h).
- Allowlist hostname Worker (zero open proxy risk).
- Token secret via `wrangler secret put` (não comita).
- Revert: `git revert` + remover env Render se spike falhar.

## Referências

- Memory `project-scrapingbee-api-available` (abandono 2026-12-05).
- Memory `feedback-budget-10usd-per-service`.
- Memory `project-froiz-adapter-architecture` (ADR 0030 S221).
- ADR 0079 S268 (Eroski SB fallback original · removido S276 ADR 0093).
- ADR 0093 S276 (SB abandonado).
- Worker pattern: `infra/keep-alive-worker/` (existente · same account CF).
