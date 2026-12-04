# ADR 0086 — S272 (C6): picker infinite scroll + autoCapitalize='sentences'

## Status
Aceito — 2026-12-04

## Contexto

User no roteiro MVP: picker `/minha-lista/:id` ao buscar "coca" mostrava 15 resultados e parava. O catálogo tem mais produtos com "coca" (Coca-Cola variants, galletas de coca, etc). Além disso, os três search inputs do app (home `SearchBar`, picker `AddProductModal`, compare `CompareAddSheet`) estavam com `autoCapitalize="none"` desde S227 #7. O comentário dizia que o iOS auto-capitalizava e quebrava ILIKE case-sensitive; mas o backend usa ILIKE case-insensitive, então nenhuma consequência real. O efeito colateral é teclado iOS/Android desalinhado do resto do sistema (nome próprio minúsculo).

## Decisão

### 1. Picker usa `useProductsInfinite`

`AddProductModal` passa de `useProducts({ limit: 15 })` pra `useProductsInfinite({ limit: 20 })`. Lista rolável monta um sentinel `<li ref={sentinelRef} />` no final; `IntersectionObserver` com `rootMargin: "120px"` dispara `fetchNextPage()` quando o user se aproxima do fim. Loader inline aparece durante o fetch. `useProductsInfinite` já existia desde S76 (P5) pra Home; zero código novo no hook.

### 2. `autoCapitalize="sentences"` nos três inputs

- `AddProductModal`
- `SearchBar` (home + global)
- `CompareAddSheet`

Comentário atualizado nos três: backend é ILIKE case-insensitive, autoCapitalize muda só o que o user vê no teclado. `autoCorrect="off"` e `spellCheck={false}` ficam pra preservar typos intencionais (teste fuzzy fallback usa "lecge" → "leche").

## Consequências

- Picker carrega 20 × N páginas conforme o user rola. Memória cliente cresce com o scroll — aceitável, lista é modal e descarta no close.
- Backend request count cresce proporcional à profundidade da busca. O cap existente (`PaginationDto.limit <= 100`) e o rate-limit do controller (`default: 20/60s`) bloqueiam abuso.
- Keyboard natural em iOS/Android. "Coca" aparece com `C` maiúsculo (visualmente consistente com produto.name do catálogo). ILIKE mapeia ambas as formas pro mesmo set.

## Rollback

Reverter o commit. Picker volta a `useProducts({ limit: 15 })`; inputs voltam a `autoCapitalize="none"`.
