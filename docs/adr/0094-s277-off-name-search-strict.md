# ADR 0094 — OFF name-search STRICT match pro EAN gap (S277)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S277 (MVP launch roteiro · P2 nutrição EAN gap)
**Autor**: Dev (Cesta banda)

## Contexto

S274 (ADR 0090) finding empírico: **100% dos produtos canonical ativos
em prod têm `ean=null`** em TODOS os supermarkets. Script
`enrich-nutrition-off.mjs` S273 (EAN path) é no-op estrutural · zero
candidatos.

D11 user complaint segue aberto: zero produto tem tabela nutricional em
prod. Fallback name-search era proposto em S274 ADR 0090 ("S274b OFF
name-search · precisão menor · curadoria pode ser necessária"). Boss
promoveu pra S277 (P2).

Boss guardrail 2026-12-05:
> OFF search marca+nome+tamanho STRICT · dry-run sample 30 · Boss
> confere apply · dado saúde errado pior que vazio.

## Decisão

Criar `utils/off-name-search.ts` com matching helpers puros · unit
testável · STRICT three-way match:

```ts
pickStrictMatch(input, offProducts): StrictMatchResult | null
```

ALL três critérios devem passar pra match (zero false-positive tolerance):

1. **Brand match** · `brandMatch(productBrand, offBrands)`:
   - normalize (lowercase + sem acentos + sem pontuação)
   - OFF `brands` é CSV ("Hacendado,Mercadona") · match em qualquer token
   - Substring bidirecional (produto "Fontaneda" bate OFF "Galletas Fontaneda").

2. **Tokens match** · `tokensMatch(productName, offProduct)`:
   - top-3 tokens significativos do Product.name (dropa stopwords,
     números puros, strings < 3 chars)
   - TODOS devem aparecer no OFF `product_name_es` (fallback
     `product_name`).

3. **Size match** · `sizeMatch(product, offQuantity)`:
   - parse OFF quantity: "1 L" | "500 g" | "1,5 L" | "500ml" | "1kg"
     | "6 x 250 g" (multiplicador)
   - canonicaliza → `{grams, mls, units}`
   - compara mesma categoria (gram↔g, liter↔ml, unit↔u)
   - tolerância ±10% delta
   - unit mismatch (g vs L) → fail (sem conversão densidade).

Script extensão: `--name-search` mode + `--sample=30` default.

Flows:
- `--name-search` (default dry-run): fetch OFF search, run strict match,
  imprime samples JSON no stdout pra Boss review.
- `--name-search --apply`: **REQUER OK Boss explícito** (contrário à
  autonomia Dev de [[feedback-image-enrichment-no-ok]]). STRICT match
  reduz risco mas não zera · dado saúde errado pior que vazio.

Candidatos: canonical ativos, `ean=null`, `calories=null`, `brand!=null`,
`packageSize!=null` (STRICT exige ambos).

### Alternativas descartadas

- **Match tolerante (threshold similarity score)**: viola princípio
  "zero false-positive". Dado saúde errado em listagem pública pode
  causar dano (alergia, restrição dietética).
- **Fuzzy brand match (Levenshtein)**: pseudo-false-positive risk ·
  "Hacendado" ~ "Encinado" distance=4 bate · rejeitado.
- **Prompt LLM-mediated curation**: custo + não-determinismo · fora
  escopo MVP.
- **Match sem brand (nome+size only)**: multiplicador falso-positivo
  (produto genérico marca X ↔ OFF registro marca Y com mesmo nome
  genérico).
- **Match sem size**: pack sizes diferentes têm nutrição por 100g
  igual mas densidades/formulações distintas · ex "Yogur Natural 125g"
  vs "Yogur Natural 1kg bebível" têm receitas diferentes.

## Verificação

`off-name-search.spec.ts`: **39 pass · 0 fail** (10 novos vs commit 1 · S277 AJUSTE):
- `significantTokens`: 5 cases (top-3 drop stopwords · topN=2 · nome curto ·
  **S277 AJUSTE: `sin` preservado · `con` preservado**).
- `tokensMatch`: 10 cases (base 4 + **6 S277 AJUSTE**):
  - sin açúcar (SEM) NÃO casa com OFF "con açúcar".
  - sin açúcar casa com OFF "sin açúcar".
  - con calcio NÃO casa com OFF "sin calcio".
  - word-boundary: `sin` NÃO casa "singular" (substring falha).
  - word-boundary: `coca` casa "Coca-Cola" (hífen = boundary).
  - word-boundary: `ral` NÃO casa "integral" (prefixo substring).
- `pickStrictMatch`: 7 cases (base 5 + **2 S277 AJUSTE**: "Yogur sin azucar"
  rejeita "Yogur con azucar" · aceita "Yogur sin azucar").
- `normalize` · `parseOffQuantity` · `sizeMatch` · `brandMatch`:
  preservados (17 cases).

Script side: `node --check` OK · syntax válido · build dist OK.

## Dry-run antes (empirical pending Boss sign-off)

```
=== Name-Search STRICT DRY-RUN (sample=30) ===
Candidatos: 30
[OFF searches jittered 500-1500ms]
Stats: { scanned, searched, matched, updated=0, errored }
Samples: [JSON 30 {productId, productName, brand, size, offCode, offName,
         offBrand, offQuantity, sizeDelta, mapped}]
```

Boss confere samples. Validação manual (10-15 min): 100% matches
plausíveis = APROVADO pra `--apply`. Qualquer dúvida/false-positive em
30 → REPROVADO + Boss abre follow-up.

## Smoke esperado (pós apply)

```
--name-search --apply
Stats.updated = N (dos 30 matched · failed excluídos)
Coverage depois: withNutrition sobe N/total do canonical ativo
```

Prod não dispara automático. Boss roda manualmente pós OK review.

## Rollout

1. Dev (este PR): utils + spec + script extension + ADR.
2. Boss review gate 3.
3. Boss merge · Render auto-deploy main (o script não roda automático
   em prod · é standalone ops).
4. Dev roda `--name-search` dry-run local sample=30 contra prod DB ·
   cola samples JSON no comment PR.
5. **Boss revisa samples · APROVA ou REJEITA**.
6. Se APROVADO: Boss roda `--name-search --apply --sample=100` (pode
   escalonar).

## Custo

Zero código. OFF free tier · rate-limit 100 req/min já respeitado
(jitter 500-1500ms). Sample 30 = ~45s wall-clock ·
sample 500 = ~15min.

**Envelope US\$10/serviço preservado · OFF gratuito**.

## AJUSTE Reviewer (commit 2 · 2026-12-05)

Reviewer apontou 3 bugs no STRICT original:

1. **`sin`/`con` stopwords mataram negação**: "Yogur Danone sin azúcar"
   e "Yogur Danone con azúcar" tinham mesmos top-3 tokens (yogur,
   danone, azucar) porque `sin`/`con` eram dropped. STRICT aceitava
   false-positive catastrófico — dado nutricional COM açúcar escrito
   em produto SEM. Fix: removido `sin`/`con` de STOPWORDS.
2. **`includes` substring produzia false-positive**: token `sin`
   encontrava "singular", `coca` em "cocaína", `ral` em "integral".
   Fix: `tokensMatch` usa regex word-boundary `\btoken\b` em string
   normalizada (lowercase+sem acentos+espaços únicos).
3. **Script duplicava matcher inline sem test**: lógica STRICT vivia
   em TS + JS separados · drift inevitável. Fix: script importa
   `cesta-api/dist/src/modules/catalog-sync/utils/off-name-search.js`
   via `createRequire` (mesmo pattern que
   `backfill-images-standalone.mjs`). Zero duplicação · spec é fonte
   única da verdade. Pré-condição: `cd cesta-api && npm run build`.

## Boss guards

- STRICT match 3-way (brand+tokens+size) · zero false-positive tolerance.
- `sin`/`con` significativos preservam negação nutricional.
- `\btoken\b` word-boundary rejeita substring match curto (min 3 chars).
- Dry-run PRINT samples JSON antes apply · Boss curadoria manual.
- `--apply` requer OK Boss (exceção documentada à autonomia Dev de
  [[feedback-image-enrichment-no-ok]]).
- Reversível: `UPDATE products SET calories=NULL, protein=NULL, ...
  WHERE id IN (<ids_atualizados>)` restaura.

## Referências

- ADR 0088 (S273 nutrition OFF service · EAN path).
- ADR 0090 (S274 EAN gap finding · motivador).
- memory: `feedback-image-enrichment-no-ok` (exceção documentada aqui).
