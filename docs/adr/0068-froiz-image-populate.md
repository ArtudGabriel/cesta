# ADR 0068 — Froiz sourceImageUrl via sitemap + scraping (S261b)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S261b (MVP Bloco 2 fotos)
**Autor**: Dev (Cesta banda)

## Contexto

S261 audit: Froiz 0% image coverage · 333 produtos dead (sem
sourceImageUrl, sem imageUrl, sem EAN). Adapter Froiz (ADR 0030
S221 · pattern sitemap+html-cards) extrai img src do HTML Nuxt
SSR — não tem padrão deterministic como Eroski.

## Decisão

Script `scripts/populate-source-image-url-froiz.mjs` scrapea
amostra de categorias do sitemap · extrai cards via extractor
puro · match pelo normalizedName contra DB · grava sourceImageUrl.

### `scripts/lib/froiz-image-extractor.mjs` (util pura)

- `extractProductsFromHtml(html)` — regex retira pares
  `{name, imageUrl}` de dois padrões:
  - **Nuxt SSR real**: `<img ... class="imageDetail" src="URL">`
    seguido de `<a class="name">Name</a>` até 1200 chars depois.
  - **Legacy mock**: `<div class="product"><img><h3.name>`
    (spec compatibility).
- `normalizeNameLight(name)` — lower + NFD strip + collapse.
- `normalizeFroizImageUrl(src)` — prefixa BASE quando relativo.

Zero dep · testável fora do cesta-api.

### `populate-source-image-url-froiz.mjs`

1. GET sitemap.xml · parse `<loc>` · filtra depth 3/4 leaves
   (adapter pattern).
2. Amostra top-N categorias (default 20 · flag `--sample=N`).
3. Pra cada: polite fetch (500-1500ms jitter) · extractor ·
   normalizeFroizImageUrl.
4. Match normalizedName no DB (Froiz · canonical NULL · sem
   sourceImageUrl).
5. Dry-run imprime sample 20 matches · `--apply` grava.

## Verificação

- `froiz-image-extractor.spec.mjs`: **14 pass · 0 fail**
  (7 extractor incl Nuxt SSR real · 4 normalize · 3 edge).
- **Live sample 5 categorias prod** (dry-run):
  - Froiz dead no DB: 333
  - Cards extracted: 91
  - **Matched DB: 40** (44% match rate em 5 cats)
  - Unmatched cards: 51
  - Amostra visual confirma URLs Cloudflare (`https://froiz.com/cdn-cgi/imagedelivery/.../desktop`).

Match rate 44% em 5 categorias é ótimo pra samples. Full run
`--sample=1043` (todas leaves) extrapola:
- 91 cards × (1043/5) = ~19k cards totais (overshoot · Froiz
  prod só tem 366 produtos ativos).
- Match esperado: ≥300 dos 333 dead → **Froiz coverage ~90%+**.

## Rollout

1. Dev (este PR): extractor + populate script + spec + sample live.
2. Dev/Boss: `--sample=1043 --apply` em janela horário baixo
   · ~17min scraping (1043 × 1s jitter) · polite 1 req/s.
3. Boss triggera `scanAndBackfill` prod → R2 download+upload.
4. Audit S261 post-run: Froiz 0% → ≥90%.

## Alternativas descartadas

- **Scrape via Puppeteer**: Nuxt SSR já emite HTML completo — zero
  valor headless + CPU overhead.
- **Re-sync adapter prod**: adapter catálogo também baixa prices
  (overkill pra popular só sourceImageUrl; ~10x bandwidth).
- **Match por URL em vez de name**: Nuxt SSR path = URL produto
  mas DB não guarda · precisa migration · defer.

## Custo

- Scraping Dev local: ~17min · 1043 reqs · zero custo.
- R2 writes pós backfill: ~300 PUT · dentro free tier 10M/mês.
- Download bandwidth: ~50MB total · ingress R2 gratis.

**Envelope US$10/mês preservado**.

## Referências

- ADR 0030 — Froiz adapter pattern sitemap+html-cards (S221)
- ADR 0032 — R2 scanAndBackfill via sourceImageUrl (S224)
- ADR 0067 — Image coverage plan (S261)
- Memory `project-froiz-adapter-architecture`
