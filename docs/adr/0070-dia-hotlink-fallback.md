# ADR 0070 — DIA hotlink fallback (S263)

**Status**: Aceito (aplicado em prod 2026-12-03 · 2308 UPDATE)
**Data**: 2026-12-03
**Sprint**: S263 (Boss MVP Bloco 2 fotos · DIA 403 fix)
**Autor**: Dev (Cesta banda)

## Contexto

S262 drenagem subiu TOTAL 54.5% → 83.5% (6 runs workflow backfill).
Teto empírico: 2308 produtos DIA retornam HTTP 403 ao baixar
`www.dia.es/product_images` quando origem é **IP de datacenter**
(GHA runner). Render, Cloudflare Workers e outros range
datacenter → mesmo 403. iPhone Safari (IP residencial) → 200 OK.

Boss direction S263: fix DIA 403 isolado. Froiz + Eroski + Alcampo
dead = S263b.

## Decisão

### Opção escolhida: hotlink direto

`Product.imageUrl = Product.sourceImageUrl` pros 2308 DIA 403.
Browser do usuário baixa direto do DIA CDN (IP residencial · 200).
Zero infra · zero R2 PUT · zero bandwidth.

### Opções descartadas

- **Render worker proxy**: Render também é data-center range · DIA
  CDN provavelmente retorna 403 idem · investigação extra sem
  benefício · descartada antes do teste.
- **ScrapingBee / proxy residencial**: free tier 1000 calls/mês
  <<< 2308 DIA (memory `project-mvp-stack-zero-cost` VETO novo
  pago). Descartada.
- **Download via iPhone-UA em Dev local**: eu Dev conseguiria 200,
  mas R2 PUT para 2308 produtos sem ganho — hotlink evita o PUT.

### Tradeoff

- **Prós**: zero custo · DoD meta 90% atingida em 1 UPDATE.
- **Contras**: DIA pode mudar CDN / revogar hotlink no futuro.
  Scan R2 não sobrescreve URLs managed; se DIA cair precisa
  re-fix S263c. Risco baixo + mitigation clara.

## Script

`scripts/hotlink-dia-images.mjs`:

- Candidatos: DIA `image_url IS NULL AND source_image_url IS NOT NULL`
  (inclui produtos no backoff `imageFailCount=5` · bump era para
  download via datacenter, hotlink browser bypassa).
- Dry-run: lista 10 samples + count.
- `--apply`: UPDATE batch `imageUrl=sourceImageUrl` + reset
  `imageFailCount=0, imageLastError=null`.
- Rollback SQL inline no header (reversível por timestamp).

## Verificação

### Audit antes/depois

```
slug         total  antes  depois  delta  coverage antes → depois
dia          8024   5685   7993   +2308   70.8% → 99.6%
```

Totais:

```
TOTAL        22533  18805 → 21113  (+2308)  83.5% → 93.7%
```

### Meta Boss ≥90% ATINGIDA ✓

Falta só: 1281 dead (Eroski/Froiz/Alcampo/Carrefour) + 139 miss+src
residual (próxima run cron).

## Rollout

1. Dev (este PR): script + ADR + aplicou em prod.
2. Boss smoke iPhone Safari `/produto/:id` DIA → confirma img carrega.
3. QA audit: TOTAL 93.7% via `audit-image-coverage.mjs`.
4. S263b: dead 1281 (Eroski adapter re-sync · Froiz populate ajuste ·
   Alcampo/Carrefour defer).

## Custo

- Script: zero (UPDATE direto Neon).
- Runtime: DIA CDN serve browser do usuário · ingress R2 zero ·
  egress R2 zero (não participa).
- Vercel bandwidth: imagens são `<img src=dia.es/...>` servidas
  por DIA · zero Vercel bandwidth.

**Envelope US$10/mês R2 preservado · zero marginal**.

## Referências

- ADR 0032 — R2 scanAndBackfill via sourceImageUrl (S224)
- ADR 0069 — Backfill images starvation fix (S262)
- Memory `project-cloudflare-r2-available`
- Memory `project-mvp-stack-zero-cost`
