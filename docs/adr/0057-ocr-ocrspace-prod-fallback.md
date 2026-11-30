# ADR 0057 — OCR.space como fallback em prod via gatilho de validação

**Sprint**: 254
**Data**: 2026-11-30
**Branch**: `feat/s254-ocr-ocrspace-prod` (a abrir)
**Status**: Proposto

## Contexto

S250 (`#239`, ADR 0053) subiu harness de benchmark do Tesseract contra
8 tickets reais (`test-fixtures/ocr/`: 3 Mercadona + 4 Froiz + 1
Carrefour). Resultado 2026-11-30 (PR #240): Tesseract parser **0% de
total certo** em todos os 4 combos (aggressive × psm 4/6). Fix de
parser S250b A (fallback para linhas de pagamento TARJETA /
Tarjetas: / Importe: / Efectivo, excluindo SUBTOTAL/BASE/CUOTA)
elevou o resultado agregado (união oráculo) para ~88% do gabarito.

A ressalva do Boss: em prod **não há gabarito**. "União oráculo" só
existe no benchmark. Precisamos um gatilho **objetivo** que o backend
possa avaliar sem saber o total correto.

S250b B: user autorizou OCR.space como provedor pago externo em prod
(decisão 2026-11-30, chave em env Render), com consentimento no
cadastro e no scan + política de privacidade atualizada. Alternativa
PaddleOCR self-host descartada (custo infra + manutenção).

## Benchmark honesto (PR #240 gatilho real)

- **6/8 total certo = 75%** no conjunto completo.
- **6/7 (86%)** desconsiderando ticket 5 (borda cortada na foto,
  limitação física da imagem).
- Ticket 4 Mercadona longo (55,40): nit diferido, não bloqueia.
- N=8 é pequeno; a verdade estatística virá da instrumentação prod.

## Decisão

1. **OcrService Tesseract-first.** O Tesseract roda localmente no
   worker `receipts`. Parser S250b A continua sendo a primeira fonte
   de verdade.

2. **Gatilho REAL de fallback OCR.space** (não "união oráculo"):
   dispara **quando qualquer uma** das três checagens falha:
   - (a) parser não acha `total`
   - (b) `total` não bate com a soma dos `items`: só avalia com
     **≥ 3 itens lidos** e dispara só se a diferença for **> 10%**
   - (c) `total` não bate com a linha de pagamento detectada
     (TARJETA / Importe / Tarjetas / Efectivo)

3. **Reconciliação Tesseract × OCR.space.** Se ambos retornam
   resultado, fica aquele que **passa** nas três checagens. Se
   nenhum passa, o resultado com menor erro contra linha de
   pagamento é usado e o ticket é marcado `needs_review`.

4. **Credencial.** `OCRSPACE_API_KEY` apenas em env var no Render
   (nunca no repo, nunca em log, nunca em PR). Fallback adicional
   para Tesseract se a API falha ou estoura cota.

5. **Payload mínimo.** Só a imagem do ticket. **Não envia**
   `userId`, `email`, metadados de conta.

6. **Instrumentação prod (sem PII).** Cada ticket processado grava:
   - `ocrProvider`: `tesseract` | `ocrspace` | `both`
   - `fallbackReason`: `total_missing` | `items_ne` | `payment_ne`
     | `none`
   - `userCorrectedTotal`: bool (user editou o total depois?)
   - `userCorrectedDate`: bool
   - Nenhum campo com imagem, rawText, userId ou email. Apenas
     flags agregáveis para medir precisão real com N grande.

7. **Consentimento + privacidade.**
   - Texto curto no cadastro ("ao usar o escaneamento de tickets,
     a foto é enviada para um serviço externo de leitura de texto"),
     es + pt-BR.
   - Aviso idêntico na tela de scan antes do upload.
   - Política de privacidade lista OCR.space como encarregado de
     tratamento, finalidade "leitura do ticket".
   - `data-sentry-mask` em todos os campos sensíveis (`total`,
     `date`, `items`, nome de supermercado se associado ao usuário).

## Consequências

- Precisão do OCR em prod sobe para o patamar do benchmark #240
  (número final a confirmar com gatilho real nos 8).
- Custo variável OCR.space (free tier 500 chamadas/dia, planos pagos
  a partir de \$30/mês). A regra do gatilho mantém o Tesseract como
  primeiro passo, reduzindo chamadas.
- GDPR: dependência de 3º país (OCR.space hospedada fora da UE
  conforme TOS deles) exige o aviso + encarregado de tratamento na
  política.

## Definition of Done

- **G**: dado upload de ticket onde Tesseract falha nas 3
  checagens, **W**: OcrService dispara OCR.space, **T**: resultado
  final passa nas checagens ou é marcado `needs_review`.
- **G**: dado cadastro, **W**: usuário vê aviso + confirma consent,
  **T**: flag `ocrConsentGrantedAt` gravada; recusa bloqueia upload.
- **G**: dado payload de upload, **W**: outbound para OCR.space,
  **T**: body contém apenas a imagem (nenhum header/payload com
  userId/email, verificado em teste de unidade).
- **G**: benchmark re-rodado nos 8 com gatilho real, **W**:
  cálculo, **T**: ≥ 6/7 total certo descontando foto cortada
  (resultado atual PR #240).
- **G**: upload em prod, **W**: worker termina, **T**: tabela
  `Receipt` (ou tabela auxiliar) tem `ocrProvider`,
  `fallbackReason`, `userCorrectedTotal`, `userCorrectedDate`
  preenchidos, sem nenhum campo com PII.

## Links

- PR #239, #240
- ADR 0053 — OCR preprocess + benchmark
- Memory `project-sprint-254-ocr-ocrspace-prod`
