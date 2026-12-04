# ADR 0085 — S272 (C9): intercalar mercados nos resultados de busca

## Status
Aceito — 2026-12-04

## Contexto

User reportou no roteiro MVP: buscar "leche" em `/` retornava só Mercadona + DIA nas primeiras páginas, Lidl/Aldi/Eroski/Froiz sumiam. Explicação:

1. `ProductsService.findManyWithPostProcess` oversampleia (cap 20000) via `findMany` do repo.
2. Quando `search` presente, aplica `applySearchRanking` (scorePhraseMatch tiers S237).
3. Dentro do mesmo tier, tiebreak é `cheapestPrice` ASC.
4. DIA e Mercadona têm preço médio menor em várias categorias → copam as primeiras posições.
5. Lidl/Aldi/Eroski/Froiz existem no resultset, mas ficam ranked atrás porque preço > mediana.

Nesse estado, o valor do app (comparação cross-super) fica invisível no fluxo mais comum do user.

## Decisão

Novo util `interleave-by-market.ts` que faz round-robin estável pelo `cheapestSupermarketSlug` depois do ranking + preço ordenar. Pseudo-código:

```
queues = Map<slug, Product[]>  // ordem de inserção preservada
nulls  = Product[]             // sem cheapest slug

while queues têm algo:
  for slug in insertionOrder:
    out.push(queues[slug].shift())
```

- Preserva tier de ranking: o *melhor* match de cada mercado sai primeiro na rodada 1, segundo na rodada 2, etc.
- Mantém preço como tiebreak secundário dentro do mesmo mercado (o input já vem ordenado).
- Produtos com `cheapestSupermarketSlug === null` (sem oferta ativa) caem no fim.
- Com um só mercado presente, no-op.

Aplicado em dois pontos:
- `findManyWithPostProcess`: após `applySearchRanking`, antes do slice.
- `fuzzyFallback`: oversample 5× o limit (até 100), interleave, então slice. Antes retornava `rows.slice(0, limit)` enviesado pelo ranking pg_trgm.

## Alternativas rejeitadas

- **Bonificar supers menos representados no scorePhraseMatch**: muda a semântica de "relevância" pra "diversidade escondida". Difícil de auditar.
- **Group-by + top-k por mercado**: produz blocos agrupados por super, não resolve diversidade nas primeiras linhas.
- **Shuffle aleatório estratificado**: perde reprodutibilidade; não dá pra testar.

## Consequências

- `/products?search=leche` agora alterna Mercadona → DIA → Lidl → Aldi → Eroski → Froiz → Mercadona → … (ordem de inserção = ordem de aparição no resultset ranked).
- `/products/search` (picker autocomplete) não muda nesta sprint — endpoint distinto, cap 10, trabalho futuro (S272b se necessário).
- Métrica de teste: `GET /products?search=leche&limit=30` deve conter ≥ 1 produto de cada mercado com stock disponível em ≥ 1 produto do resultset oversampled.

## Rollback

Remover a chamada `interleaveByMarket(mapped)` e o import. Comportamento volta ao pré-S272.
