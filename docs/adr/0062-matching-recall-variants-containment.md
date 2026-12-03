# ADR 0062 — Matching recall: variants extras + 1-token containment (S259b)

**Status**: Proposto
**Data**: 2026-12-03
**Sprint**: S259b
**Autor**: Dev (Cesta banda)

## Contexto

Dry-run Boss S259 (ADR 0061) em prod (`--limit=2000 --sample=60`)
revelou que o pipeline S255 estrito zera o Jaccard pra marcas
nacionais:

```
baseline: 246/22030 multi-mercado (1.1%)
SQL pairs 35591 → brand 368 → size 34 → variant 27 → Jaccard≥0.6: 0 → 0 links
```

DoD S259 (≥135 links, ≥4 supers) **NÃO atingido**. LIDL 3803
produtos com 0% multi.

### Análise `--debug-funnel` Dev (S259b)

Dos 27 pares que caem no Jaccard:

**Legit MESMO produto (nomes assimétricos, Jaccard 0.25–0.56)**:
- Pringles original 165 g (DIA "Aperitivo de patata sabor original
  Pringles" × Mercadona "Pringles original 165 g" · Jaccard 0.25).
- Hero Solo papilla × puré (MESMO SKU infantil, adapters escolhem
  rótulo marketing diferente · Jaccard 0.43–0.56).
- Gullón ChocoBom chocolate blanco (nome longo vs curto · Jaccard 0.38).

**Legit DIFERENTE produto**:
- Milka chocolate barra × Milka chocolate galleta/wafer.
- Nivea desodorante stick × roll-on.
- Pantene champú × mascarilla.
- Rexona desodorante stick × roll-on.
- Hero papilla sabor diferente (merluza vs pollo+ternera).

**Problema**: baixar threshold Jaccard gera falsos positivos; subir
rejeita legit.

## Decisão

Duas mudanças complementares em `scripts/lib/brand-normalize.mjs` +
uma de pipeline em `scripts/match-cluster.mjs`.

### 1. `VARIANT_TOKENS` ampliados (formato/forma)

Produtos de higiene/chocolate frequentemente têm **formato** como
discriminante único (barra vs galleta, stick vs roll-on, champú vs
mascarilla). Adicionamos ao dicionário:

```js
'tableta', 'galleta', 'wafer', 'chocobom',
'stick', 'rollon', 'roll on', 'spray', 'aerosol',
'champu', 'mascarilla', 'acondicionador', 'gel',
```

Pares legit-diferente são rejeitados **no gate variant** (antes do
Jaccard), isolando Jaccard pra pares que compartilham formato.

### 2. `GENERIC_WORDS` descritores sem peso

Fillers presentes em um adapter mas não no outro deformam o Jaccard
simétrico. Removidos:

```js
'aperitivo', 'snack', 'sabor',
'papilla', 'pure', 'puré',
```

(Hero Solo: "papilla" e "puré" são sinônimos marketing-only no
mesmo SKU infantil — adapter DIA escolhe um, Mercadona o outro.)

### 3. `tokenContainment` 1-token assimétrico

Depois dos filtros acima, pares como Pringles ficam com um lado
("original") subset do outro ("patata original"). Jaccard 1/2=0.5 <
0.6 rejeitaria legit. Nova função:

```js
function tokenContainment(a, b) {
  // true quando menor lado = exatamente 1 token E está contido no maior.
}
```

Combinado com `|| p.contained` no filtro Jaccard. Seguro porque
variants já isolaram formato antes.

## Verificação

Dry-run Dev `--limit=2000 --sample=20` pós-fix:

```
SQL pairs 35671 → brand 369 → size 34 → variant 15 → Jaccard≥0.6: 6
Clusters N>=2: 4 · Duplicates a linkar: 6 · Avg cluster size: 2.50
```

Variant match caiu de 27 → 15 (variants extras rejeitam formato).
Jaccard captura 6 (vs 0 antes).

Clusters produzidos (todos visualmente corretos):
- Pringles original 165 g (size=4, inclui duplicates intra-super S252).
- Hero Solo papilla × puré merluza · pollo+ternera · arroz+pollo.

### Specs

- `scripts/lib/brand-normalize.spec.mjs`: **54/54** preservado.
- `scripts/lib/match-cluster-s259.spec.mjs`: **14/14 verde**
  (9 S259 + 5 S259b reais: Pringles assimétrico · Milka barra vs
  galleta · Nivea stick vs roll-on · Pantene champú vs mascarilla ·
  Hero papilla vs puré).

## Alternativas descartadas

- **Baixar threshold Jaccard pra 0.4**: gera falsos positivos (Milka
  barra vs galleta tem Jaccard 0.40 e NÃO é o mesmo produto).
- **Containment >=2 tokens menor**: Pringles "original" sozinho
  seria rejeitado. 1-token é pragma defensivo pós variant.
- **ML embedding similarity**: fora do envelope stack $0.

## Rollout

1. **Dev (este PR)**: variants/generic/containment + spec.
2. **Dev full dry-run**: `node scripts/match-cluster.mjs --limit=30000`
   em prod, output colado no PR body.
3. **Boss `--apply`** após OK do user. PITR + rollback no header.

## Custo

Zero fila/cron/serviço novo. Harness continua local Prisma dry-run.
**Sem seção de custo estimado**.

## Referências

- ADR 0061 — Matching marca nacional 6 supers (S259)
- ADR 0051 — Match-cluster recall fixes (S248c)
- ADR 0058 — Match-cluster pack strict (S255)
- Memory `project-product-matching-gap` — P0-CORE matching
