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

`off-name-search.spec.ts`: **54 pass · 0 fail** (10 novos AJUSTE 1 +
9 novos AJUSTE 2 + 6 novos AJUSTE 3):

### S277 AJUSTE 3 novos cases (6):
- `tokensMatch`:
  - `Leche semi` NÃO casa OFF `Leche semi sin lactosa` (qualifier extra OFF).
  - `Pan` NÃO casa OFF `Pan integral` (qualifier integral extra OFF).
  - `Coca-Cola` NÃO casa OFF `Coca-Cola zero` (qualifier zero extra OFF).
  - qualifier simétrico ambos lados → match (leche semi vs leche semi).
  - qualifier só no produto (Pan integral vs OFF Pan) → reject.
  - regressão benigna: `Yogur natural Danone` casa OFF idem (natural simétrico).
- Backward-compat `topN=3` caller legado atualizado · AJUSTE 3 simétrico
  roda sobre nome completo · caller topN=3 agora também protegido contra
  qualifier mismatch (sin/con).

### S277 AJUSTE 2 novos cases (9):
- `tokensMatch`:
  - Yogur natural Danone sin azucar NÃO casa OFF `... con azucar` (top-3 bug caught).
  - Yogur natural Danone sin azucar CASA OFF idêntico.
  - Leche semidesnatada Pascual sin lactosa NÃO casa OFF `... con lactosa`.
  - Leche semidesnatada Pascual sin lactosa CASA OFF idêntico.
  - `topN=3` explícito ainda honrado (backward-compat legado).
- `brandMatch`:
  - `Dia` NÃO casa OFF `Diamante` (substring bug caught).
  - `Dia` casa OFF `Dia España` (whole-word em multi-word).
  - `Nestle` NÃO casa OFF `Nestleado` (prefixo substring).
  - `Nestle` casa OFF `Nestle,Mercadona` (CSV + exact token).

### S277 AJUSTE 1 novos cases (10):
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

## AJUSTE 2 Reviewer (commit 3 · 2026-12-05)

Reviewer Round 2 apontou 2 bugs remanescentes pós AJUSTE 1:

4. **top-3 cortava qualificador no fim do nome**: produtos como
   "Yogur natural Danone sin azúcar" (5 tokens significativos: yogur,
   natural, danone, sin, azucar) usavam só top-3 (yogur, natural,
   danone). OFF "Yogur natural Danone con azúcar" tinha mesmos
   top-3 → match TRUE false-positive. Mesmo com `sin`/`con` já
   preservados (AJUSTE 1), eles caíam fora da janela top-3. Bug
   equivalente em "Leche semidesnatada Pascual sin lactosa".
   Fix: `tokensMatch` default `topN = Infinity` · exige TODOS tokens
   significativos. Bias false-negative (perder match real) aceitável;
   false-positive em dado de saúde inaceitável.
5. **`brandMatch` substring intocado**: product brand "Dia" (Supermercado
   DIA) fazia includes-match em OFF "Diamante" (brand homônima
   diferente). Mesmo bug que `tokensMatch` pré-AJUSTE 1 — não foi
   corrigido junto.
   Fix: `brandMatch` usa `\bproductBrand\b` regex word-boundary contra
   cada OFF token CSV. Exact equality preservada.

## AJUSTE 3 Reviewer (commit 4 · 2026-12-05)

Reviewer Round 3 apontou 1 bug remanescente pós AJUSTE 2:

6. **Qualificador só no OFF (produto não tem) ainda passava**: all-in
   TRUE quando TODOS tokens produto aparecem no OFF · mas OFF pode ter
   tokens extras que invertem perfil nutricional. Casos empíricos:
   - `Leche semi` (produto) vs OFF `Leche semi SIN LACTOSA` → match TRUE
     falso-positivo (sem/com lactose inverte perfil).
   - `Pan` vs OFF `Pan INTEGRAL` → match TRUE falso-positivo (integral ≠
     refinado · perfil fibra/carb diferente).
   - `Coca-Cola` vs OFF `Coca-Cola ZERO` → match TRUE falso-positivo
     (zero açúcar · dado calorias inverso).
   Mesmo com `sin`/`con` preservados (AJUSTE 1) e TODOS tokens produto
   exigidos (AJUSTE 2), qualifier extra só no OFF não disparava reject.
   Fix: `SYMMETRIC_QUALIFIERS` Set (sin, con, lactosa, azucar, gluten,
   zero, light, integral, natural, entera/semi/desnatada, bio/eco,
   descafeinado, etc.) · scan ambos lados · qualifier presente em um
   mas ausente no outro → reject. Checagem é simétrica · false-negative
   (perder match real por qualifier assimétrico) preferível · false-
   positive em dado saúde inaceitável.

## Boss guards

- STRICT match 3-way (brand+tokens+size) · zero false-positive tolerance.
- `sin`/`con` significativos preservam negação nutricional.
- `\btoken\b` word-boundary rejeita substring match curto (min 3 chars).
- **TODOS tokens significativos exigidos** (não só top-3) · qualificadores
  no fim do nome (sin azúcar, con lactosa, sin gluten) nunca caem fora.
- `brandMatch` word-boundary · brands homônimas distintas (Dia vs
  Diamante) rejeitadas.
- **Qualifier simétrico** · SYMMETRIC_QUALIFIERS set · assimetria em
  qualquer lado (produto ou OFF) → reject. Protege "leche semi" vs
  "leche semi sin lactosa", "pan" vs "pan integral", "coca" vs "coca
  zero", dietético/orgânico/café/leite tipo.
- Dry-run PRINT samples JSON antes apply · Boss curadoria manual.
- `--apply` requer OK Boss (exceção documentada à autonomia Dev de
  [[feedback-image-enrichment-no-ok]]).
- Reversível: `UPDATE products SET calories=NULL, protein=NULL, ...
  WHERE id IN (<ids_atualizados>)` restaura.

## Referências

- ADR 0088 (S273 nutrition OFF service · EAN path).
- ADR 0090 (S274 EAN gap finding · motivador).
- memory: `feedback-image-enrichment-no-ok` (exceção documentada aqui).
