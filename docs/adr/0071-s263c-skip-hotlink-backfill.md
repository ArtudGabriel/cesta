# ADR 0071 — Skip enqueue backfill pra DIA hotlink (S263c)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S263c (Boss 2026-12-03 ~18:30 CET · follow-up S263)
**Autor**: Dev (Cesta banda)

## Contexto

S263 aplicou DIA hotlink (`imageUrl = sourceImageUrl = www.dia.es/...`)
em 2308 produtos. Meta Boss 90% atingida (TOTAL 93.7%).

Side-effect descoberto Boss: `catalog-sync.service` enfileira
`backfill-images from-source` sempre que `!isManagedUrl(product.imageUrl)
&& raw.imageUrl`. Pra DIA hotlink:

- `product.imageUrl = https://www.dia.es/product_images/N.jpg`
- `isManagedUrl` reconhece só R2 CDN → **false**
- Enfileira job backfill inútil.

Worker baixa `www.dia.es` de IP data-center (Render Key Value)
→ **403 Forbidden** → ret-retry. Cada sync DIA = ~2308 jobs
inúteis, queima Render KV write ops + ciclos GHA.

Também: 2447 produtos DIA 403 residuais com `imageFailCount=5`
(bump S262) continuam re-enqueued pelo sync (o fail count só
é verificado no `findCandidates` do backfill repo, não no
enqueue path).

## Decisão

Nova util `should-enqueue-backfill.ts`:

```ts
export function shouldEnqueueBackfill(
  product: { imageUrl: string | null; imageFailCount: number | null },
  rawImageUrl: string,
): boolean {
  if (!rawImageUrl) return false;
  // (a) hotlink já em vigor
  if (product.imageUrl !== null && product.imageUrl === rawImageUrl) {
    return false;
  }
  // (b) backoff permanente (DIA 403 bumped pós S262)
  const fc = product.imageFailCount ?? 0;
  if (fc >= 5) return false;
  return true;
}
```

`catalog-sync.service` adiciona o check na condição de enqueue:

```ts
if (
  isBackfillImagesEnabled(...) &&
  raw.imageUrl &&
  !this.storage.isManagedUrl(product.imageUrl) &&
  shouldEnqueueBackfill(product, raw.imageUrl)   // ← S263c
) {
  await this.backfillImagesQueue.add('from-source', { ... });
}
```

## Jobs por sync DIA antes/depois

Estimativa baseada na audit S262 pós-hotlink:

```
DIA 8024 produtos ativos
  - 5685 managed (R2 PUT S262)                     → sempre skipado (isManagedUrl)
  - 2308 hotlink (imageUrl == sourceImageUrl DIA)  → ANTES enqueue, DEPOIS skip (a)
  -  139 miss+src pós DIA 403 bump fc=5             → ANTES enqueue, DEPOIS skip (b)
  -   31 dead                                       → irrelevante (sem raw.imageUrl)

Jobs enqueued por sync DIA antes S263c: ~2447
Jobs enqueued por sync DIA depois S263c: 0
```

Economia por sync DIA: **~2447 jobs**. Daily sync × 30 dias =
~73k Render KV writes/mês evitados · dentro envelope US$0 mas
bem melhor pra latência worker.

## Verificação

- `should-enqueue-backfill.spec.ts`: **10/10 verde**
  - Hotlink DIA skipa.
  - failCount=5 skipa · =4 ainda enfileira.
  - failCount null (produto pré-S262) → trata como 0.
  - rawImageUrl vazio skipa.
  - imageUrl R2 antiga + raw novo (migration path) enfileira.
- `tsc --noEmit`: só erro pre-existente `test/app.e2e-spec.ts`.

## Rollout

1. Dev (este PR): util + spec + wire em catalog-sync.service.
2. **PR merge** → Render deploy automático.
3. Próximo sync DIA mostra 0 jobs backfill novos (validar via BullMQ
   dashboard ou cesta-api log).
4. **Sem toque prod · zero dados tocados**.

## Alternativas descartadas

- **Hardcoded allowlist `www.dia.es`**: funciona mas não escala pra
  Froiz/Eroski hotlink futuro. Comparar URL igual é genérico.
- **Checar failCount no backfill worker**: já existe em
  `BackfillImagesRepository.findCandidates`. Fix no enqueue pa
  mais cedo · economiza Render KV.
- **Remover pass S263 (undo hotlink)**: regredir TOTAL 93.7% →
  83.5%. Não justifica.

## Custo

Zero fila/cron/serviço novo. Economiza ~2447 Render KV writes
por sync DIA · ~73k/mês · dentro envelope.

## Referências

- ADR 0070 — DIA hotlink fallback (S263)
- ADR 0069 — Backfill images starvation fix (S262)
- Memory `project-upstash-cost-incident`
