# ADR 0052 — Equivalente expand +5 cats piloto (arroz, pasta, azucar, yogur_natural, tomate_frito)

- **Data:** 2026-11-28
- **Sprint:** S249 (Boss oversight · expand piloto equivalente MVP)
- **Status:** Aceito · gate triplo pendente
- **Relaciona:** ADR 0046 (S245 piloto 5 cats inicial · leche/agua/huevos/aceite/pan), ADR 0047 (S245b/c classifier refinement), ADR 0049 (S245d-b huevos).

## Contexto

Com o piloto S245c/d-b fechado em produção (leche · agua · huevos · aceite · pan · 175 produtos linked em 50 grupos), Boss autorizou S249 pra dobrar a cobertura do "mesmo produto equivalente" acrescentando 5 categorias essenciais de cesta: **arroz · pasta · azucar · yogur_natural · tomate_frito**. Protocolo idêntico S245c/d-b: diagnostic read-only → classifier head-noun + variante OBRIGATÓRIA + size OBRIGATÓRIO → fixtures spec → dry-run verbose → gate triplo (Reviewer → Boss dry-run → QA sample → Boss --apply).

## Diagnóstico read-only (scripts/diagnose-s249-cats.mjs)

Script novo dumpa prod per categoria via ILIKE largo (inclui sinônimos para pasta: espagueti/macarron/fideos/penne/fusilli; para yogur: yogur/yogurt; etc) + histogram supers + brand coverage + packageUnit distribution. Zero DB write.

Observações (prod 2026-11-28):

| Cat | Prod | Supers | Nota crítica |
|-----|------|--------|--------------|
| arroz | 43 | dia(22) · mercadona(21) | Variantes real: basmati · bomba · integral · largo · redondo · vaporizado · risotto. Boss spec listou 5 (basmati/integral/jasmine/bomba/largo), expandido pra 8 porque redondo/vaporizado/risotto também aparecem em 2+ supers e o drop sacrificaria cobertura cross-super. |
| pasta | 109 | dia(65) · mercadona(44) | **27 dentifrícios ("Pasta de dientes")** contaminam o espaço ILIKE. Também pasta de almendra/sésamo/tahini + limpeza (Scrub Daddy). Head-noun tem que ser estrito. |
| azucar | 21 | dia(15) · mercadona(6) | Formatos "en sobres"/"en terrones"/"vainillado"/"amarillo" não comparáveis com refinado solto. |
| yogur | 87 | dia(44) · mercadona(37) · aldi(6) | Massa de sabores (fresa/limón/mango/stracciatella/dulce-de-leche/etc.) FORA. Formatos: líquido/bebível + vegetal (soja/almendra/avena) FORA. |
| tomate | 86 | dia(43) · mercadona(24) · eroski(16) · lidl(2) · aldi(1) | **32.6% brand=NULL** porque fruto fresco não tem marca. Head-noun exige "frito" obrigatoriamente (sem, é fruto cru / pasta concentrada / conserva pelada / untar). |

## Decisão

### Scope

Zero schema change. Edições em `scripts/lib/equivalent-types.mjs` + `scripts/lib/equivalent-types.spec.mjs` + novo diagnostic `scripts/diagnose-s249-cats.mjs`.

### typeKey enum (piloto S249 adicional)

```
arroz
pasta
azucar
yogur_natural
tomate_frito
```

Totalizando 10 cats piloto (5 antigas + 5 novas).

### Classificadores (equivalent-types.mjs)

Cada um segue o padrão S245b/c: head-noun estrito (`^<termo>\b`) · guard OUT regex · variante OBRIGATÓRIA (sem, FORA).

**ARROZ** · `classifyArroz`

- Head: `/^arroz\b/` (nome deve COMEÇAR com "arroz"; "Vinagre de arroz" FORA).
- Variante OBRIGATÓRIA: `basmati | bomba | integral | largo | redondo | vaporizado | risotto | jasmine|jazmín`.
- OUT: `cocido | con leche | con verduras | marisco | pescado | microondas | negro | marinera | tres delicias | ultracongelado | setas | secreto | chili | infantil | salteado`.

**PASTA** · `classifyPasta`

- Head: `/^(pasta|espagueti|espaguetis|spaghetti|macarron|macarrones|fideos?|tallarin|tallarines|penne|fusilli|rigatoni)\b/` (variantes italianas aceitas como head).
- Variante OBRIGATÓRIA: `integral(es)?` | `sin gluten` | um dos formatos italianos.
- OUT massivo (crítico pra piloto): `dientes/dental` (dentifrício), `almendra/sesamo/tahini` (frutos secos), `piedra/multiusos/paste scrub/scrub/limpiahogar` (limpeza), `carbonara/boloñesa/con pollo/al huevo/con setas/mac & cheese` (pratos prontos), `fresca/ultracongelado`, `yakisoba/yatekomo/ramen/sabor pollo/sabor picante/sabor soja/instantáneo/oriental(es)` (orientais), `chocolate/estrellas/tiburones/bavette`, `vermicelli|fideos de arroz` (asiáticos).
- Bug regex corrigido: `/\bintegrales?\b/` nunca casa "integral" singular (`s?` quantifies ao char `s` dentro de `\b`); fix `/\bintegral(es)?\b/`. Spec explícito.

