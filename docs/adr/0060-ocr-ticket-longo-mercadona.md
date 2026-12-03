# ADR 0060 — OCR ticket longo Mercadona: crop top/bottom + OCR.space isTable

**Status**: Proposto (spike)
**Data**: 2026-12-03
**Sprint**: S250c
**Autor**: Dev (Cesta banda)

## Contexto

Benchmark PR #240 (ADR 0053) + fallback OCR.space PR #245 (ADR 0057)
alcançaram 6/7 total certo no conjunto `test-fixtures/ocr/*.jpeg`
(desc o ticket 5 com foto cortada). O 1 ticket restante não extraído
é o **Mercadona 55,40€ (22 itens · ticket longo)** — `WhatsApp Image
2026-11-29 at 16.00.07 (3).jpeg`. Nem Tesseract nem OCR.space pegaram
o total em nenhum combo testado.

Boss (2026-12-03): aceitar como nit diferido → S250c trata como
edge-case isolado · spike-first · depende do laudo QA gate 4 S254 em
produção antes de qualquer `--apply`.

## Hipóteses sobre o 55,40€

1. **Volume de ruído**: ticket longo tem muito texto fora do corpo útil
   (cabeçalho loja + rodapé publicidade / devolução 30 dias / CIF /
   códigos de barra). Quando o papel enruga nas margens, o contraste cai
   e o OCR confunde glifos do cabeçalho com dígitos.
2. **Layout 2 colunas**: Mercadona imprime itens em `nome | preço`.
   Tesseract PSM 4 (SINGLE_COLUMN) devia ajudar, mas sem layout analyser
   dedicado a linha do `Total` pode estar sendo quebrada em dois
   fragmentos.
3. **Scale**: foto iPhone de 4000px → downscale pra 2000px. Em ticket
   longo, dígitos ficam menores (menos pixels por glifo); pode degradar
   recall no fim do papel.

## Decisão (spike opt-in, prod OFF por default)

### 1. Crop top/bottom configurável via env

Dois envs opt-in no `OcrService`:

| Env | Default | Range | Semântica |
|---|---|---|---|
| `OCR_CROP_HEADER_PCT` | `0` | `0..30` | % da altura descartada no topo |
| `OCR_CROP_FOOTER_PCT` | `0` | `0..30` | % da altura descartada embaixo |

Soma clampada a 50% da altura (piso de 50% preservado). Aplicado
ANTES do downscale pra não amplificar ruído antes de descartá-lo.

Implementação: `cesta-api/src/modules/receipts/ocr-crop.util.ts`
(função pura `applyCrop(pipeline, dims, cfg)` + spec).

### 2. OCR.space `isTable=true` configurável via env

| Env | Default | Semântica |
|---|---|---|
| `OCRSPACE_IS_TABLE` | OFF | Adiciona `isTable=true` ao payload OCR.space |

Ativa o layout analyser tabular do OCR.space OCREngine 2. Expectativa:
melhora recall da linha `TOTAL: 55,40 €` depois de 22 itens em 2
colunas. Zero PII adicional — flag puramente de hint de layout.

### 3. Harness ampliado

`scripts/ocr-benchmark.mjs` ganha:

- `--crop-header=N --crop-footer=N` pra simular o crop do service.
- `--rawtext=<dir>` dump rawText por combo em disco (diagnóstico).

Pipeline do harness espelha o service (crop ANTES do resize).

## Alternativas descartadas

- **Mudar o parser pra tolerar mais ruído**: o problema é recall OCR,
  não parsing — o texto bruto não contém `55,40` reconhecível em nenhum
  combo testado. Ampliar regex do parser só pega ruído adicional sem
  melhorar o ticket-foco.
- **Trocar engine (PaddleOCR / docTR self-host)**: fora do envelope
  stack $0 (ADR 0053 § Fallback). Spike primeiro, trocar depois se o
  crop + isTable não bastarem.
- **AWS Textract / GCP Vision / Azure Form Recognizer**: VETO — stack
  $0 preservado, fora do budget `US$10/serviço` (feedback
  `budget-10usd-per-service`).

## Rollout proposto

1. **Agora (S250c)**: shipp envs OFF default + harness ampliado + specs.
   Prod permanece idêntico. QA roda offline o harness com os combos
   `--crop-header`/`--crop-footer`/`OCRSPACE_IS_TABLE=1` pra achar
   combinação que capture o 55,40.
2. **Pós laudo QA**: se a combinação achada passar o ticket sem
   regredir os outros 6, Boss escolhe apply em prod via env
   (`OCR_CROP_HEADER_PCT` + `OCR_CROP_FOOTER_PCT` + `OCRSPACE_IS_TABLE`).
   Nenhuma mudança de código.
3. **Se não bastar**: escala pra ADR 0053 § Fallback (self-host
   PaddleOCR / docTR) ou nit permanente aceito.

## Custo

Zero fila nova, zero cron novo, zero serviço novo. Chamada OCR.space
continua sendo 1 por upload no fallback (já em prod via S254). Flag
`isTable` não altera cota — mesmo endpoint, mesmo plano free. Dentro
do envelope US$10/mês OCR.space (nunca atingido no volume atual).

## Métricas de validação

- DoD G/W/T (kickoff S250c):
  - G ticket Mercadona 55,40 em `test-fixtures/ocr/`, W benchmark harness
    roda, T total correto extraído em pelo menos UM combo.
  - G benchmark 8 tickets, W cálculo, T ≥ 7/7 total certo.
- Spec unit `ocr-crop.util.spec.ts` + `ocr.service.spec.ts` cobre
  `applyCrop` + envs (header/footer/isTable).

## Referências

- ADR 0053 — OCR nota fiscal preprocess benchmark
- ADR 0057 — OCR.space prod fallback
- Boss direction 2026-12-03 — spike-first, depende laudo QA S254 antes `--apply`
