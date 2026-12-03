# ADR 0076 — Nutri-Score + tabela nutricional "Sem dato" fallback (S265-2)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S265-2 (MVP launch roteiro · D11 bugfix)
**Autor**: Dev (Cesta banda)

## Contexto

QA S265 laudo mobile 390 usecesta.es: /produto/:id sem Nutri-Score
badge + sem tabela nutricional (testado Coca-Cola cmwnyj03g0gji +
Hacendado cmwnpa77x02ep). Roteiro MVP D11 espera ambos.

Audit prod Neon 2026-12-03:

```
Total canonicals ativos:  22025
With calories:               21  (0.1%)
With sugar:                   6
With full nutri (cal+sugar+satFat+salt):  0
```

**Zero produtos** têm todos campos nutricionais. Nenhum NutriScore
calculável. Adapters atuais (Mercadona/DIA/LIDL/Aldi/Eroski/Froiz) não
extraem `nutritional_information` do source · RawProduct interface
nem tem esses campos. Resultado: `NutriScoreBadge` escondido (grade
null) + `NutritionTable` retorna null (hasAny=false). UX: cards vazios
em 22004/22025 produtos (99.9%).

Boss direction: "fontes Mercadona nutri_score (Carrefour/DIA pode
faltar) · 'sem dado' quando faltar". Dois eixos:
  (a) Enrich do Mercadona
  (b) Fallback "sem dado" quando faltar

## Decisão

**Phase A (este PR)**: fallback "Sem dato" imediato · UX honesta pros
22004 produtos sem dado. Zero backend.

- `NutriScoreBadge`: prop opcional `fallbackWhenNull={true}` renderiza
  badge cinza com "Sem dato" quando grade=null. Default (false)
  preserva comportamento legacy (listings/cards ocultam badge).
- `product-detail-body.tsx`: passa `fallbackWhenNull` pra badge no
  header de /produto/:id.
- `NutritionTable`: substitui `return null` por card com heading +
  mensagem "Sem dados nutricionais disponíveis".
- i18n ES + PT-BR: chaves `product.nutriScore.noData`, `product.
  nutriScore.aria.noData`, `product.nutrition.heading`, `product.
  nutrition.noData`.

**Phase B (follow-up sprint · defer S265-2b ou similar)**: enrichment
Mercadona. Extender RawProduct + adapter + catalog-sync repo
mapping. Mercadona product API (`tienda.mercadona.es/api/products/
{id}/`) tem `nutrition_information` quando disponível. Needs per-
produto detail fetch (hoje adapter só pega listing/categoria), ~N×2
HTTP requests. ScrapingBee ou fetch custom residencial.

Carrefour/DIA/Lidl/Aldi/Eroski/Froiz: adapters distintos · enrichment
por fonte pode adiar indefinidamente. Mercadona cobre ~38% catálogo
(8545/22025) e tem dado estruturado · piloto correto.

## Verificação

- `nutri-score-badge.spec.tsx`: **4/4 pass** (grade A render · null
  default sem render · null + fallback render "Sem dato" · aria-label
  noData).
- TypeScript check: zero erros.
- i18n keys sincronizadas ES + PT-BR.

Smoke esperado pós-deploy:
- `/produto/cmwnyj03g0gji` (Coca-Cola): badge cinza "Sem dato"
  grande + card "Sin datos nutricionales disponibles".
- `/produto/cmwnpa77x02ep` (Hacendado): idem.
- Produtos legacy c/ nutrition filled (21): comportamento inalterado.

## Alternativas descartadas

- **Esconder /produto nutri sections quando null**: QA legitimamente
  reclamou da ausência · esconder é deixar UX pior ("app mostra tudo
  menos isso?"). Fallback explícito é transparência.
- **Scrape Mercadona nutrition INLINE neste PR**: scope enorme
  (RawProduct extend · per-product detail fetch · catalog-sync 
  repo · coverage parcial). Phase B melhor.
- **Pull OpenFoodFacts por EAN**: já temos backfill-images via EAN;
  poderia adicionar nutrition-via-EAN. Mas requer EAN em todos
  produtos · prod audit S262 mostra muitos EAN NULL · cobertura
  parcial · segurança: Phase B explora após decisão arquitetural.

## Rollout

1. Dev (este PR): fallback UX + spec + ADR + i18n.
2. QA gate 4 pós-deploy: smoke 3 URLs (Coca · Hacendado · leche).
3. Follow-up sprint (S265-2b ou similar): Mercadona enrichment
   adapter + migration RawProduct + sync re-run.

## Custo

- Zero backend.
- Frontend render: ~50 bytes extra por produto com null (badge cinza
  + card de aviso). Vercel bandwidth negligível.

**Envelope US$10/mês preservado · zero marginal**.

## Boss guards

- Backward-compat: NutriScoreBadge default fallbackWhenNull=false ·
  listings/cards legacy continuam escondendo badge.
- NutritionTable só muda comportamento no caso all-null (antes = sem
  render, agora = card informativo).
- Zero migration · zero schema change · zero API change.

## Referências

- QA S265 laudo mobile 390 (nota Sprints · roteiro MVP D11)
- Memory `project-mvp-reached-launch-phase`
- ADR 0046 — equivalente (compara /produto detalhe)
- `common/utils/nutri-score.ts` — calculateNutriScore
- `product-response.dto.ts` — fromEntity com nutri fields
