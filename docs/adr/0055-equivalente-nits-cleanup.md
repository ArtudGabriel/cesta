# ADR 0055 — Equivalente classifier nits cleanup (S251)

- **Data:** 2026-11-28
- **Sprint:** S251 (Boss backlog A · P2 nits cleanup pós gate 3 Reviewer S249)
- **Status:** Aceito · PR SEM `--auto` · SEM `--apply` (só código · grupos prod inalterados)
- **Relaciona:** ADR 0052 (S249 expand +5 cats) · memory `project-sprint-250b-ocr-nits-backlog` § itens 1-3.

## Contexto

Reviewer gate 3 S249 (PR #238) aprovou com 3 nits P3 non-blocker catalogados pra follow-up:

1. YOGUR_OUT regex duplica `coco` e `smarties`.
2. TOMATE_OUT guards sobre-amplos (`tarrina|caja|bandeja`) dropam produto frito legítimo em formato embalagem genérico.
3. `classifyYogurNatural` L240 2ª validação redundante — repete subset de VARIANT_REQUIRED minus `ligero|0% MG`.

Boss selecionou backlog A (equivalente nits · P2) como follow-up imediato. `fix/s251-equivalente-nits-cleanup` baseado em `feat/s249-equivalente-expand-5-basicos` (stack · S251 depende de S249 code · merge order: #238 → #241).

## Decisão

Zero schema change. Zero mudança comportamento grupos prod existentes (`equivalent_group_id` já populado — próximas reclassificações é que ganham correção).

### Nit #1 · YOGUR_OUT dedup

```diff
- /\b(…|coco|…|smarties|…|coco|…|smarties|…)\b/
+ /\b(…|coco|…|smarties|…)\b/
```

`coco` linha 11 e 36; `smarties` linhas 15 e 32. Dedup. Regex semanticamente idêntica porque ambas ocorrências casavam a mesma palavra; ganho só é legibilidade + manutenção.

### Nit #2 · TOMATE_OUT remove `tarrina|caja|bandeja`

Diagnóstico Reviewer: tokens de **formato de embalagem** não discriminam fruto fresco vs frito. Como `TOMATE_FRITO_REQUIRED` (`/\bfrito\b/`) já é checado **antes** de `TOMATE_OUT`, qualquer produto que atinge o OUT já contém "frito" — bloquear por bandeja/caja/tarrina gera **falso-negativo** em frito legítimo (ex: "Tomate frito Hacendado bandeja 350g").

Fruto fresco continua coberto por `cherry|canario|pera|rama|ensalada|monterosa|chocmato|astazulo|país vasco|euskal|eusko|gaubea|bárbaro|maravilla|mini|granel|entero pelado` (produto distinto) + `concentrado|triturado|rallado|untar` (conservas distintas). Bandeja "Tomate cherry EROSKI, bandeja 500g" continua FORA via `cherry`.

### Nit #3 · classifyYogurNatural remove 2ª validação

VARIANT_REQUIRED original:

```
/\b(natural|griego|griega|desnatado|desnatada|sin azúcar|0% azúcares|0% mg|ligero|ligera)\b/
```

2ª validação (L240) exigia subset:

```
/\b(natural|griego|griega|desnatado|desnatada|0% azúcares|sin azúcar)\b/
```

Diferença semântica: `ligero|ligera|0% mg` **só** não qualifica `yogur_natural`. Fix equivalente: remover esses 3 tokens de VARIANT_REQUIRED **e** eliminar 2ª validação. Função fica 1 check só, mesma classificação.

Efeito:

- "Yogur ligero Hacendado" (sem natural/griego/desnatado): **FORA** (antes: FORA via 2ª validação).
- "Yogur natural ligero": **dentro** (natural match).
- "Yogur 0% MG Hacendado" sozinho: **FORA**.

Zero regressão no comportamento — só simplificação.

## Testes

`scripts/lib/equivalent-types.spec.mjs` + **9 testes novos** (86 → **95 pass · 0 fail**):

- Nit #1: coco/smarties ainda dropam pós dedup (3 asserts).
- Nit #2: "Tomate frito Hacendado bandeja 350g" agora passa; cherry/astazulo/chocmato em bandeja continuam FORA; fresco sem "frito" em bandeja continua FORA.
- Nit #3: ligero sozinho FORA; natural+ligero dentro; griego+ligero dentro; 0% MG sozinho FORA.

## Dry-run diff prova zero impacto grupos prod

`node scripts/match-equivalent.mjs` sem `--apply`:

| Métrica | Pré S251 (post S249 e3243c3) | Pós S251 | Δ |
|---------|-------------------------------|-----------|---|
| Candidates | 11308 | 11308 | 0 |
| Classified | 375 | 375 | 0 |
| Dropped typeKey | 10921 | **10920** | **-1** |
| Dropped size | 10 | 10 | 0 |
| Groups total | 66 | 66 | 0 |
| Cross-super (≥2) | 35 | 35 | 0 |
| Members (ativos em grupo) | 218 | 218 | 0 |
| Histogram por typeKey | idêntico | idêntico | 0 |

**-1 em dropped typeKey** = 1 produto adicional passa a ser classificado (possível tomate frito em formato bandeja). Mas o produto não forma grupo (filtra em `brands.size < 2` OU `members < 2`), então zero impacto em `Groups total`, `Cross-super`, `Members`.

**Garantia:** executar `--apply` em prod pós-S251 **não muda nenhum `equivalent_group_id` existente** (grupos preservados). Próximas inclusões de produto podem ganhar classificação correta (antes false-negative).

## Rollback

Reverter PR S251. Nenhuma mutação de dado em prod requer rollback.

## Gate triplo (S251)

- [ ] **Reviewer gate 3** — code review scripts/lib/equivalent-types.mjs diff + spec 9 novos + ADR.
- [ ] **Boss dry-run diff** — confirma métricas pré/pós idênticas em grupos.
- [ ] **QA sample** — não aplicável (zero impacto grupos existentes). Pulável OR amostra 3 produtos "Tomate frito bandeja" via UI pós merge S249+S251.
- [ ] **Merge após S249 (#238)** — PR ordem: #238 S249 → #241 S251 (stack). S251 não merge antes.
