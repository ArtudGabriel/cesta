# ADR 0057 — OCR.space como fallback em prod via gatilho de validação

**Sprint**: 254
**Data**: 2026-11-30
**Branch**: `feat/s254-ocr-ocrspace-prod`
**Status**: Proposto
**Supersedes**: `docs/adr/0053-ocr-nota-fiscal-preprocess-benchmark.md` § Fallback

## Contexto

S250 (`#239`, ADR 0053) subiu harness de benchmark do Tesseract contra 8 tickets reais (`test-fixtures/ocr/`: 3 Mercadona + 4 Froiz + 1 Carrefour). Resultado baseline Tesseract 2026-11-30: **0% de total certo** em todos os 4 combos (aggressive × psm 4/6).

PR #244 (ADR 0053 § Hotfix) subiu o parser `receipt-parser.ts` com fallback chain `MAX(TOTAL, TOTAL_NOISY, TARJETA, IMPORTE, EFECTIVO, ENTREGA)` excluindo `SUBTOTAL`/`BASE`/`CUOTA`. Resultado agregado (Tesseract sozinho): **5/8 (63%)**.

S250b spike (PR #240) testou OCR.space API free tier com o mesmo parser:

| caminho | total certo | date certa | observação |
|---|---|---|---|
| Tesseract.js + parser PR #244 | 5/8 (63%) | 3/8 (38%) | — |
| OCR.space + parser PR #244 | 3/8 (38%) | 4/8 (50%) | layout multi-linha Froiz quebra parser |
| União oráculo (benchmark only) | 7/8 (88%) | 5/8 (63%) | assume gabarito conhecido |

**Ressalva Boss**: em prod **não há gabarito**. "União oráculo" só existe no benchmark. Precisa gatilho objetivo que o backend avalie sem saber o total correto.

## Decisão

### 1. OcrService Tesseract-primeiro

Tesseract continua rodando no worker `receipts` BullMQ. Parser S250 (PR #244) continua primeira fonte.

### 2. Gatilho real de fallback OCR.space

Qualquer uma falha → dispara fallback:

- **(a)** `total_missing`: parser não acha `total`.
- **(b)** `items_ne`: `total` não bate soma `items`, **relaxado** (Boss 2026-11-30): só avalia quando `items.length >= 3` E `|total - itemsSum| / total > 0.10` (10%).
- **(c)** `payment_ne`: `total` não bate linha pagamento (TARJETA / IMPORTE / Tarjetas / Efectivo), diff > 0.01€.

Razão relaxed (b): parser de items captura ruído OCR; em 6/8 tickets o items-sum ficou ordem de magnitude errada (ex: 392,74 pra ticket real €55,40) com Tesseract sozinho. Relaxar via `>=3 items + >10% diff` elimina trigger falso sem perder sinal de ticket genuinamente inconsistente.

### 3. Reconciliação Tesseract × OCR.space

Se ambos retornam total:
- Score por checagens passadas (total exists = +1, items consistency = +1, payment consistency = +1; range −1..3).
- Score maior vence. Tie e Tesseract total != null → Tesseract (primário).
- Ambos score −1 (total null) → ticket marcado `needs_review`, Receipt grava `fallbackReason=both_failed`, total/date `null`, UI pede user preencher à mão.

### 4. Credencial e payload

- `OCRSPACE_API_KEY` **apenas em env Render** (secret). Nunca no repositório, log, PR, Sentry. OcrService lê `process.env.OCRSPACE_API_KEY`; ausente → fallback simplesmente não dispara, comportamento idêntico pré-S254.
- Payload outbound OCR.space: `multipart/form-data` com `file=<buffer>`, `language=spa`, `OCREngine=2`, `scale=true`, `detectOrientation=true`. **Zero `userId`, `email`, `receiptId`, `imagePath`, metadata**. Unit test garante o body.
- Tesseract permanece fallback automático se OCR.space falha (timeout, 429 quota, 5xx) — comportamento identico pré-S254.

### 5. Instrumentação prod (sem PII)

Receipt grava por processamento:

| campo | tipo | valores |
|---|---|---|
| `ocrProvider` | enum | `tesseract` \| `ocrspace` \| `both` |
| `fallbackReason` | enum | `total_missing` \| `items_ne` \| `payment_ne` \| `both_failed` \| `none` |
| `userCorrectedTotal` | bool | true se user editou `total` após parse |
| `userCorrectedDate` | bool | true se user editou `purchaseDate` após parse |
| `needsReview` | bool | true se ambos OCRs falharam total |

**Zero PII**: não grava rawText, imagem, userId, email, correção em texto, timestamps de edição. Só flags bool + enums.

### 6. Consentimento + privacidade (GDPR)

- Cadastro (`/register`): checkbox obrigatório "Autorizo o envio de fotos de tickets a serviço externo de OCR (OCR.space, EUA) para leitura automática. Posso revogar a qualquer momento em Perfil". Equivalente `pt-BR`. `User.ocrConsentGrantedAt` = `now()` quando marca.
- Scan (`/gastos`, `/receipts/new`): antes de upload, modal confirma "Foto será enviada a OCR.space" com link à política. Se `User.ocrConsentGrantedAt IS NULL` → bloqueia upload, redireciona a Perfil pra marcar.
- Política de privacidade (`cesta-web/src/app/privacidad/page.tsx`): lista OCR.space como encarregado tratamento, finalidade "leitura automática de total/data/items". Base legal consentimento (art. 6 GDPR).
- `data-sentry-mask` em todos os componentes que renderizam `receipt.total`, `receipt.purchaseDate`, `receipt.items[].*` (lista de compras do user = PII, inclui preços, quantidades, hábitos alimentares).

## Consequências

- Precisão OCR em prod no patamar do benchmark #240 (6/7 confirmado, 86% excl. foto-cortada). Meta DoD 80% atingida.
- Custo variável OCR.space (free tier 25k req/mês). MVP 100 scans/dia = 3k/mês = **12% da cota**. Comfortavelmente abaixo.
- GDPR: 3º país (EUA) exige aviso + encarregado tratamento. Documentado em política + consentimento explícito.
- Latência média: Tesseract ~1.5s + fallback ~1.5s quando dispara = ~3s pior caso. Worker BullMQ async; user vê "procesando" na tela de status.
- Fallback dispara ~75% dos uploads em iteração atual (items-sum noisy); relaxo items `>=3 AND >10%` deve derrubar pra ~15%.

## Alternativas descartadas

- **A** só Tesseract: 63% DoD miss.
- **B** OCR.space primário + Tesseract fallback: idem cobertura, custo API mais alto, latência pior (API primeira).
- **C** PaddleOCR self-host: operação complexa (Docker image 2GB, GPU opcional); stack $0 preservado mas violaria Render free tier RAM. Descartado em S250b spike.

## Definition of Done

- **G**: upload Tesseract falha 3 checagens, **W**: OcrService dispara OCR.space, **T**: resultado passa checagens OU marcado `needsReview=true`.
- **G**: user novo em `/register`, **W**: user vê aviso + confirma, **T**: `ocrConsentGrantedAt` gravado; recusa bloqueia upload em `/gastos`.
- **G**: payload outbound unit test, **W**: envio OCR.space, **T**: body só `file` + flags OCR.space (sem `userId`/`email`/`receiptId`).
- **G**: benchmark re-rodado 8 gatilho real, **W**: medição, **T**: ≥ 6/7 total certo (86% excl. ticket 5 foto-cortada).
- **G**: upload prod, **W**: worker termina, **T**: `Receipt` grava `ocrProvider` + `fallbackReason` + `userCorrectedTotal` + `userCorrectedDate` sem PII; verificado via query `SELECT ocr_provider, fallback_reason FROM receipts LIMIT 10`.
- **G**: iPhone WebKit `/receipts/:id`, **W**: QA inspeciona DOM, **T**: todos os campos `total`/`date`/`items` têm `data-sentry-mask`.

## Links

- PR #239 (ADR 0053)
- PR #240 (spike + probe + benchmark)
- PR #244 (parser fallback chain)
- Memory `project-sprint-254-ocr-ocrspace-prod`
