# ADR 0058 — Match-cluster: pack só casa com pack de mesma contagem e tamanho

**Sprint**: 255
**Data**: 2026-11-30
**Branch**: `fix/s255-match-cluster-pack-strict`
**Status**: Aceito
**Supersedes**: `docs/adr/0051-match-cluster-recall-fixes.md` § `sizeMatchEff` simétrico

## Contexto

S248c (ADR 0051) subiu `sizeMatchEff` simétrico: lado com `pack=null`/1 sem contagem era inferido via `multipackEq = volumeTotal ÷ packSize`. O objetivo era recall de marca nacional cross-super (Mercadona grava volume total do pack em `packageSize`; DIA grava `N × packSize` com `packCount`).

A inferência derruba precisão em família Coca-Cola / cerveja / água: **lata avulsa 330 ml** e **pack 12×330 ml** acabam equivalentes porque "volume total casa com múltiplo". Pack vs lata nunca são equivalentes pela regra user ("lata avulsa nunca casa com pack").

Boss relink S252 prod 2026-11-30T14:38:55Z (PITR): match-cluster propôs 46 links, Boss **desfez 13 pares pack×unidade** + 1 cluster "Peques 3 1L" com/sem cereais. Total final: 45 links. Sem fix em `sizeMatchEff`, próximo run religa.

## Decisão

1. **Desligar simetria** quando apenas um lado tem contagem `N ×` (packCount). Pack passa a casar só com pack de **mesma contagem** e **mesmo tamanho unitário**. Unidade casa com unidade de mesmo tamanho.
2. **Fixture obrigatória** (spec unitário em `scripts/lib/brand-normalize.spec.mjs`):
   - `Refresco Coca-Cola 2,5 L` (pack=null) × `Coca-Cola 2 × 1,25 L` → **no-match**.
   - `Coca-Cola Zero 330 ml` (pack=null) × `Coca-Cola Zero 12 × 330 ml` → **no-match**.
   - `Coca-Cola Zero 12 × 330 ml` DIA × `Coca-Cola Zero 12 × 330 ml` Mercadona → **match**.
   - Regressão S252: Mercadona pkg=3.96L (pack=null) × DIA `12 × 330 ml` → **no-match** (pré-S255 matched pela simetria removida).
3. **Multipack × multipack** permanece permitido quando `packCount` E `packageSize` explícitos nos dois lados, com igualdade literal.

## Implementação

`scripts/lib/brand-normalize.mjs::sizeMatchEff` após ADR 0058:

```js
export function sizeMatchEff(a, b) {
  const sa = effectiveSize(a.name, a.packageSize, a.packageUnit);
  const sb = effectiveSize(b.name, b.packageSize, b.packageUnit);
  if (!sa || !sb) return false;
  if (sa.unit !== sb.unit) return false;
  return sa.value === sb.value && sa.pack === sb.pack;
}
```

Removidas as linhas S248c:
```js
if (sa.pack === 1 && sb.pack > 1 && sa.value === sb.value * sb.pack) return true;
if (sb.pack === 1 && sa.pack > 1 && sb.value === sa.value * sa.pack) return true;
```

## Consequências

### Positivas

- `match-cluster` dry-run futuro **não** propõe os 13 pares pack×unidade desfeitos pelo Boss.
- Recall cross-super onde ambos os supers vendem o produto em pack (ex: água 6×1,5 L) permanece OK porque `packCount`/`packageSize` explícitos nos dois lados.
- Comportamento alinhado com `Product.external_id` S252 (ADR 0056): cada SKU ganha identidade própria; pack e avulso sempre terão `externalId` distinto no mesmo supermercado.

### Negativas

- Recall cross-super onde um supermercado vende SÓ avulso e outro SÓ em pack fica reduzido (comportamento correto pela regra user). Produtos que se beneficiavam da simetria terão clusters menores no catálogo "mismo producto".
- Mercadona, que grava volume total no `packageSize` sem `packCount` (ex: `3.96L` pra pack 12×330ml), fica isolado nos clusters cross-super até o adapter passar a extrair `packCount`. Nit P3 de follow-up em S256.

### Mitigações

- Equivalente piloto (ADR 0046 + 0052) continua agrupando por `typeKey + sizeCanon` cross-marca, não afetado por esta mudança.
- S252 cleanup aplicado em prod já desfez os 13 pares problemáticos (PITR 14:38:55Z); sem religação após merge.
- Observação Mercadona `packCount`: Nit P3 S256 propõe parser extrair `pack_size` do `price_instructions.pack_size` (API tienda.mercadona.es) quando `is_pack=true`.

## Definition of Done

- **G**: fixture Coca-Cola 2,5 L × 2×1,25 L, **W**: `sizeMatchEff(a, b)`, **T**: `false`.
- **G**: fixture Coca-Cola Zero 330 ml × 12×330 ml, **W**: `sizeMatchEff(a, b)`, **T**: `false`.
- **G**: fixture Coca-Cola Zero 12×330 ml DIA × Mercadona (ambos packs explícitos), **W**: `sizeMatchEff(a, b)`, **T**: `true`.
- **G**: iPhone WebKit `/produto/:id` Coca-Cola Zero lata 330 ml, **W**: seção equivalente, **T**: só 330 ml OU 2 L avulsos, nunca pack 12×330.
- **G**: iPhone WebKit `/produto/:id` pack Coca-Cola Zero 12×330 ml DIA, **W**: seção "mismo producto", **T**: sem selo cross-super (Mercadona não tem 12×330 explícito).

## Links

- ADR 0051 (S248c) — match-cluster recall fixes (superseded).
- ADR 0056 (S252) — product identity por `(supermarket, externalId)`.
- Memory `project-sprint-252-mercadona-price-bug` (PITR 14:38:55Z).
- Memory `project-sprint-248c-match-cluster-fixes`.
