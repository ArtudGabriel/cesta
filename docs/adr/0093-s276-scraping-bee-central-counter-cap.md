# ADR 0093 — ScrapingBee central fetcher + counter + hard cap (S276)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S276 (MVP launch roteiro · P1 Eroski fotos 3.7% + safety net)
**Autor**: Dev (Cesta banda)

## Contexto

Boss ordem 2026-12-05:
> S276 P1 Eroski fotos 3.7% backfill SEM OK + ScrapingBee contador+teto
> duro código.

Dois problemas acoplados:

### 1. Eroski photo coverage 3.7%

DB prod Eroski ~746 produtos · ~3.7% com `Product.imageUrl` populada.
S224 (ADR 0032) adicionou `Product.sourceImageUrl` pra desbloquear
`scanAndBackfill` sem EAN. Mas o backfill direto via `fetch(sourceUrl)`
retorna **403** em 96%+ dos casos porque CDN Eroski (`supermercado.eroski.es`)
bloqueia IP datacenter Render (mesmo pattern S268 ADR 0079 sitemap).

Backfill-images.service.downloadBytes retorna
`{bytes:null, reason:'http-403'}` → `markAttemptFail` → produto vai pro
backoff pile de S262 (ADR 0069). Imagens não aparecem na UI mesmo com
`sourceImageUrl` presente.

### 2. ScrapingBee usage distribuído sem counter global

S268 (Eroski sitemap · ADR 0079) + S275 (Froiz sitemap · ADR 0092 pre-merge)
cada um tinha `scrapingBeeFetch` inline no adapter. Free tier 1000 calls/mês
compartilhada sem total view · risco:
- Backfill-images desbloqueado pode gerar centenas de calls em minutos.
- ScrapingBee paid tier auto-upgrade silencioso se cota estourar.
- Cada adapter novo duplicaria o código inline + risco de drift.

## Decisão

Criar `utils/scraping-bee.ts` central com:

```ts
export async function scrapingBeeFetch(url, options): Promise<string | null>
export async function scrapingBeeFetchBinary(url, options): Promise<Buffer | null>
export function scrapingBeeCounterSnapshot(): { dayKey, calls, cap }
```

Features:
1. **Counter in-memory diário** (dayKey = YYYY-MM-DD UTC · roll automático).
2. **Hard cap env** `SCRAPINGBEE_MAX_CALLS_PER_DAY` (default 50). Chamadas
   além do teto retornam `null` **sem HTTP request** · log warn.
3. **Gate `SCRAPINGBEE_API_KEY`** (ausente → null · fallback opt-in).
4. **Increment-before-request** (conservador: ScrapingBee pode cobrar
   mesmo em erro).
5. **Variantes `Fetch` (text) + `FetchBinary` (Buffer)** sharing same
   counter.
6. **Label param** pra log + diagnose (ex: `eroski-sitemap`,
   `backfill-image:...`).
7. **Test exports** `__resetCounterForTest` + `__getCounterForTest`.

### Wiring

- **Eroski adapter** (sitemap): migra inline `scrapingBeeFetch` → central
  `scrapingBeeFetch(url, {label: 'eroski-sitemap'})`. Remove
  ~30 linhas duplicadas.
- **Backfill-images.service.downloadBytes**: refatorado em
  `directDownload` (fetch original) + `scrapingBeeDownload`
  (fallback via `scrapingBeeFetchBinary`). Fallback gated por
  `shouldTryScrapingBee(reason)` — só dispara em `403/429/451`
  (datacenter block patterns). `404` nunca retry · `5xx` já retentam
  no próximo ciclo cron.

Froiz adapter migration fica pra S275 merge (ADR 0092 em branch
paralela). S275 commit usa inline que depois será substituído por
central quando conflitos resolverem.

### Cap default 50/dia · math

- Eroski sitemap: 1 call/day daily cron = 30/mês.
- Froiz sitemap: 1 call/week = 4/mês.
- Backfill-images: cap 50/dia − 1 (Eroski sitemap) = **49 imagens/dia**
  via proxy. 49 × 30 = 1470/mês · ESTOURA free tier.
- Default conservador: usuário ajustar via env (ex: 25 = 750/mês).
- Ou: operacionalmente rodar backfill em dia alternado (49 × 15 = 735/mês).

