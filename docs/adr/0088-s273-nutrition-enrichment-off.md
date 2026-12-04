# ADR 0088 — S273 (D11): enriquecimento nutricional via Open Food Facts

## Status
Aceito — 2026-12-04

## Contexto

User roteiro MVP 2026-12-04: nenhum produto no catálogo apresenta tabela nutricional ou Nutri-Score reais. ProductResponseDto computa `nutriScore` via `calculateNutriScore(calories, protein, …)` mas os campos de nutrição do `Product` ficam quase 100% null — adapters de catálogo (Mercadona, DIA, Lidl, Aldi, Eroski, Froiz) não coletam nutriments (nem a página do produto, no caso dos sitemap-scraped). Resultado: bloco "Información nutricional" sempre vazio; filtro Nutri-Score inútil.

Open Food Facts (OFF) tem endpoint público livre `https://world.openfoodfacts.org/api/v2/product/{EAN}.json` com `nutriments.{calories, protein, carbs, sugar, fat, saturated-fat, fiber, salt}` por 100g/100ml. Rate-limit indicativo da política pública: ≈100 req/min com User-Agent identificado. Cobertura real-world varia por categoria mas é alta pra marcas conhecidas (Hacendado, Coca-Cola, Nestlé) e menor pra marca própria regional (Eroski, Froiz).

## Decisão

### Service backend reaproveitável

`cesta-api/src/modules/catalog-sync/nutrition-enrichment.service.ts`:
- `fetchOffByEan(ean)` — polite GET com UA identificado, timeout 10s, retorna `null` em qualquer falha.
- `mapOffToNutrition(nutriments)` — converte strings OFF em `number | null`; retorna `null` se todos os insumos vieram vazios.
- `enrichByEan({ limit, dryRun })` — scan canonicals ativos sem `calories` com `ean != null`, jitter 500-1500ms entre fetches, grava se `dryRun=false`.
- `coverageSnapshot()` — `{ totalCanonicalActive, withNutrition, withEan, pct }` pro PR body antes/depois.

`nutriScore` continua computado em `ProductResponseDto.fromEntity` via `calculateNutriScore`. OFF reporta `nutriscore_grade` mas intencionalmente ignoramos pra manter uma única lógica consistente com nutri-filters/nutri-sort do catálogo.

### Script CLI

`scripts/enrich-nutrition-off.mjs` com paridade feature + dry-run/apply gate [[feedback-dryrun-dev-apply-boss]]:
```
node scripts/enrich-nutrition-off.mjs                  # dry-run limit=200
node scripts/enrich-nutrition-off.mjs --limit=50
node scripts/enrich-nutrition-off.mjs --apply          # Boss OK user
node scripts/enrich-nutrition-off.mjs --coverage       # só snapshot
```

Apply registra rollback SQL (mascara ids atualizados). Dev cola dry-run no PR + sample 5-10 produtos no comment.

### Baseline + meta

Métrica = `withNutrition / totalCanonicalActive`. Target MVP paridade com fotos (≥90%). Primeira passada do script vai rodar após Boss OK + será drenagem; coverage snapshot antes e depois é obrigatório no PR body da sprint de apply.

Nesta sprint (D11 implementação): entrega service + script + testes; apply fica pra Boss OK em sprint posterior.

## Alternativas rejeitadas

- **Fetch no adapter-sync**: adicionaria latência + rate-limit OFF no caminho crítico de sync; e sync não sabe EAN até o fim.
- **Search por nome quando EAN missing**: segunda iteração; produtos sem EAN (DIA/Froiz/Eroski alguns) ficam fora desta passada. Scope D11c futuro.
- **Importar dump OFF**: ~10GB, complexidade operacional incompatível com stack < US$10/serviço.

## Consequências

- Coverage nutricional vai saltar do ~0% atual pra talvez 40-70% (depende de cobertura OFF pros nossos EANs). Meta ≥90% requer fallback por nome + curadoria manual pra marca própria regional.
- Nutri-Score, filtros nutri-only, ordenação nutri-sort finalmente operam com dados reais.
- Rate: 100 req/min teto → run de 200 produtos leva ~4min + jitter.
- Zero serviço pago novo. Zero fila nova. Teto US$10/serviço mantido.

## Rollback

Script apply escreve pouco (só os campos nutricionais). Rollback SQL:
```sql
UPDATE products
SET calories=NULL, protein=NULL, carbs=NULL, sugar=NULL, fat=NULL,
    saturated_fat=NULL, fiber=NULL, salt=NULL, nutrition_per=NULL
WHERE id IN (<ids-do-run>);
```
Script grava os IDs no stdout durante a corrida.
