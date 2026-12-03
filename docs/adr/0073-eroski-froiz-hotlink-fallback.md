# ADR 0073 — Eroski + Froiz hotlink fallback (S263b)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S263b (MVP Bloco 2 fotos · companheiro ADR 0070 + ADR 0072)
**Autor**: Dev (Cesta banda)

## Contexto

ADR 0072 implementou populate `sourceImageUrl` Eroski via scrape
sitemap + data-metrics + match por normalizedName. Primeira `--apply`
`--sample=300` prod gravou 117 sourceImageUrl. Trigger workflow
`backfill-images.yml` (limit=500) revelou:

```
uploaded=7  errored=66  fallback=427  scanned=500
```

Logs do Render GHA runner mostram `download fail → http-403` em todos
produtos Eroski. Mesma assinatura do DIA S263 (ADR 0070): CDN bloqueia
range de datacenter (GitHub Actions + Render) mas aceita IP residencial
(verified `curl -I` local = HTTP 200 nos mesmos URLs).

Froiz 137 miss+src (ADR 0068) ainda não drenados na primeira run por
ordenação do findCandidates (priorizam imageAttemptedAt NULL + failCount
baixo · Eroski 117 novos tomaram primeiros slots). Froiz CDN
Cloudflare image delivery funciona de GHA (R2 upload viável), mas
hotlink mantém zero custo + fluxo simétrico com Eroski.

## Decisão

Aplicar pattern ADR 0070 (DIA hotlink `imageUrl = sourceImageUrl`) a
Eroski + Froiz. Zero R2 PUT · zero bandwidth · navegador do usuário
baixa direto do CDN origem.

### Opções descartadas

- **Render worker proxy** (Eroski): Render também range datacenter ·
  provavelmente mesmo 403 · pattern DIA já descartou idem.
- **ScrapingBee proxy residencial**: free tier 1000 calls/mês ·
  Eroski 117 + eventual expand → cota insuficiente · VETO stack $0.
- **R2 upload só pra Froiz**: inconsistência arbitrária · hotlink
  zero-custo cobre os dois com 1 pattern único.
- **Re-rodar backfill com limit maior**: Eroski continua 403 ·
  queima minutos GHA sem ganho.

### Tradeoff conhecido

- **Prós**: zero R2 PUT · zero bandwidth · deploy em 1 UPDATE batch.
- **Contras**: se Eroski/Froiz mudar CDN (revogar hotlink), scanAndBackfill
  NÃO sobrescreve `imageUrl` managed-only (StorageService.isManagedUrl
  trata só R2 URLs) · requer novo hotlink run. Risco baixo · MVP
  prioriza coverage agora.

## Scripts

- `scripts/hotlink-eroski-images.mjs` — UPDATE batch `imageUrl =
  sourceImageUrl` pros Eroski com `image_url IS NULL AND
  source_image_url IS NOT NULL`. Reset `imageFailCount=0 +
  imageLastError=null`. Rollback SQL inline por timestamp.
- `scripts/hotlink-froiz-images.mjs` — idem · filter `s.slug='froiz'`.

Pattern idêntico ADR 0070 · dry-run default · `--apply` opt-in · PITR
Neon stamp.

## Verificação

### Pre-apply audit (prod 2026-12-03 S263b)

```
slug             total  with_image  miss+src  miss+ean  miss+dead  coverage
eroski             746           1       117         0        628     0.1%
froiz              366           0       137         0        229     0.0%
```

### Projeção pós-apply

Hotlink Eroski + Froiz:
- Eroski: 1 → 118 com imageUrl (0.1% → 15.8%)
- Froiz: 0 → 137 com imageUrl (0.0% → 37.4%)
- TOTAL: 21113 → 21367 (93.7% → 94.8%)

Full --sample=1317 Eroski populate (background) potencialmente adiciona
mais sourceImageUrl · 2ª run hotlink captura.

### Meta Boss ≥90% Eroski

**NÃO atingida** (15.8% primeira run · teto empírico ~40-60% com
`--sample=1317`). Razão: adapter Eroski cap 300 cats limitou DB a 743
produtos · match normalizeNameLight cobre fração. Boss aceita OU
promove sprint-depois pra fuzzy match / Elasticsearch.

## Rollout

1. Dev (este PR): scripts hotlink + ADR + 2ª run populate `--sample=1317`
   em background.
2. Dev `--apply` Eroski + Froiz hotlink sequencial.
3. Audit final · coverage per super no PR body.
4. Boss decide se S263c-b expand Eroski fuzzy OR aceita cap atual.

## Custo

- Scripts: zero (UPDATE direto Neon).
- Runtime: Eroski/Froiz CDN serve browser do usuário · ingress/egress
  R2 zero · zero Vercel bandwidth.

**Envelope US$10/mês R2 preservado · zero marginal**.

## Referências

- ADR 0070 — DIA hotlink fallback (S263)
- ADR 0072 — Eroski image populate (S263b)
- ADR 0068 — Froiz image populate (S261b)
- ADR 0071 — S263c skip hotlink backfill enqueue
- Memory `project-mvp-stack-zero-cost`
