# OCR test-fixtures (Sprint 250)

Benchmark harness empírico para extração de total/data/itens de notas
fiscais reais via Tesseract.js. Imagens de tickets **não** são commitadas
(risco GDPR/PII) — ficam em disco local do QA e são carregadas pelo
harness `scripts/ocr-benchmark.mjs` ao rodar.

## Layout

```
test-fixtures/ocr/
├── README.md            ← este arquivo (commitado)
├── ground-truth.json    ← gabarito (commitado · preenchido por QA)
├── ground-truth.sample.json  ← exemplo (commitado)
└── *.jpg / *.png        ← tickets reais (GITIGNORED · não commitar)
```

## Formato do gabarito

`ground-truth.json` é array de objetos, um por ticket:

```json
[
  {
    "file": "froiz-2026-11-28.jpg",
    "supermarketSlug": "froiz",
    "purchaseDate": "2026-11-28",
    "total": 42.17,
    "itemsCount": 14,
    "notes": "ticket com desconto no final"
  },
  { ... }
]
```

Campos:

- `file` — nome do arquivo em `test-fixtures/ocr/` (string, obrigatório).
- `supermarketSlug` — `mercadona | carrefour | alcampo | lidl | froiz | dia | aldi` (string | null).
- `purchaseDate` — ISO 8601 `YYYY-MM-DD` (string | null).
- `total` — número, 2 casas decimais (euro). `null` se o ticket não tem.
- `itemsCount` — inteiro, contagem esperada de linhas de item válidas.
- `notes` — string livre, opcional.

## Rodando o benchmark

```bash
node scripts/ocr-benchmark.mjs
```

Pra cada ticket em `ground-truth.json`, o harness roda a combinação
`{ aggressivePreprocess: [false, true] } × { psm: [4, 6] }` (4 combos)
e imprime tabela markdown com `match_total | match_date | items_detected`.

Flags:

- `--filter=froiz` — só tickets cujo filename contém a string.
- `--psm=6` — só PSM específico.
- `--aggressive` — só preprocess aggressive.
- `--out=benchmark.md` — grava relatório no arquivo.

## Ordem sugerida para QA

1. Copiar 3 tickets reais (Froiz · Mercadona · DIA) sem PII visível
   (cortar nome/endereço/cartão se for o caso) para `test-fixtures/ocr/`.
2. Abrir o ticket impresso/scan, preencher 1 entrada em `ground-truth.json`
   com o valor esperado (olhar com os olhos).
3. Rodar `node scripts/ocr-benchmark.mjs` → compartilhar tabela no PR.
4. Boss decide: se DoD ≥80% total certo bate → merge; senão → fallback
   self-host alternativo (PaddleOCR / docTR · ADR 0053 § Fallback).

## Por que não commitar as fotos

- Tickets reais contêm PII/data de compra pessoal.
- GDPR exige minimização de retenção.
- Repositório é privado hoje, mas pode virar público; mantendo imagens
  fora do histórico evita leak retroativo via git log.
