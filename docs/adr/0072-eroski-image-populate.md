# ADR 0072 — Eroski sourceImageUrl via sitemap + data-metrics scrape (S263b)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S263b (MVP Bloco 2 fotos · pós-S263c)
**Autor**: Dev (Cesta banda)

## Contexto

S261 audit: Eroski 0.1% image coverage · 745 dead bucket. ADR 0067
skeleton depende de `ProductPrice.external_id` (S252 ADR 0056)
prod · audit 2026-12-03 S263b mostra **0/746 Eroski com external_id**
em product_prices. Caminho deterministic do skeleton cobre nada.

Boss escopo S263b 2026-12-03 ~18:10 CET: substituir skeleton por
scrape real (Alcampo fora · pós-MVP ADR 0035).

## Decisão

Reescrever `scripts/populate-source-image-url-eroski.mjs` pra scrape
live do sitemap + extração `data-metrics` (adapter pattern S124 ADR
0029) + match por normalizedName · construir URL deterministic
`${ROOT}/images/${item_id}.jpg` conforme adapter.

### `scripts/lib/eroski-image-extractor.mjs` (util pura)

- `extractTilesFromHtml(html)` — regex parse `.product-title-link
  [data-metrics="{ecommerce items[0] item_id + item_name}"]` →
  `Array<{externalId, name}>`.
- `buildEroskiImageUrl(externalId)` — `${ROOT}/images/${id}.jpg`.
- `normalizeNameLight(name)` — paridade com Froiz extractor
  (lower + strip NFD + collapse).

Zero dep (sem Cheerio) · testável fora do cesta-api.

### `populate-source-image-url-eroski.mjs` reescrito

1. `bareFetch(sitemap.xml)` (UA + Accept apenas · CDN Eroski filtra
   XHR-like headers · pattern adapter S125).
2. Parse `<loc>` · filter `>= MIN_CATEGORY_SEGMENTS=3` (adapter).
3. Sample N leaves (flag `--sample=N` · default 20).
4. Pra cada: `politeFetch` 1-3s jitter · UA Chrome 124 · extractor.
5. Match `normalizeNameLight(tile.name)` contra DB Eroski candidatos
   (sem sourceImageUrl + sem imageUrl + canonical NULL).
6. Dry-run imprime sample 20 · `--apply` grava sourceImageUrl.
7. Idempotente (dedup `seenIds` no apply).

## Verificação

- `eroski-image-extractor.spec.mjs`: **15 pass · 0 fail**
  (8 extractor incl SSR real + edge · 3 buildUrl · 4 normalize).
- **Live sample 5 categorias prod** (dry-run):
  - Eroski dead no DB: 743
  - Tiles extracted: 71
  - **Matched DB: 30** (42% match rate em 5 cats)
  - Unmatched tiles: 41
  - Fetch fail: 0/5
- **URLs validadas**: `curl -I` em 2 externalId reais retorna
  HTTP 200 (nginx CDN Eroski · sem WAF).

Match rate 42% é paridade com Froiz (44% em 5 cats · ADR 0068).
Full run `--sample=300` (cap adapter S220) extrapola:
- 71 tiles × 60 = ~4260 tiles brutos.
- Dedup externalId + match: esperado **~500-600 matches**
  (saturação em 743 dead).
- Eroski coverage: 0% → ~70-80%.

## Rollout

1. Dev (este PR): extractor + populate reescrito + spec + ADR.
2. Dev local `--sample=300 --apply` (~15min scrape · 300 req × avg
   3s jitter · polite).
3. Dev dispara workflow `backfill-images.yml` (limit=2000) ·
   drena ~500 Eroski populated + 137 Froiz miss+src.
4. Audit post-run: Eroski 0% → ≥70% · Total ≥95%.

## Alternativas descartadas

- **Re-sync adapter prod**: syncManualAll('eroski') baixa prices
  junto (~10x bandwidth) · scan backfill é cerimônia extra.
  Scrape sitemap só (sem trigger sync completo) basta.
- **Match por URL**: adapter não guarda productUrl em DB · precisa
  migration · defer.
- **Cheerio dep**: zero dep mantém util testável fora cesta-api.
  Regex suficiente pro padrão determinístico de data-metrics.

## Custo

- Scraping Dev local: ~15min · 300 reqs · zero custo.
- R2 writes pós backfill: ~500-600 PUT Eroski + 137 Froiz = ~700
  PUT · R2 free tier 10M writes/mês · envelope US$0.
- Bandwidth download Eroski CDN + Froiz CDN: ~175MB total ·
  ingress R2 gratis.

**Envelope US$10/mês R2 preservado** (feedback-pr-cost-estimate-mandatory).

## Boss guards

- Migration ADITIVA (UPDATE sourceImageUrl non-null · nunca
  nulifica).
- Dry-run default · `--apply` opt-in.
- PITR Neon timestamp impresso no --apply.
- Rollback SQL escopado por LIKE `https://supermercado.eroski.es/images/%`.
- Idempotente (dedup seenIds).

## Referências

- ADR 0029 — Eroski adapter sitemap+data-metrics (S124)
- ADR 0032 — R2 scanAndBackfill via sourceImageUrl (S224)
- ADR 0056 — Product identity external_id (S252)
- ADR 0067 — Image coverage plan (S261)
- ADR 0068 — Froiz image populate (S261b)
- Memory `project-eroski-adapter-architecture`
- Memory `feedback-image-enrichment-no-ok`