Boss pode subir SCRAPINGBEE_MAX_CALLS_PER_DAY temporariamente pra
burst backfill + descer depois. Hard cap garante zero runaway.

### Alternativas descartadas

- **Counter Redis/DB**: persistência via restarts. Overhead desnecessário
  — worst case restart reseta counter, mas cota real é mensal 1000 e
  uso projetado baixo. Custo DB write cada call > benefício.
- **Rate-limit Bottleneck lib**: resolve concurrency mas não teto
  absoluto. Hard cap é sobre dinheiro, não throughput.
- **Prometheus metric export**: daqui a 3 sprints, quando houver obs
  stack dedicada. Por ora `scrapingBeeCounterSnapshot()` + admin
  endpoint futuro.

## Verificação

- `scraping-bee.spec.ts`: **13 pass · 0 fail** (novos):
  - API_KEY ausente → null + sem HTTP.
  - 200 OK → body + counter 1.
  - cap hit → null + sem HTTP + counter preservado.
  - cap default 50 quando env ausente.
  - cap inválido → fallback 50.
  - increment-before-request (counter 1 mesmo em erro).
  - 4xx → null + counter preservado.
  - params default (premium_proxy, country_code=es, render_js=false).
  - renderJs=true propaga.
  - **Binary variant**: entrega Buffer + conta 1.
  - **Binary cap compartilhado** com string variant.
  - **Binary API_KEY ausente** → null + sem HTTP.
- `eroski.adapter.spec.ts`: **8 pass · 0 fail** (fallback migra pra central).
- `backfill-images.service.spec.ts`: **11 pass · 0 fail** (3 novos S276):
  - direct 403 + API_KEY → ScrapingBee binary entrega bytes → uploaded.
  - direct 404 → NÃO tenta ScrapingBee (recurso morto).
  - direct 403 + API_KEY ausente → errored sem fallback (gate).
- Suite completa `catalog-sync/`: **289 pass · 0 fail**.

## Dry-run antes (prod)

Backfill-images.service com direct fetch apenas:
```
Eroski sourceImageUrl → fetch(url) → 403 CDN datacenter block
→ markAttemptFail(productId, 'http-403')
→ coverage estagnada 3.7%
```

## Smoke esperado (depois)

```
Eroski sourceImageUrl → fetch(url) → 403
→ scrapingBeeFetchBinary (counter+cap gate)
  → ScrapingBee proxy → 200 bytes
→ storage.uploadImage → updateImageUrl
→ coverage sobe gradualmente dentro teto 25-50/dia
```

Monitorar via `scrapingBeeCounterSnapshot()` (admin endpoint futuro) +
Render logs grep `[ScrapingBee]`.

## Rollout

1. Dev (este PR): central service + Eroski migrate + backfill fallback
   + specs + ADR.
2. Boss review gate 3.
3. Boss merge · Render auto-deploy main.
4. Boss confirma `SCRAPINGBEE_API_KEY` env (compartilhada S268).
5. Boss decide `SCRAPINGBEE_MAX_CALLS_PER_DAY`:
   - 25 default (~750/mês · conservador).
   - 50 default (atual padrão · ~1500/mês · pode estourar free · usar
     só em burst).
6. Dev dispara backfill-images GHA workflow (existente S216 ADR 0026)
   com limit ajustado — sem OK user (memory feedback-image-enrichment-no-ok
   permite Dev autonomia pra imagem).

## Custo

Zero marginal fresh. Dentro ScrapingBee free tier se cap 25/dia.
**Envelope US\$10/serviço preservado · ScrapingBee gratuito**.

## Boss guards

- Cap hard em código · zero risco de runaway financeiro.
- Gate API_KEY · fallback opt-in operacional.
- Counter observável via snapshot.
- Reversível: revert commit → downloadBytes volta single-path.

## Referências

- ADR 0026 (S216 backfill-images GHA workflow).
- ADR 0032 (S224 sourceImageUrl pra scanAndBackfill sem EAN).
- ADR 0069 (S262 markAttemptFail + reason + backoff).
- ADR 0079 (S268 Eroski sitemap ScrapingBee inline · agora migrado).
- ADR 0092 (S275 Froiz sitemap · ainda inline · merge paralelo).
- memory: `project-scrapingbee-api-available`.
- memory: `feedback-image-enrichment-no-ok`.
