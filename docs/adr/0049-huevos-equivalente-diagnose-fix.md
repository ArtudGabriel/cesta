# ADR 0049 — Huevos equivalente diagnose + fix mínimo (S245d)

- **Data:** 2026-11-28
- **Sprint:** S245d (Boss oversight · ovos ZERO grupos pós S245c apply)
- **Status:** Aceito
- **Relaciona:** ADR 0046 (S245 piloto 5 categorias), ADR 0047 (S245b/c
  classifier refinement)

## Contexto

Dry-run S245c produziu grupos "mesmo produto equivalente" para leche, agua,
aceite e pan, mas **zero grupos para `huevos`**. Sem nenhuma match cross-super,
o selo "equivalente desde X€" nunca apareceria na UI para a categoria. Boss
abriu S245d com diagnóstico read-only antes de qualquer fix.

## Diagnóstico

Script `scripts/diagnose-huevos-equivalente.mjs` (segue o padrão do leche
Hacendado diagnostic embutido em `match-equivalent.mjs` S245c L254–L272):
busca todos os produtos `ILIKE '%huev%'` ativos em prod, aplica o classifier
e imprime (name, brand, packageSize/Unit, canonicalSize, typeKey,
variantKey, equivalentGroupKey, super_slugs). Agrupa por `equivalentGroupKey`
e destaca grupos com ≥2 supers e ≥2 brands distintas (métrica DoD Boss).

Observações do dump (75 produtos huev em prod):

| RC | Observação |
|----|------------|
| **RC1** | Produtos private-label de Mercadona chegam com `brand=null` (nome não cita "Hacendado"). Filtro `brands.size < 2` eliminava toda match cross-super Mercadona ↔ DIA. |
| **RC2** | `classifyHuevos` head-noun era `/^huevos\b/` **plural**. Adapter Eroski/Hobea usa singular ("Huevo L suelo HOBEA"). Todos os ovos Eroski caíam fora do piloto antes mesmo do bucketize. |
| **RC3** | `huevo_l` regex incluía `\bgrandes\b`. "Huevos super grandes XL" Mercadona ganhava `huevo_l + huevo_xl` e formava bucket distinto do grupo pure-L. |
| extra | "MIGUELAÑEZ Huevo Hello Kitty & Friends 60 g." (Alcampo) e outros chocolates / novidades passavam no head-noun e caíam no piloto. |

## Decisão

Scope: fix mínimo em `scripts/lib/equivalent-types.mjs` + `scripts/match-equivalent.mjs`.
Zero schema change.

### RC1 — Private-label brand fallback (`match-equivalent.mjs`)

Map `STORE_PRIVATE_LABEL` (`mercadona: 'Hacendado'`, `dia: 'Dia'`,
`carrefour: 'Carrefour'`, etc.) + `inferPrivateLabel(brand, typeKey, superSlugs)`.
Aplica **só** quando:

- `typeKey === 'huevos'` (não contamina outras categorias)
- `brand` é `null` após `extractBrand` (não sobrescreve brand real)
- Produto está em exatamente 1 super (unambiguous attribution)

Alternativa considerada: adicionar "Hacendado" / "Dia private" ao dicionário
`KNOWN_BRANDS` e deixar `extractBrand` resolver. Rejeitada: brand private só
pode ser inferido do adapter origem, não do nome do produto.

### RC2 — Head-noun aceita singular ou plural (`equivalent-types.mjs`)

`HUEVOS_HEAD = /^huevo(s)?\b/`. Também adiciona exclusão explícita para
processados / novidades (cocido, hilado, revuelto, pasteurizado, liofilizado,
batido, caserío) — todos aparecem em prod com head-noun que passava.

### RC3 — Grade por priority (`equivalent-types.mjs`)

`huevoGrade(name)` tenta XL > L > M > S em ordem e retorna **um** token. Em
mixed-grade ("M/L") escolhe o maior — aprox OK para piloto (cross-super match
pure-grade prevalece; mixed-grade continua separado se outro axis diferir).

