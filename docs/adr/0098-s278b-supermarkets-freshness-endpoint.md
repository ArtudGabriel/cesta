# ADR 0098 — GET /supermarkets/freshness endpoint (S278b)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S278b (QA gate 4 REPROVA parcial #283 · endpoint frescor 404)
**Autor**: Dev (Cesta banda)

## Contexto

QA gate 4 PR #283 (S278 frescor diário per-slug · ADR 0095) REPROVA
parcial 2026-12-05 prod:

> isStale per-slug + badge UI OK · endpoint frescor 404 = REPROVA ·
> baseline hoje 0-80% por super · re-check 06/12 09:00 Madrid.

S278 implementou:
- `supermarket-freshness.ts` util (`getStaleThresholdHoursForSlug`,
  `getStaleThresholdMsForSlug`).
- Wire em `ProductResponseDto.mapPriceByMarket` + `FavoritesService.list`
  passando slug pra computar isStale per-price.

Faltou endpoint que expõe baseline agregado per-supermarket · QA esperava
consultar coverage/threshold/stale status sem percorrer todos produtos.

## Decisão

Novo endpoint público:

```
GET /supermarkets/freshness

Response 200:
[
  {
    "slug": "mercadona",
    "name": "Mercadona",
    "lastSyncedAt": "2026-12-05T06:00:00.000Z",
    "thresholdHours": 48,
    "totalCount": 4000,
    "freshCount": 3850,
    "freshPct": 96.25,
    "isStale": false
  },
  ...
]
```

### Agregação

1. `repo.findFreshnessStats()` — 1 raw SQL com LEFT JOIN
   supermarkets→product_prices + GROUP BY. Retorna `[{slug, name,
   lastSyncedAt MAX, totalCount}]` só pros supers ativos. Supers sem price
   aparecem com totalCount=0 · lastSyncedAt=null (não desaparecem).

2. `service.getFreshness()` orquestra em memória:
   - `getStaleThresholdHoursForSlug(slug)` resolve threshold per cadência
     (daily 48h · weekly 192h · ADR 0095).
   - `repo.countFreshPrices(slug, thresholdHours)` em paralelo (Promise.all)
     · Prisma count com `lastSyncedAt >= NOW - thresholdHours`. 1 count
     por super (N ≤ 6 · daily daily weekly … · ~<10ms cada · <60ms total).
   - `freshPct` = `freshCount / totalCount × 100` · arredondada 2 casas
     decimais · `null` quando totalCount=0.
   - `isStale` = `NOW - lastSyncedAt > thresholdHours` · `true` quando
     `lastSyncedAt=null` (super sem dados é stale by default).

### Routing

Endpoint registrado ANTES de `@Get(':slug')` no controller pra NestJS
casar path estático · evitar tratar 'freshness' como slug (gera 404
porque super 'freshness' não existe).

## Alternativas descartadas

### Endpoint 1 call `/freshness` agregado + per-slug

Scope minimal · 1 endpoint só pra listagem. Per-slug freshness já vem via
`ProductResponseDto.isStale` nos endpoints existentes (listagem/detalhe).

### SQL único com threshold hard-coded daily

Simplificaria pra 1 raw query. Mas threshold varia per slug (ADR 0095).
Opções consideradas:
- CASE WHEN slug IN (weekly_set) THEN 192 ELSE 48 → viola DRY · set
  precisaria duplicar em SQL + TS.
- Window function com array parameter → complexo pra ganho marginal (<60ms
  vs ~100ms).

Prefiro N+1 bounded (N≤6) com código legível.

### Cache in-memory

Freshness calc <100ms · over-engineering pra MVP. React Query no front
dá cache suficiente.

## Verificação

`supermarkets.service.spec.ts`: **7 pass · 0 fail**:
- Daily fresh (threshold 48h · 24h ago) → isStale=false.
- Daily stale (72h ago) → isStale=true · freshPct=0.
- Weekly Froiz 5d ago → isStale=false (dentro 192h).
- Weekly Froiz 9d ago → isStale=true.
- Super sem prices → lastSyncedAt=null · freshPct=null · isStale=true ·
  countFreshPrices short-circuit (não chamado).
- Múltiplos supers paralelo · preserva ordem · threshold per-slug
  independente.
- freshPct arredondamento 2 casas decimais.

Build NestJS OK · DI wire supermarkets.module auto-resolve.

## Rollout

1. Dev (este PR): endpoint + util wire + ADR + specs.
2. Boss review gate 3.
3. Merge · Render auto-deploy main.
4. QA gate 4 re-run: `GET /supermarkets/freshness` → 200 com array per-super.
5. Front Home/Catálogo consome pra badge global "DESACTUALIZADO X dias" +
   métrica MVP (nota Sprints baseline).

## Custo

Zero código novo. Zero infra.
- 1 raw aggregate query (5-6 supers · GROUP BY index) · ~<50ms.
- N counts paralelos (N ≤ 6 · index `product_prices_supermarket_id_idx` +
  `product_prices_last_synced_at_idx` se existir).
- Total <100ms por request. Cache React Query no front impede thrash.

Envelope Neon preservado · zero PUTs R2 · zero fetch outbound.

## Boss guards

- **Public endpoint**: zero PII · dados agregados · OK pra expor sem
  auth. Sentry mask/unmask não aplica (só chrome · zero PII leak).
- **Reversível**: revert commit remove endpoint sem side-effect.
- **Backward-compat**: endpoints existentes `/supermarkets` + `/:slug`
  intactos.

## Referências

- ADR 0095 S278 (frescor per-slug · parent desta sprint).
- ADR 0033 S225 (MASTER_SCHEDULE daily/weekly).
- Memory `project-mvp-definition` (baseline MVP métrica per-super).
