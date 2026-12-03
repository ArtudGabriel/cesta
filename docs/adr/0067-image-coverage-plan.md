# ADR 0067 — Image coverage plan (MVP Bloco 2 fotos · S261)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S261 (Boss MVP Bloco 2)
**Autor**: Dev (Cesta banda)

## Contexto

Boss kickoff 2026-12-03 ~15:25 CET: Dev não trava esperando apply.
Rodar `scripts/audit-image-coverage.mjs` prod · colar no PR · atacar
o maior buraco (Eroski/Froiz/Alcampo 0% em 27/11). Meta: TOTAL ≥95%
ou cada super ≥90%.

## Audit S261 (prod Neon · read-only)

```
slug             total  with_image  miss+src  miss+ean  miss+dead  coverage
mercadona         8544        4046      4471         0         27    47.4%
dia               8022        4125      3866         0         31    51.4%
lidl              3844        3771        37         0         36    98.1%
aldi               822         341       442         0         39    41.5%
eroski             746           0         1         0        745     0.0%
froiz             366           0         0         0        366     0.0%
alcampo            147           0         0         0        147     0.0%
carrefour           27           0         0         0         27     0.0%
TOTAL            22518       12283      8817         0       1418    54.5%

Buckets missing:
  with sourceImageUrl:   8817  → scanAndBackfill direto (R2 upload).
  only EAN (no src):        0  → scanAndBackfill via OpenFoodFacts.
  dead (sem sinal):      1418  → precisa re-sync adapter OU populate.
```

Insights chave:

1. **8817 produtos têm sourceImageUrl mas imageUrl=null**. Scan backfill
   direto (sem OFF) resolve. Mercadona 4471 · Dia 3866 · Aldi 442 ·
   Lidl 37 · Eroski 1.
2. **Only-EAN bucket = 0**. Zero produtos dependem OpenFoodFacts.
3. **Dead bucket = 1418 produtos sem sinal**. Eroski 745 ·
   Froiz 366 · Alcampo 147 · Carrefour 27 · outros 183.
4. **Projeção scan backfill**: 12283 + 8817 = **21100 / 22518 =
   93.7%** se Boss triggera scan prod agora.

## Decisão (duas fases)

### Fase 1 (imediato · Boss aciona)

`BackfillImagesService.scanAndBackfill(limit)` já existe
(ADR 0032 S224) · prioriza sourceImageUrl non-null (repo S224).

Boss triggera via Render job OU manual API call:

```
POST /internal/backfill-images/scan { limit: 10000 }
```

Resultado esperado: **8817 R2 uploads** · cobertura 54.5% → 93.7%
em algumas horas.

**Custo R2**: 8817 PUT writes · R2 free tier 10M writes/mês ·
dentro do envelope `US$0`. Bandwidth download HTTPS (Eroski/
Mercadona/etc.): ~250KB avg × 8817 ≈ 2.2 GB · R2 ingress free ·
cota OK.

### Fase 2 (follow-up · S262 potencial)

**Dead bucket Eroski (745)**: adapter Eroski retorna
`imageUrl = ${ROOT}/images/${externalId}.jpg` deterministic.
Script `scripts/populate-source-image-url-eroski.mjs` reconstrói
URL pros produtos sem sourceImageUrl + com `product_prices.external_id`.

**Caveat atual**: audit prod mostra 0 Eroski com
`product_prices.external_id`. S252 (ADR 0056) adicionou a coluna
mas Eroski ainda não re-sincou em prod. Script fica preparado:

- Dry-run: `node scripts/populate-source-image-url-eroski.mjs` →
  "0 candidatos · aguardando re-sync adapter".
- Após Boss rodar `catalogSync.syncManualAll('eroski')`
  (persiste external_id nos 745) → `--apply` reconstrói URLs →
  scan backfill fecha coverage.

**Froiz/Alcampo/Carrefour (540 dead)**: sem URL deterministic
(Froiz scraping HTML sem padrão · Alcampo/Carrefour adapters
inativos por bloqueio Akamai S219). Defer S262.

## Alternativas descartadas

- **Batch OFF fallback agora**: zero produtos no bucket only-EAN
  (confirma: audit `missing_with_ean` = 0). OFF path não resolve nada.
- **Carrefour/Alcampo re-ativar adapters**: Memory
  `project-mvp-stack-zero-cost` VETOU (bloqueio CDN · ScrapingBee
  nativo pós-MVP). Fora scope S261.
- **Mass UPDATE product_prices.external_id Eroski via nome**:
  risky (nome ≠ adapter id). Melhor: re-sync adapter prod.

## Verificação

- `audit-image-coverage.mjs`: breakdown prod completo.
- `populate-source-image-url-eroski.mjs` dry-run: "0 candidatos"
  mensagem clara (aguarda re-sync).

## Rollout

1. Dev (este PR): audit expand + populate-eroski skeleton + ADR.
2. **Boss**: triggera `scanAndBackfill(limit=10000)` em prod.
   Monitora R2 PUT metric + logs. Coverage → 93.7%.
3. Boss (follow-up): `catalogSync.syncManualAll('eroski')` pra
   persistir external_id · depois roda `populate-source-image-url-eroski
   --apply` · roda scan backfill novamente. Coverage Eroski → 99%+.
4. Fase 2 S262 (Froiz/Alcampo/Carrefour): defer · precisa adapter
   fix ou importar manual.

## Custo

- Script audit: zero (query read-only Neon).
- Script populate Eroski: zero (UPDATE direto Neon).
- Scan backfill prod (Boss): R2 writes ~9k · dentro free tier
  10M/mês · zero custo marginal.
- Download bandwidth: Eroski/Mercadona CDN · ingress R2 gratis.

**Envelope US$10/mês R2 preservado**.

## Referências

- ADR 0008 — imageUrl Blob-only policy (S133)
- ADR 0032 — R2 scanAndBackfill via sourceImageUrl (S224)
- ADR 0056 — Product identity por (supermarket, externalId) (S252)
- Memory `project-image-coverage` — buracos Eroski/Froiz 2026-11-27
- Memory `project-cloudflare-r2-available` — bucket cesta-products
