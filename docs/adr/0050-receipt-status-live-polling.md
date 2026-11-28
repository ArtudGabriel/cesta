# ADR 0050 — Receipt status live refresh via React Query polling (S247)

- **Data:** 2026-11-28
- **Sprint:** S247 (QA audit prod · #16 reproduzido P1 iPhone WebKit)
- **Status:** Aceito
- **Relaciona:** S240 (#14 OCR Mercadona lento · worker singleton + resize)

## Contexto

QA empírico 2026-11-28 iPhone WebKit em `cesta-web.vercel.app`:

1. Upload de nota Froiz 1,2 MB jpeg em `/gastos`.
2. Redirect para `/gastos/<receiptId>`.
3. Página mostra spinner "Processando OCR…" por 3–6 min sem nunca atualizar;
   só reload manual traz o estado.
4. Pós-reload: form parcial — supermarket `slug='froiz'` detectado, mas
   total vazio, data vazia, **0 produtos**.

Causa raiz #1 (status refresh ausente): `src/app/[locale]/gastos/[id]/page.tsx`
é um RSC que chama `fetchReceiptSSR(id)` e passa um `Receipt` estático pro
`<ReceiptDetailBody>`. O hook `useReceipt(id)` tem `refetchInterval` para 3 s
enquanto status for `pending|processing`, mas **o hook nunca era montado**
— o body consumia a prop SSR sem React Query. Qualquer caminho de live
state estava morto.

Causa raiz #2 (OCR extraction frágil): o parser ignorava variações reais
observadas em prod — "TOTAL A PAGAR" (Froiz), "IMPORTE TOTAL" (Alcampo),
confusables Tesseract (`T0TAL`, `TGTAL`), ponto de fim em preços
(`"1,99 €."`), e o próprio detector de DIA tinha regex quebrada
(`/\bdia %?\b/i` não casa em `"DIA %\n"` porque `\b` após `%` falha quando
o próximo char é `\n`, ambos non-word).

## Alternativas consideradas (refresh)

1. **Polling 3 s via React Query** ← **escolhido**
   - Prós: zero infraestrutura nova, hook já existia com `refetchInterval`
     condicional, para automaticamente quando status é `ready|failed`,
     funciona em iPhone WebKit sem corner cases ITP/proxy.
   - Contras: janela de latência até 3 s para o cliente ver a mudança;
     sobrecarga de ~N fetches × 3 s por aba aberta (negligível pro MVP).
2. **SSE (`EventSource`) com endpoint `/receipts/:id/events`**
   - Prós: push real-time; alinha com CLAUDE.md "sem polling se event-driven
     existe".
   - Contras: Nest SSE precisa publisher (Redis Pub/Sub ou similar) acoplado
     ao BullMQ job completion; iPhone WebKit tem gotchas de cache/proxy;
     complexidade desproporcional para um bug fix P1; cold-start Render free
     pode derrubar conexões SSE longas. Fica como ADR separado (reavaliar
     quando `cesta-api` escalar >1 processor instance e `cesta-web` tiver
     dashboards tempo real).
3. **BroadcastChannel/WebSocket**
   - Mesmos contras do SSE + API cliente mais complexa. Rejeitado.

**Decisão**: polling 3 s via React Query, com SSE documentado como follow-up.
O hook `useReceipt` ganha suporte a `initialData` para hidratar do SSR sem
flash; `ReceiptDetailBody` deixa de consumir a prop estática e vive do hook.

## Mudanças

- `cesta-web/src/features/expenses/hooks/use-expenses.ts` — `useReceipt(id, { initialData })` opcional + `initialDataUpdatedAt=0` pra forçar primeira revalidação imediata.
- `cesta-web/src/features/expenses/components/receipt-detail-body.tsx` — vive do hook, mantém a prop SSR como `initialData`. Novo branch de UI quando `status==='ready'` + `total==null` + `items.length===0` (extraction incomplete) — convida preenchimento manual em vez de mostrar form vazio.
- `cesta-web/src/i18n/messages/{es,pt-BR}.json` — novas chaves `expenses.detail.extractionIncompleteTitle/Body`.
- `cesta-api/src/modules/receipts/receipt-parser.ts` — regex refinadas:
  - DIA: `/^\s*dia\b/im` ancora linha (regex antiga `\bdia %?\b` falhava em `DIA %\n`).
  - TOTAL: aceita `T0TAL` / `TGTAL` / `TOTAI` / `IMPORTE TOTAL` e exclui `TOTALIDAD` (subtotal de IVA) via negative lookahead.
  - DATE: aceita `.` como separador (`24.11.2026`). Mantém apenas `/-.` — `\s` seria tentador para "24 11 2026" mas cruzaria newline (`35\n24` matchava como `35-24-X`).
  - PRICE_END: tolera trailing `€`/`eur` + pontuação curta (`"1,99 €."`).
- `cesta-api/src/modules/receipts/receipt-parser.spec.ts` — novo arquivo, 7 testes cobrindo Mercadona canônico, Froiz "TOTAL A PAGAR", OCR confusable `T0TAL`, Alcampo `IMPORTE TOTAL`, TOTALIDAD não vira total, price-end com ponto, nota sem dados.

## Consequências

Positivas:
- Status page auto-atualiza em prod sem reload manual.
- Froiz/DIA/Mercadona/Alcampo total e data agora extraídos quando OCR identifica os tokens padrão.
- Estado "extraction incomplete" dá feedback honesto em vez de form vazio.

Negativas / gaps conhecidos:
- Polling 3 s em vez de push real — aceito pro MVP; documentado follow-up.
- Items extraction permanece frágil (parser heurístico por regra de preço-fim); DoD atual é "≥Total OR Data em 3 notas", items fica em sprint seguinte.
- Fixtures sintéticas: testes cobrem os padrões conhecidos mas não todo OCR real de Froiz. Boss/QA reavaliam pós-merge com 3 uploads reais (Mercadona + DIA + Froiz).

## DoD

- [x] Specs parser 7/7 pass + receipts suite 38/38 pass (nenhum regressão).
- [x] Specs web vitest `features/expenses` 27/27 pass.
- [ ] QA prod iPhone WebKit: upload Froiz → status auto-atualiza (sem reload) → OCR detecta ao menos Total OR Data.
- [ ] QA prod iPhone WebKit: upload Mercadona → mesmo.
- [ ] QA prod iPhone WebKit: upload DIA → mesmo.

## Rollback

Reverter o commit S247 deixa o pipeline funcional com o comportamento prévio
(status estático SSR, parser menos tolerante). Nenhuma mudança de schema,
nenhum dado persistido muda.
