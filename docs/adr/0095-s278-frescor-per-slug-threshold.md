# ADR 0095 — Frescor diário per-supermarket threshold (S278)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S278 (MVP launch roteiro · P0 frescor diário · nota Sprints item 3b)
**Autor**: Dev (Cesta banda)

## Contexto

`PRICE_STALE_THRESHOLD_HOURS=48` é global (S226 ADR 0034). Catálogo tem
dois ritmos de cron (S225 ADR 0033 · S269b ADR 0089):

- **Diário** (mercadona, dia, eroski, lidl, aldi): master cron 03:00 CET ·
  168h cycle max (worst case 1 cron fail = ~2 dias).
- **Semanal** (froiz): master cron weekly terça 06:00 CET · cycle 168h.

Threshold 48h casa com diários (2 ciclos de tolerância). Pra Froiz:
- 48h após cron = flip stale imediato.
- Cron weekly = 168h cycle · com retry policy 35min cap (S241 ADR 0013)
  worst-case successful = 168h + 35min.
- Com threshold 48h, Froiz prices ficam marcados stale DO DIA 3 EM DIANTE
  (de cada semana) mesmo cron rodando como esperado.

Bug empírico ADR 0078 preliminar (S267): Froiz lastSyncedAt 12d em
2026-11-27, coluna isStale=false (last successful upsert escreveu
false), fallback age-based firava stale. Agora, S275 (ADR 0092) fixa o
CDN block (Froiz volta a sincronizar); mas sem per-slug threshold,
Froiz continua marcada stale 85% da semana.

## Decisão

Criar `utils/supermarket-freshness.ts`:

```ts
getStaleThresholdHoursForSlug(slug): number
getStaleThresholdMsForSlug(slug): number
```

Thresholds default:
- Diário (DAILY_SYNC_SLUGS): **48h** (env `PRICE_STALE_THRESHOLD_HOURS`).
- Semanal (WEEKLY_SYNC_SLUGS = [froiz]): **192h** (env
  `PRICE_STALE_THRESHOLD_HOURS_WEEKLY` · 192h = 8 dias · 1 miss aceito).
- Retired (alcampo/carrefour) e unknown: cai no fallback diário 48h
  (prices stale rapidamente é comportamento desejado — user sabe
  que preço é velho).

`resolveIsStale(dbIsStale, lastSyncedAt, supermarketSlug?)`: novo param
opcional. Com slug → threshold per-slug. Sem slug → preserva comportamento
legado (threshold global). Backward-compat sem breaking change.

Call sites atualizados:
- `ProductResponseDto.mapPriceByMarket`: passa `p.supermarket.slug`.
- `FavoritesService`: passa `cheapestRaw.supermarketSlug`.

### Alternativas descartadas

- **Coluna `stale_threshold_hours` em Supermarket**: migration overhead
  pra config que já está estática em código (schedule).
- **Env var per slug** (`PRICE_STALE_THRESHOLD_HOURS_FROIZ=192`): ampliação
  linear com adapters novos · hardcoded no util é simpler.
- **Reduzir threshold global pra 24h**: quebra diários (1 falha pontual
  marca stale) + piora Froiz (pior ainda).
- **Ignore Froiz do stale check**: usuário merece saber que Froiz
  demorou 10d · suprimir badge seria mentir.

## Verificação

- `supermarket-freshness.spec.ts`: **9 pass** (parse env + thresholds
  diário/semanal/retired/unknown/null + ms conversion).
- `product-response.dto.spec.ts`: **26 pass** (S278 7 novos):
  - Froiz 5d old → NÃO stale (dentro cadência).
  - Froiz 6d → NÃO stale (<192h).
  - Froiz 9d → stale (>192h · cron falhou).
  - Mercadona 5d → stale (muito além diário).
  - slug unknown → fallback 48h.
  - slug omitido → preserva legado.
  - dbIsStale=true vence mesmo com weekly slug.
- `favorites.service.spec.ts`: **10 pass** (preservados).
- Suite completa: **857 pass · 0 fail**.

## Smoke esperado

Frontend badge "DESACTUALIZADO" muda:
- Mercadona/DIA/LIDL/Aldi/Eroski: igual (48h threshold preservado).
- Froiz:
  - antes: stale TRUE a partir do dia 3 (post-cron).
  - depois: stale TRUE só se cron falhou (>8d).

## Rollout

1. Dev (este PR): util + specs + ADR + wire 2 call sites.
2. Boss review gate 3.
3. Boss merge · Render auto-deploy main.
4. Boss confirma no `/` + `/favoritos` que Froiz prices não badgeiam
   stale no dia 3-4 pós-cron (sampling empírico).

## Custo

Zero. Runtime cost null (lookup set em map). Zero infra · zero storage.

**Envelope US\$10/serviço preservado · zero marginal**.

## Boss guards

- Backward-compat: `resolveIsStale` sem slug funciona como antes.
- Reversível: revert commit restaura global threshold.
- Env override `PRICE_STALE_THRESHOLD_HOURS_WEEKLY` pra ajuste pós-deploy
  sem precisar revert.

## Referências

- ADR 0034 (S226 PRICE_STALE_THRESHOLD_HOURS global).
- ADR 0013 (S241 retry policy 35min).
- ADR 0033 (S225 MASTER_SCHEDULE daily/weekly).
- ADR 0089 (S269b master cron weekly Froiz).
- ADR 0092 (S275 Froiz CDN block fix · desbloquea weekly cron).
