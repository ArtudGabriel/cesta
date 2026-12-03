# ADR 0064 — Equivalente expand 6 supers + atún + café (S260)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S260 (P0-CORE)
**Autor**: Dev (Cesta banda)

## Contexto

Memory `project-mvp-reached-launch-phase` + roteiro MVP passo 10:
preço em cada mercado. Dry-run S259c (ADR 0063) subiu % multi
1.1% → 1.2% com 18 links novos "mesmo produto" nacional. Boss
decisão (linha 87 nota Sprints): **volume vem de equivalente
marca-própria × marca-própria**.

Hoje `scripts/match-equivalent.mjs`:

1. `inferPrivateLabel` só rodava quando `typeKey === 'huevos'`.
   Produtos LIDL/Aldi/Eroski/Froiz com `brand=null` em outras
   categorias piloto (leche, aceite, pan, arroz, pasta, azucar,
   yogur, tomate frito) caíam no gate `brands.size < 2` por
   brand null.
2. Piloto 10 categorias (S245+S249). Faltam **atún** e **café**
   — Boss kickoff S260 nomeia explicitamente.

## Decisão

### 1. Private-label fallback aplica a TODOS os typeKeys piloto

`scripts/match-equivalent.mjs`:

```js
function inferPrivateLabel(brand, typeKey, superSlugs) {
  if (brand) return brand;
  if (!typeKey) return null;
  if (!Array.isArray(superSlugs) || superSlugs.length !== 1) return null;
  return STORE_PRIVATE_LABEL[superSlugs[0]] ?? null;
}
```

Scope: `brand=null` + produto presente em exatamente **1 super**
(sinal forte de marca-própria daquele super). `STORE_PRIVATE_LABEL`
já tinha mapping Hacendado (Mercadona) · Dia · Carrefour · Alcampo
· Eroski · Froiz · Milbona (LIDL) · Milsani (Aldi).

### 2. `classifyAtun` + variants (atún em conserva)

`scripts/lib/equivalent-types.mjs`:

- Head noun: `/^at[uú]n\b/`.
- Guards OUT: ventresca · anchoa · sardina · caballa · bonito del
  norte · paté · crema · salmón · melva · ahumado · marinado.
- 5 typeKeys discriminam LÍQUIDO (obrigatório · sem → ambíguo FORA):
  - `atun_aceite_oliva` · `atun_aceite_girasol` · `atun_aceite_vegetal`
  - `atun_natural` · `atun_escabeche`
- Variants extras: `atun_claro` · `atun_blanco` · `atun_rojo` ·
  `atun_rallado` · `atun_baja_sal` · `atun_sin_sal`.

### 3. `classifyCafe` + variants (café formato)

- Head noun: `/^caf[eé]\b/`.
- Guards OUT: aromatizado · con leche/chocolate · achicoria · cereal
  base.
- 4 typeKeys discriminam FORMATO (preparo diferente · obrigatório):
  - `cafe_capsulas` · `cafe_grano` · `cafe_soluble` · `cafe_molido`.
- Variants: `cafe_descafeinado` · `cafe_natural` · `cafe_torrefacto`
  · `cafe_mezcla` · origem (`colombia` · `etiopia`) · tipo
  (`arabica` · `robusta`).

## Verificação

`scripts/lib/equivalent-types.spec.mjs` ajustado:

- 1 test update: `Atún en aceite de oliva Hacendado 80g` agora
  classifica `atun_aceite_oliva` (antes retornava null · ADR 0047
  guard "head-noun fail"). Sardinha/melva/caballa continuam FORA.
- 15 testes novos S260: classifyAtun (8) · classifyCafe (7) ·
  variantCanon (3).

Total: **113 pass · 0 fail** em equivalent-types.
Preservado: 54/54 brand-normalize · 17/17 match-cluster-s259.

## Dry-run Dev full `--limit=30000` em curso

Output vai em PR comment · expectativa Boss: **% multi 1.2% → ≥5%**.

## Rollout

1. Dev (este PR): fix + spec + ADR.
2. Dev full dry-run `--limit=30000` em prod · cola no PR comment.
3. Boss confere nomes completos no DB → pede OK user → `--apply`.
4. Depois: medir % multi pós-apply · se < 5% iterar S260b
   (novas categorias OR variant patterns refinados).

## Alternativas descartadas

- **Estender inferPrivateLabel a produtos multi-super (brand=null
  + N supers)**: perigoso · signal de que é produto compartilhado
  sem marca explícita (rare). Risco alto de contaminar grupos.
- **Private-label fallback por nome (search Hacendado/Dia/Milbona
  no nome)**: redundante · dicionário `extractBrand` já faz isso.
- **Adicionar mais categorias (aceite girasol · cerveza · pan
  tostado)**: fora do kickoff S260 · defer S260b se necessário.

## Custo

Zero fila/cron/serviço novo. Harness continua local Prisma dry-run.
**Sem seção de custo estimado · kickoff explícito**.

## Referências

- ADR 0046 — Produto equivalente piloto 5 categorias (S245)
- ADR 0047 — Classifier refinement (S245b/c)
- ADR 0052 — Equivalente expand +5 cats (S249)
- ADR 0063 — Puleva cereales variant (S259c)
- Memory `project-product-matching-gap` — matching P0-CORE
- Memory `project-mvp-reached-launch-phase` — pós-MVP loop