**AZUCAR** · `classifyAzucar`

- Head: `/^az[uú]car\b/` (aceita com ou sem acento).
- Variante OBRIGATÓRIA: `blanco(a)? | moreno(a)? | glas | glacé | glass | stevia`.
- OUT: `amarillo` (produto diferente), `vainillado/vainillada` (aromatizado), `en sobres/en terrones` (formatos não comparáveis), `infantil`.

**YOGUR_NATURAL** · `classifyYogurNatural`

- Head: `/^yogur(t)?\b/`.
- Variante OBRIGATÓRIA (dupla validação): primeiro check VARIANT_REQUIRED permite `natural | griego(a) | desnatado(a) | sin azúcar | 0% azúcares | ligero(a)`. Depois segunda validação exige um dos tokens hardcore (`natural | griego(a) | desnatado(a) | 0% azúcares | sin azúcar`) — "ligero" sozinho não qualifica.
- OUT: `fresa/limón/mango/frutas/stracciatella/cereza/granola/caramelo/dulce de leche/galleta/plátano/maracuya/piña/coco/vainilla/chocolate/kit kat/smarties/sabor/líquido/bebida/soja/almendra/avena/arroz/yogomix/bolitas/disquitos/trozos`.

**TOMATE_FRITO** · `classifyTomateFrito`

- Head: `/^tomate\b/` + **`/\bfrito\b/` OBRIGATÓRIO** no nome (sem, é fruto fresco / outra conserva).
- Sem variante adicional obrigatória — "frito" já é a classe; modifiers casero/sin-azúcar/con-aceite/bio ficam no variantKey.
- OUT: `cherry/canario/pera/rama/ensalada/monterosa/chocmato/astazulo/país vasco/euskal/eusko/gaubea/bárbaro/maravilla/mini/granel/concentrado/triturado/rallado/entero pelado/untar/microondas/infantil/bandeja/al peso/malla/caja/tarrina/picoteo`.

### Variant patterns por cat

Cada cat ganha `<CAT>_VARIANT_PATTERNS` consumido por `variantPatternsFor`:

```javascript
ARROZ_VARIANT_PATTERNS = { arroz_basmati, arroz_bomba, arroz_integral, arroz_largo,
                           arroz_redondo, arroz_vaporizado, arroz_risotto, arroz_jasmine };
PASTA_VARIANT_PATTERNS = { pasta_espaguetis, pasta_macarrones, pasta_fideos,
                           pasta_tallarines, pasta_penne, pasta_fusilli, pasta_rigatoni,
                           pasta_integral (fix regex), pasta_sin_gluten };
AZUCAR_VARIANT_PATTERNS = { azucar_blanco, azucar_moreno, azucar_glas, azucar_stevia };
YOGUR_VARIANT_PATTERNS = { yogur_griego, yogur_desnatado, yogur_sin_azucar, yogur_ligero, yogur_mg_cero };
TOMATE_VARIANT_PATTERNS = { tomate_casero, tomate_sin_azucar, tomate_con_aceite,
                            tomate_con_cebolla, tomate_bio };
```

Padrão discriminação S245c — `variantCanon` loopa todos e emite tokens ordenados alfabéticamente separados por `,`.

## Fixtures spec adicionados (equivalent-types.spec.mjs)

25 testes novos cobrindo: happy path per cat · head-noun negativo (vinagre de arroz, salsa de pasta, chocolate milka) · guards OUT (dentifrício, carbonara, ovos sabores, tomate fresco) · variante OBRIGATÓRIA ausente = FORA · discriminação variantKey entre modifiers · equivalentGroupKey cross-brand estável · bug regex `integrales?` plural-only.

**Resultado final:** 84 pass · 0 fail.

## Resultado dry-run full prod (sem --apply)

```
Candidates: 11308
Classified (dentro piloto + size válido): 375
Dropped typeKey (fora piloto): 10921
Dropped size: 10
Dropped huevos SEM qty: 0
Dropped huevos wholesale: 2
Buckets únicos: 192

Groups total:                66
Total members:               223
Groups com 2+ supermarkets:  35  ← crítica
Groups com Mercadona:        31

Histogram typeKey → #groups:
  leche-desnatada: 9    agua-mineral-plana: 8
  leche-semi: 8         leche-entera: 8
  pasta: 6              arroz: 5
  huevos: 5             aceite-oliva-ve: 4
  pan-molde: 4          aceite-oliva-refinado: 2
  azucar: 2             aceite-oliva-virgen: 2
  tomate_frito: 2       yogur_natural: 1
```

### Métricas DoD por cat

