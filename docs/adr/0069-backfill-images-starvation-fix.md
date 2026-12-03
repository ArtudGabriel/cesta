# ADR 0069 — Backfill images starvation fix (S262)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S262 (Boss MVP Bloco 2 fotos · Dev dispara workflow)
**Autor**: Dev (Cesta banda)

## Contexto

Audit S261: 8817 produtos têm `sourceImageUrl` mas `imageUrl=null`.
`BackfillImagesService.scanAndBackfill` (S224 ADR 0032) deveria
drenar via cron GHA `backfill-images.yml`.

Observação Boss 2026-12-03: último run `scanned=100 uploaded=46
errored=54`. 54 falhas voltam pro TOPO da fila (ordem
`sourceImageUrl DESC NULLS LAST · createdAt ASC` sem rastreio de
tentativas). Mesmas 54 falham noite após noite · 8817 nunca
drenam · **starvation**.

## Decisão

### 1. Rastreio de tentativas no `Product`

Migration aditiva `20261203170000_sprint262_product_image_attempted`:

```sql
ALTER TABLE "products"
  ADD COLUMN "image_attempted_at" TIMESTAMP(3),
  ADD COLUMN "image_fail_count"   INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "image_last_error"   TEXT;

CREATE INDEX "products_image_attempted_at_idx"
  ON "products" ("image_attempted_at");
```

Schema Prisma espelha: `imageAttemptedAt` · `imageFailCount` ·
`imageLastError`.

### 2. Repo priority order + backoff

`BackfillImagesRepository.findCandidates`:

```ts
where: {
  imageUrl: null,
  deletedAt: null,
  imageFailCount: { lt: 5 },   // backoff após 5 falhas
},
orderBy: [
  { imageAttemptedAt: { sort: 'asc', nulls: 'first' } }, // novos primeiro
  { imageFailCount: 'asc' },                              // menos falhas primeiro
  { sourceImageUrl: { sort: 'desc', nulls: 'last' } },
  { createdAt: 'asc' },
],
```

Novo método `markAttemptFail(productId, reason)` incrementa
`imageFailCount` + stampa `imageAttemptedAt` + grava reason curta.

`updateImageUrl` (sucesso) agora zera `imageFailCount` +
`imageLastError` além de setar `imageUrl` e stampar
`imageAttemptedAt`.

### 3. Service grava reason diagnóstico

`downloadBytes` retorna `{bytes, reason}` com valores:
- `'404'` · `'http-4xx'` · `'http-5xx'` · `'timeout'` · `'network'`

`downloadAndUpload` chama `markAttemptFail` no erro com reason
granular; upload-fail inclui prefix do throw message.

`scanAndBackfill` em `!sourceUrl` marca `'no-source'` (antes
pulava silencioso · produtos dead voltavam ao topo).

### 4. Workflow GHA limit 100 → 1000 · timeout 20 → 40min

`.github/workflows/backfill-images.yml`:
- `inputs.limit.default: '1000'`
- `BACKFILL_LIMIT` fallback: `'1000'`
- `timeout-minutes: 40` (serial download~upload ~1-2s cada ·
  1000 × 2s = ~33min conservador).

Projeção: 8800 pendentes / 1000 por run = **~9 noites pra
drenar** (ou Dev roda `workflow_dispatch` manual durante dia
pra acelerar).

## Verificação

- `backfill-images.service.spec.ts`: 6/6 verde (RepoMock atualizado
  com `markAttemptFail`).
- `backfill-images.processor.spec.ts`: 4/4 preservado.
- `tsc --noEmit`: só erro pre-existente `test/app.e2e-spec.ts`
  (supertest typing · fora scope).
- Migration validada: syntax SQL OK · rollback reversível
  documentado inline.

## Rollout

1. **Dev (este PR)**: migration + repo + service + spec + workflow.
2. **PR merge** → Render auto-deploy roda migration em prod
   (Prisma deploy on boot).
3. **Dev**: `gh workflow run backfill-images.yml -f limit=2000`
   até drenar. Audit antes/depois cola PR.
4. **Boss**: smoke prod home · /produto com imagem nova.
5. Pós S262: Eroski/Froiz/Alcampo dead (1418) = **S263**.

## Alternativas descartadas

- **Shuffle order**: aleatório pode não drenar (retry sorte).
  Priorizar NULL explícito é determinístico.
- **Retry imediato in-process**: bloqueia pool · fail reason
  diagnostica melhor com pass seguinte.
- **Delete fail > 5**: perde produto do catálogo · backoff é
  soft recovery (intervenção humana).

## Custo

- R2 writes: free tier 10M/mês · ~8800 upload · dentro envelope.
- GHA minutes: 9 runs × 15min = 135min total. Plan 2000min/mês
  grátis · dentro envelope US$0.
- Download bandwidth: ~2GB (Mercadona CDN / Eroski / Dia / etc).
  Ingress R2 gratis. Outbound Mercadona CDN gratis.

**Envelope US$10/mês R2 preservado**.

## Referências

- ADR 0032 — R2 scanAndBackfill via sourceImageUrl (S224)
- ADR 0067 — Image coverage plan (S261)
- Memory `project-image-coverage`
- Memory `project-cloudflare-r2-available`