`HUEVO_VARIANT_PATTERNS` perdeu as entradas de grade; cría/qty continuam no
loop `Object.entries`. `variantCanon` quando `typeKey === 'huevos'` chama
`huevoGrade` e adiciona o token.

### Extra — `packageUnit != 'UNIT'` dropa ovos (`match-equivalent.mjs`)

Todos os ovos frescos observados em prod têm `packageUnit=UNIT`. Chocolates /
novidades vêm em `GRAM` ou `KILOGRAM`. Drop em bucketize.

### Qty aceita `uds` (`equivalent-types.mjs`)

Adapter Eroski/Hobea encode "cartón 12 uds" (não "12 unidades"). Regex
`huevo_qty_*` agora aceita `un|uds?|unidades?`.

## Testes

`scripts/lib/equivalent-types.spec.mjs` ganha 4 novos testes:

1. Singular head-noun (Eroski/Hobea names reais).
2. Processados cocido/hilado/caserío FORA.
3. "Huevos super grandes XL" → `huevo_xl` sem leak `huevo_l`.
4. "Huevos grandes L" private label → `huevo_l` puro.
5. Qty via `uds`.

Total: 50 pass · 0 fail.

## Consequências

Positivas:

- Diagnose: ovos passam de **0** para **5 grupos** com ≥2 supers E ≥2 brands
  distintas (métrica Boss DoD).
- Dry-run full prod: 52 grupos totais, 25 cross-super (vs ~20 pré-S245d).
- Pipeline agora cobre Eroski + Hobea adapter output sem mudar adapter.

Negativas / gaps conhecidos:

- Grupo `huevos|1un|huevo_l` mistura Mercadona (12 un via pkg DB), DIA
  (18 un via nome) e EUSKALOVO (10 docenas via nome). Mesmo grade L, mas
  quantidade de pack difere. Semanticamente "equivalente por grade" não
  "equivalente por unit pack". Para o piloto Boss aceita; refinamento de qty
  discrimination fica em sprint futura.
- "Huevos medianos/grandes M/L" (mixed grade) é agrupado como `huevo_l`
  (maior). Edge case raro (dois produtos DIA); melhor tratamento precisaria
  de token `huevo_ml` distinto.

## Gate Triplo Boss (kickoff S245d)

1. **Reviewer gate 3** — review de código (caveman-review + equivalent-types
   spec check).
2. **Boss dry-run inteiro** — Boss roda `node scripts/match-equivalent.mjs`
   sem `--apply` e valida qualidade dos 52 grupos.
3. **QA sample ovos pré-apply** — QA abre 5 grupos huevos no UI (prod ou
   staging) e confere que os membros são realmente equivalentes.
4. **Boss `--apply`** — Boss roda com `--apply` e PITR Neon.

## Rollback

```sql
UPDATE products SET equivalent_group_id = NULL
WHERE equivalent_group_id IS NOT NULL
  AND updated_at > '<PITR timestamp>';
```

---

## S245d-b amend (Boss VETO 2026-11-28 pós dry-run d full)

Boss leu o dry-run inteiro antes de autorizar --apply e vetou a 1ª rodada.
Dos 7 grupos de huevos formados pela primeira versão, **3 misturavam
quantidade** = 5,8 % de erro (acima do limite 5 %):

| Grupo | Membros |
|-------|---------|
| `[huevo_l]` sem qty | "Huevos grandes L" Hacendado (12 un) + "Dia 18 unidades" + "EUSKALOVO caja 10 docenas" (120 un) |
| `[huevo_m]` sem qty | "Huevos medianos M" Hacendado (12 un) + "Dia 24 unidades" + "EUSKALOVO 10 docenas" |
| `[huevo_camperos]` sem qty | "cartón 10 uds" EUSKABER + "cartón 6 unid." E. NATUR |

### Mudanças aplicadas (zero schema change · scope huevos)

