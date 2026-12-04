# ADR 0087 — S273 (D10): equivalente misdirect, filtrar same-product + copy

## Status
Aceito — 2026-12-04

## Contexto

User roteiro MVP 2026-12-04: entrou em `/produto/:id`, clicou no card "Equivalente más barato" e caiu noutro preço do MESMO produto em outro mercado. Não é equivalente — é o mesmo item disponível em supermercado diferente, que já deveria aparecer no bloco "preço por mercado" (onde `prices[]` do `ProductResponseDto` inclui união dos duplicates canônicos desde ADR 0044).

### Como o misdirect acontecia

`ProductsRepository.attachEquivalentMeta` (S245 ADR 0046) carregava todos os membros vivos do grupo `equivalentGroupId` sem distinguir "mesmo produto cross-super" (produto com `canonicalProductId` apontando pro atual, ou os dois pros mesmos pais). Script `scripts/match-equivalent.mjs` promete only-canonical (`WHERE p.canonical_product_id IS NULL`), mas o conservador mandou rever: nada impede que no futuro um apply bata em produto com canonical head, ou que o backend popule meta considerando o próprio canonical pointer do currente.

Resultado observado:
- Produto atual: canonical de um grupo (`canonicalProductId=null`), com membros duplicates cross-super.
- Equivalent group tem outros membros, mas a query trazia também membros que, após o match-cluster, ficariam numa relação canonical com o próprio currente.
- `cheapestEquivalent.productId` apontava pra um membro "same product".
- User clicava no link e caía em `/produto/<duplicate-canonical>`.

Além disso, o copy do bloco só dizia "Equivalente más barato" — ambíguo com "preço noutro mercado".

## Decisão

Duas mudanças.

### 1. Filtro no agregador

`attachEquivalentMeta` agora puxa `canonicalProductId` dos membros e exclui qualquer um que caia em "same product":

```ts
const isSameProduct = (m) => {
  if (m.productId === product.id) return true;             // ele mesmo
  if (m.canonicalProductId === product.id) return true;    // duplicate deste
  if (productCanonical != null && m.productId === productCanonical) return true;
  if (
    productCanonical != null &&
    m.canonicalProductId != null &&
    m.canonicalProductId === productCanonical
  ) return true;                                           // compartilham canônico head
  return false;
};
```

`count` passa a refletir os válidos (`otherCount + 1`) em vez do tamanho inflado do grupo. Produtos com grupo inteiro filtrado (caso-limite) ficam com `count=1` e `cheapest=null` → componente `EquivalentBlock` não renderiza (guarda existente `equivalentCount <= 1`).

### 2. Copy explícito

Nova chave i18n `equivalentBlockSubtitle`:
- `es`: "Otra marca, mismo tipo y tamaño"
- `pt-BR`: "Outra marca, mesmo tipo e tamanho"

Renderizado no `header` do `EquivalentBlock` logo abaixo do título. GDPR: zero PII (texto estático). `data-sentry-unmask` mantido.

## Consequências

- "Mesmo produto cross-super" **sempre** vai pro bloco `prices[]` (preço por mercado); nunca pro equivalente.
- `equivalentCount` fica preciso (sem clones do mesmo canonical inflando).
- Caso onde o grupo inteiro acaba sendo same-product → bloco não renderiza (comportamento desejado; equivalente deixa de existir).
- Query repo ganha 1 campo `canonicalProductId` no select; zero query DB nova.

## Rollback

Reverter o commit. Agregador volta a listar todos os membros vivos; `EquivalentBlock` perde o subtítulo. Zero efeito em dados.
