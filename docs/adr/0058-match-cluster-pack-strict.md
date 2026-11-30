# ADR 0058 — Match-cluster: pack só casa com pack de mesma contagem e tamanho

**Sprint**: 255
**Data**: 2026-11-30
**Branch**: `fix/s255-match-cluster-pack-strict` (a abrir)
**Status**: Proposto

## Contexto

S248c (ADR 0051) subiu `sizeMatchEff` simétrico: lado unidade sem
`packCount` era inferido via `multipackEq = volumeTotal ÷ packSize`.
O objetivo era recall de marca nacional cross-super, mas a inferência
derruba a precisão em família Coca-Cola / cerveja / água: uma lata
avulsa 330 ml e um pack 12×330 ml acabam equivalentes porque o
volume total casa com um múltiplo.

Boss executou S252 relink em prod 2026-11-30T14:38:55Z (PITR):
match-cluster aplicou 46 links, Boss desfez 13 pares pack×unidade
(regra definida pelo user: "lata avulsa nunca casa com pack") + 1
cluster "Peques 3 1L" com/sem cereais. Total final: 45 links de
mesmo produto. Sem fix, o próximo run de match-cluster religa.

## Decisão

1. **Desligar `sizeMatchEff` simétrico** quando **apenas um** lado
   tem contagem `N x` (packCount). Pack passa a casar **só com
   pack** de mesma contagem **e** mesmo tamanho unitário. Unidade
   casa com unidade de mesmo tamanho.

2. **Fixture obrigatória** (teste unitário):
   - `Refresco Coca-Cola 2,5 L` (pack=null) × `Coca-Cola 2 × 1,25 L`
     (pack=2, size=1.25L) → **no-match**.
   - `Coca-Cola Zero 330 ml` (pack=null) × `Coca-Cola Zero 12 × 330 ml`
     (pack=12, size=330ml) → **no-match**.
   - `Coca-Cola Zero 12 × 330 ml` DIA × `Coca-Cola Zero 12 × 330 ml`
     Mercadona → **match** (quando outras features de brand/title
     bater).

3. **Multipack × multipack permanece permitido** mesmo quando o
   nome só traz o volume total, **desde que** `packCount` e
   `packageSize` estejam explícitos nos dois lados.

## Consequências

- `match-cluster` dry-run futuro **não** vai propor os 13 pares
  desfeitos pelo Boss.
- Recall cross-super de produtos vendidos sempre como pack (ex:
  água 6×1,5 L em todos os supers) permanece OK.
- Recall cross-super onde um super vende só avulso e outro só em
  pack fica reduzido, mas é o comportamento correto pela regra do
  user.

## Definition of Done

- **G**: dado dry-run com fixture Coca-Cola 2,5 L × 2×1,25 L,
  **W**: `match-cluster` avalia, **T**: no-match registrado.
- **G**: dado dry-run com Coca-Cola Zero 12×330 ml em dois supers,
  **W**: `match-cluster` avalia, **T**: match registrado.
- **G**: iPhone, página `/produto/:id` da Coca-Cola Zero lata 330 ml,
  **W**: seção equivalente, **T**: só aparecem tamanhos equivalentes
  (330 ml avulso ou 2 L avulso), nunca pack 12×330.
- **G**: iPhone, página `/produto/:id` da Coca-Cola Zero pack
  12×330 ml DIA, **W**: seção "mesmo produto", **T**: não aparece
  selo de mesmo produto cross-super (Mercadona não tem 12×330).

## Links

- ADR 0051 — Match-cluster recall fixes S248c
- Memory `project-sprint-248c-match-cluster-fixes`
- S252 relink 2026-11-30 (PITR 14:38:55Z)