1. **Qty OBRIGATÓRIA na chave de huevos** — `huevoQty(name, packageSize, packageUnit)`:
   - Nome primeiro: `\d+\s*(?:un|uds?|unid|unidad|unidades?)`; "docena" = 12; "media docena" = 6; "N docenas" plural = N × 12.
   - Fallback DB: `packageUnit === 'UNIT'` + `packageSize` numérico (Mercadona Hacendado traz pkg=12 no DB sem citar qty no nome).
   - Sem qty em nenhuma fonte → `match-equivalent` descarta o produto do piloto (`droppedHuevosNoQty`).
2. **Caixa atacado = FORA** — `huevoQtyRetailOrNull` aplica threshold `HUEVO_QTY_WHOLESALE_THRESHOLD = 30`. Qty > 30 (10 docenas = 120, etc.) descarta como `droppedHuevosWholesale`. Retail Spain observed max = 30.
3. **Mixed-grade classe própria** — nit do Reviewer S245d VIRA REGRA:
   - `huevo_lxl` casa `L/XL`, `grandes/extragrandes`, `extragrandes L/XL`.
   - `huevo_ml` casa `M/L`, `medianos/grandes`.
   - Priority array **ANTES** das pure grades — "M/L" nunca mais cai em L ou M.
4. **`variantCanon` signature expandida** — aceita opcional `packageSize` + `packageUnit`; para huevos inclui `huevo_qty_${N}` dinâmico com N vindo de name OU DB.
5. **Specs novas** (ver `scripts/lib/equivalent-types.spec.mjs`):
   - `huevoQty` name-first + DB fallback + wholesale 120.
   - Hacendado DB `huevo_qty_12` quando nome não tem qty.
   - Wholesale (>30) OMITE `huevo_qty_*` do variantKey.
   - `M/L` → `huevo_ml` (sem bare M/L).
   - `L/XL` → `huevo_lxl` (sem bare L/XL).
   - `[huevo_camperos]` 10 uds vs 6 unid. divergem.

### Resultado dry-run d2 (post-S245d-b)

```
Candidates: 11286
Classified: 244
Dropped huevos SEM qty: 0
Dropped huevos wholesale: 2 (EUSKALOVO 10 docenas × 2)
Groups total: 50
Groups cross-super: 23
Groups com Mercadona: 19

Huevos: 5 grupos
  [huevos · 1un · huevo_l,huevo_qty_12,huevo_suelo]  3 members 2 supers 3 brands ✓
  [huevos · 1un · huevo_m,huevo_qty_12,huevo_suelo]  3 members 2 supers 3 brands ✓
  [huevos · 1un · huevo_lxl,huevo_qty_6,huevo_suelo] 2 members 2 supers 2 brands ✓
  [huevos · 1un · huevo_qty_6]                        2 members 1 super  2 brands (filtered in brands rule mas 1 super)
  [huevos · 1un · huevo_camperos,huevo_qty_6]        2 members 1 super  2 brands
```

**Zero erros de quantidade entre os 3 huevos cross-super.** Hacendado 12 vs
Dia 18 agora ficam em grupos separados (qty_12 vs qty_18), como Boss pediu.

### Tradeoffs conhecidos (documentados)

- Hacendado "Huevos grandes L" (12 un) e Dia "Huevos grandes L Dia 18 unidades"
  **não agrupam** — mesma grade, mas quantity-pack real diferente, o que é o
  comportamento correto para "equivalente por preço-unidade". Cobertura
  cross-super de huevos cai de 5 para 3 grupos; aceitável porque Boss priorizou
  correctness sobre coverage.
- "Huevos" genérico (Mercadona pkg=24) agora tem qty_24 mas nada bate do lado
  oposto → fica alone (single super filtered).

## Gate Triplo (re-rodada S245d-b)

- [ ] **Reviewer re-gate 3** — code review das mudanças S245d-b
- [ ] **Boss dry-run d2 inteiro** — `node scripts/match-equivalent.mjs` sem `--apply`
- [ ] **QA sample ovos pré-apply** — 3 grupos cross-super no UI
- [ ] **Boss `--apply`** — PITR Neon + `--apply`