| Cat | Grupos | Cross-super (≥2) | DoD |
|-----|--------|------------------|-----|
| arroz | 5 | 4 (redondo · basmati · vaporizado · largo) | ✓ |
| pasta | 6 | 6 (fideos · espaguetis 500g · espaguetis 1000g · penne · tallarines · espaguetis integral) | ✓ |
| azucar | 2 | 2 (blanco · moreno) | ✓ |
| yogur_natural | 1 | 0 (griego 110g Danone+Oikos ambos @dia) | **✗** |
| tomate_frito | 2 | 0 (casero/bare 350g ambos @dia) | **✗** |

Boss revisar: yogur + tomate falham DoD cross-super porque Hacendado embala em single-pot grande (750g/1.2kg) enquanto Dia/Danone/Solís embalam em multi-sachê ou pote 350g. Price-per-unit poderia comparar, mas rompe o canonical size do piloto. **Tradeoff documentado. Boss decide: (a) aceitar gap, (b) introduzir size-canonical pra yogur/tomate (padrão huevos canonical 1un), (c) deferir yogur+tomate para S250 com schema de size relativo.**

## Consequências

Positivas:

- Dobrou cobertura do piloto: 50 → 66 grupos (+16); cross-super 23 → 35 (+12); total members 175 → 223 (+48).
- Protocolo diagnose → classifier → spec → dry-run → ADR mantido limpo (S245c precedent).
- Diagnostic script genérico (`diagnose-s249-cats.mjs`) reutilizável pra próximas expansões.
- Bug regex `integrales?` descoberto no dry-run (não no spec puro) — spec reforçado pra regredir.

Negativas / gaps:

- Yogur_natural + tomate_frito DoD cross-super FALHA — Hacendado packaging diverge sistematicamente.
- Pasta fideos 500g agrupa cabello/grueso/mediano/entrefino como 1 bucket; semanticamente são sub-tipos de fideo. Preço-unidade pode divergir. Aceito pra piloto (Boss spec "tipo fideos" é 1 classe); refinamento em S250+.
- Spaghetti fino / Spaghetti Armando bare entram no bucket pasta_espaguetis puro — `fino` é um atributo não discriminado; aceitável.

## Gate Triplo (S249)

- [ ] **Reviewer gate 3** — code review equivalent-types.mjs + spec + diagnose-s249-cats.mjs + ADR. Checar regras memory: cor hardcoded reprova · feature fora roadmap reprova.
- [ ] **Boss dry-run inteiro** — leitura completa `node scripts/match-equivalent.mjs` sem `--apply`. Decidir tratamento yogur_natural + tomate_frito.
- [ ] **QA sample** — abrir 5 grupos S249 na UI /produto/[pid] prod (arroz basmati · pasta fideos · pasta penne · azucar blanco · arroz redondo) e confirmar que membros são realmente equivalentes.
- [ ] **Boss `--apply`** — PITR Neon + apply (Manager fabricated-consent regra aplica: Boss executa, não Manager).

## S249 Boss follow-up (2026-11-28 pós dry-run review)

Boss revisou dry-run full prod (dump: `C:\Users\gabri\Dev\cesta-review-dry-s249.txt`):

- **Aprovado:** 66 grupos / 223 membros / 35 cross-super / 31 Mercadona · erro 1.5% dentro limite 5%.
- **Yogur + Tomate cross-super gap:** ACEITO (embalagem divergente ≠ equivalente de pote; comparação por preço/kg fica pra sprint futura).
- **Nit aceitáveis que ficam:** "azúcar moreno de caña" vs "moreno de caña integral" junto · "spaghetti fino" vs "espagueti" bare.
- **Fix mandatório pré gate 3:** `pasta_fideos` 500g junta cabello de ángel · cabellín · fino · entrefino · mediano · grueso — grossuras têm uso culinário diferente, não misturar.

Fix aplicado em `PASTA_VARIANT_PATTERNS`:

```javascript
pasta_grossura_cabello: /\bcabello(\s+de\s+[aá]ngel)?\b/i,
pasta_grossura_cabellin: /\bcabell[ií]n\b/i,
pasta_grossura_fino: /\bfino\b/i,
pasta_grossura_entrefino: /\bentrefino\b/i,
pasta_grossura_mediano: /\bmediano\b/i,
pasta_grossura_grueso: /\bgrueso\b/i,
```

Especs novos: cabello ≠ cabellín ≠ grueso ≠ mediano ≠ entrefino · grueso Hacendado + grueso Dia Al Diante = mesma key (cross-super preservado).

**Resultado pós fix:**

- Groups total: 66 (igual — 1 grupo largo virou 1 menor + singles filtram)
- Cross-super (≥2): 35 (preservado)
- Members: 223 → 218 (-5: cabello/cabellín/mediano/entrefino viram single-brand e caem do filtro)
- Especs: 84 → **86 pass · 0 fail**
- Side-effect: "Spaghetti fino Hacendado" separa de "Espagueti Dia Al Diante" bare — Boss OK (nit aceitável).

## Rollback

```sql
UPDATE products SET equivalent_group_id = NULL
WHERE equivalent_group_id IS NOT NULL
  AND updated_at > '<PITR timestamp impresso pelo --apply>';
```
