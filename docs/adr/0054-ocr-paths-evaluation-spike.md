# ADR 0054 — OCR nota fiscal: avaliação de caminhos (spike S250b)

- **Data:** 2026-11-28
- **Sprint:** S250b (Boss escolha B+spike 2026-11-28 pós S250 Tesseract teto 0/4 Froiz)
- **Status:** Proposto · aguardando tabela com mais tickets + decisão Boss
- **Tipo:** **SPIKE DE DECISÃO** — nenhum código de produção incluído. PR aberto pra discussão/review; **NÃO merge direto**.
- **Relaciona:** ADR 0053 (S250 preprocess+benchmark), memory `project-mvp-stack-zero-cost` (VETA AWS/GCP/Azure *pago*), memory `project-sprint-250b-ocr-nits-backlog`.

## Contexto — por que S250b existe

ADR 0053 (S250) adicionou preprocessing aggressive + PSM configurável + benchmark harness. QA rodou o benchmark contra `froiz-2026-11-10.jpg` (ticket Froiz real, 3 items, 11.63€). Resultado empírico (`qa-benchmark-s250.md`):

| aggressive | psm | total certo | date certa | items ±1 |
|------------|-----|-------------|------------|----------|
| false | 4 | 0/1 (0%) | 0/1 (0%) | 1/1 (100%) |
| false | 6 | 0/1 (0%) | 0/1 (0%) | 0/1 (0%) |
| true | 4 | 0/1 (0%) | 0/1 (0%) | 1/1 (100%) |
| true | 6 | 0/1 (0%) | 0/1 (0%) | 0/1 (0%) |

**Tesseract teto: 0/4 total certo + 0/4 date certa**. DoD Boss ≥80 % FALHA em todas as combinações, inclusive com preprocess agressivo + PSM otimizado. Preprocess ajuda itens (+0 → +2) mas não bate o total porque o layout do rodapé Froiz tem glifos pequenos espaçados (TOTAL seguido de valor com separador visual) que Tesseract confunde mesmo com threshold+upscale+contraste.

Boss abriu S250b spike pra comparar 3 caminhos alternativos antes de fechar o fix em prod.

## Caminhos avaliados

### Caminho 1 — Self-host PaddleOCR OU docTR como job sob demanda

**Arquitetura:** sidecar Python exposto como HTTP service local (ou mesmo processo via `python-shell`/subprocess), chamado pelo `ReceiptsProcessor` (BullMQ) apenas **on-receipt-upload trigger** — não roda 24/7. Boot sob demanda, matar após idle (configurável).

**Modelos:**

| Engine | Size docker | Model file | Inferência CPU | Inferência GPU | Accuracy SROIE (paper · **não validado Cesta**) |
|--------|-------------|------------|----------------|----------------|-------------------|
| PaddleOCR mobile (PP-OCRv4) | ~500MB | ~10MB | 2-5 s / ticket | — | 85-93 % total/date |
| PaddleOCR server | ~600MB | ~150MB | 5-15 s | 1-2 s | 90-96 % |
| docTR (db_resnet50+crnn_vgg16) | ~800MB | ~250MB | 10-30 s | 2-4 s | 88-94 % |

> Números SROIE são do paper original dos modelos · receipts en-US + zh-CN. **Não medidos contra tickets Cesta** (es-ES, fotos iPhone usuário). Servem de hipótese inicial, não garantia.

**Restrições Render free tier:**

- Service web atual (cesta-api NestJS) usa ~250-350MB RAM. Limite 512MB. Sobra ~150-250MB pra PaddleOCR processar — **muito apertado**.
- 2º service Python 24/7: free tier dá 750h/mês combinado = **1 service fica**, 2º estoura em ~15 dias.
- Alternativa: rodar PaddleOCR em **processo filho do próprio NestJS**, lifecycle controlado por BullMQ (spawn on demand, kill após idle). RAM pico transitório ~400-600MB — joga fora o cesta-api processo durante o burst.

**Métricas a medir no spike (pré-decisão):**

- [ ] RAM pico (start Node baseline + PaddleOCR spawn) em container Docker local.
- [ ] Cold start (spawn Python + load model) — esperado 3-8 s.
- [ ] Inferência 1 ticket Froiz — esperado 2-5 s PaddleOCR mobile.
- [ ] Inferência batch 3 tickets concorrentes (simula fila BullMQ).
- [ ] Docker image size final (impacta cold start Render deploy).

**Prós:** $0 custo recorrente · accuracy 85-95 % em paper SROIE (**não validado contra tickets Cesta**) · stack preservado (Node app principal).
**Contras:** complexidade Python+Node bridge · risco OOM Render free · deploy image pesada (~500MB+) encarece rebuild time · requires maintenance stack adicional.

### Caminho 2 — API free tier externa

**Candidatas:**

| API | Free tier | Latência | Accuracy receipts (vendor docs · **não validado Cesta**) | Custo pós free | Requer |
|-----|-----------|----------|-------------------|----------------|--------|
| OCR.space | 25 000 req/mês | 1-3 s | 70-85 % (vendor site) | $0.001-0.003/req | conta OCR.space (email), API key |
| Google Cloud Vision | 1 000 req/mês | 500 ms-1.5 s | 93-97 % (vendor docs `DOCUMENT_TEXT_DETECTION`) | $1.50/1k req | conta GCP + billing cadastrado |
| Mindee Receipts API | 250 req/mês | 1-2 s | 95 %+ (vendor docs receipt-specific) | $0.10/req | conta Mindee + API key |
| Azure Form Recognizer | 500 páginas/mês | 1-2 s | 95 %+ (vendor docs prebuilt-receipt) | $0.50/1k | conta Azure + billing |

**Status memory VETO:**

> Memory `project-mvp-stack-zero-cost`: "VETO upgrade novo sem user aprovar; Carrefour/Alcampo pós-MVP". AWS Textract / GCP Vision / Azure *em modo pago* bloqueados por essa regra. Modo free tier precisa Boss escalar pro user decidir se aceita cadastrar billing (GCP exige cartão mesmo pra free tier).

**OCR.space** é a única candidata que **não exige billing cadastrado** — signup só com email + API key grátis. 25k req/mês > uploads esperados do MVP (<1k/mês). **A acurácia só será conhecida depois que o spike rodar** `scripts/ocr-spike-ocrspace.mjs` com API key real contra tickets Cesta — o 70-85 % do vendor é ponto de partida, não garantia.

**Métricas a medir:**

- [ ] POST request Froiz 1.2MB → tempo total + raw text extraído.
- [ ] parseReceipt(raw) → total/date/items match ground-truth.
- [ ] Mesma bateria 5-10 tickets (Froiz + Mercadona + DIA) quando disponível.

**Prós:** zero infra nova · latência boa · accuracy citada alta em docs vendor (Vision/Mindee) · **a verificar empiricamente contra tickets Cesta no spike**.
**Contras:** depende user criar conta externa · VETO parcial memory · risco fornecedor sunset free tier · PII sai do controle Cesta (privacidade: OCR.space afirma zero retention em paid plan; free tier incerto).

### Caminho 3 — Tesseract crop região de interesse por layout de mercado

**Arquitetura:** zero stack change. Antes de rodar Tesseract, usar sharp pra cropar apenas a região do TOTAL baseado no layout conhecido do mercado (`SUPERMARKET_KEYWORDS` já detecta mercado via header). Tesseract roda **só na região recortada** — menos ruído, texto maior, menor chance de erro.

**Heurística por mercado (observado em tickets reais):**

| Mercado | Região TOTAL | Região DATA |
|---------|--------------|-------------|
| Froiz | últimas 20 % da altura, 60-100 % da largura (rodapé direita) | topo 15 %, após nome loja |
| Mercadona | últimas 15 % altura, full width (linha "TOTAL ... €" centralizada) | topo 20 %, após "N° OPERACIÓN" |
| DIA | últimas 18 % altura, 55-100 % largura | topo 10 %, entre nome loja e primeiro item |
| default | últimas 25 %, full width | topo 20 %, full width |

**Pipeline:**

1. Run Tesseract na imagem inteira → obtém `supermarketSlug` (já funciona 100 %).
2. Lookup região TOTAL + região DATA por slug (fallback `default`).
3. sharp crop(x, y, w, h) + aggressive preprocess + resize 2x pra region (texto maior, ainda menor que imagem full).
4. Tesseract run na região → parseia só esse trecho pra total/date.
5. Items: continua parse full-image (nomes de item variam em posição; só total/date são fixos).

**Métricas a medir (prototipável em scripts/):**

- [ ] Accuracy total/date no mesmo test set (Froiz atual + 5-10 adicionais).
- [ ] Latência adicional (3 Tesseract calls vs 1): esperado +50-100 %.
- [ ] Robustez a rotação/skew — heurística assume rotation=0.

**Prós:** $0 custo · zero infra nova · stack preservado · explica melhor onde falha (region visível).
**Contras:** heurísticas layout quebram com template redesign do mercado · requer manutenção per-mercado · ganho marginal se root cause é qualidade imagem (não posição).

## Tabela comparativa (parcialmente preenchida — spike em curso)

| Métrica | Caminho 1 PaddleOCR | Caminho 2 OCR.space free | Caminho 3 Tesseract crop |
|---------|---------------------|--------------------------|--------------------------|
| **Total certo %** (test set Cesta) | TBD spike | TBD spike (precisa API key) | **0/1 · N=1 Froiz · inconclusivo** |
| **Date certa %** (test set Cesta) | TBD spike | TBD spike | **0/1 · N=1 · inconclusivo** |
| **Baseline Tesseract (S250 PR #239)** | — | — | 0/1 · 0 % total (N=1) |
| **Accuracy estimada vendor/paper** | 85-96 % (PaddleOCR SROIE paper) · **não validado Cesta** | 70-85 % (OCR.space docs) · **não validado Cesta** | n/a |
| **Custo $/mês prod** | $0 (Render free apertado) | $0 até 25k req/mês | $0 |
| **RAM pico** | 400-600 MB (burst) | +0 MB | +0 MB |
| **Latência p50** | 3-8 s (paper estimate) | 1-3 s (vendor docs) | **~2.8 s (medido N=1 Froiz)** |
| **Cold start (free tier)** | +3-8 s spawn | +500 ms TLS | 0 ms |
| **Esforço dev** | 3-5 dias | 1-2 dias | 2-3 dias calibragem layouts |
| **Deploy change** | Docker + Python runtime | API key env var | nenhuma |
| **PII compliance** | 100 % self-host | API vendor tem acesso | 100 % self-host |

> **Linguagem de accuracy neste ADR:**
>
> - "Accuracy estimada vendor/paper" = número **publicado por fornecedor ou paper**, **NÃO medido contra test set Cesta**. Fica aqui como ponto de partida pro spike, **não como garantia**.
> - "Total/Date certo %" = **métrica empírica Cesta** · será preenchida à medida que QA/Dev popular test set e rodar os scripts. Hoje N=1 em Caminho 3 e TBD em Caminhos 1/2.
>
> **Caminho 2** só vira veredito quando o script `scripts/ocr-spike-ocrspace.mjs` rodar com API key real contra ≥5 tickets Cesta. **Caminho 3** só vira veredito com test set completo (5-10 tickets · Boss pediu user).

### Caminho 3 — data point empírico Froiz (2026-11-28 Dev local · **N=1 · inconclusivo**)

```
| ticket                | slug  | total got/exp   | date got/exp          | ms   |
| froiz-2026-11-10.jpg  | froiz | 168.00/11.63 ✗  | ∅/2026-11-10 ✗         | 2836 |
```

**Observação crítica:** este é **1 ticket só**. Veredito definitivo pra C3 (bater OR não bater DoD 80 %) precisa **test set completo** (5-10 tickets Froiz+Mercadona+DIA · Boss pediu user). O ticket Froiz presente **não valida nem invalida** a hipótese de heurística região fixa — **inconclusivo**.

**Diagnóstico do único ticket testado:** o crop na região `{x: 0.4, y: 0.75, w: 0.6, h: 0.2}` capturou um preço aleatório (168.00) e o regex `PRICE_END_REGEX` do fallback escolheu o último match. Hipóteses:

1. A foto Froiz vem com rotação ou crop inicial diferente do assumido (TOTAL mais acima/abaixo).
2. O TOTAL em Froiz não vem no quadrante bottom-right — pode estar em outro bloco.
3. Preço 168.00 parece capturado de uma linha de item que ficou dentro da região (false positive do fallback).

**Impacto na recomendação:** sinal **inicial** (não veredito) de que C3 **pode precisar** calibragem per-mercado + multiple tickets pra ser viável. Fica como aviso de risco — não como rejeição. Esforço dev pode subir (2-3 → 5+ dias) se o padrão se confirmar no test set completo.

## Recomendação preliminar (TBD pós spike)

**NÃO há recomendação definitiva com N=1.** A ordem sugerida abaixo é **hipótese de trabalho** pra testar com test set completo, não veredito.

1. **Caminho 2 (OCR.space API free)** — hipótese inicial de prioridade pela facilidade de rodar e pelo custo $0 até 25k req/mês. A acurácia 70-85 % citada em docs do fornecedor **não foi medida contra tickets Cesta** · só vira veredito quando `scripts/ocr-spike-ocrspace.mjs` rodar com API key real. Boss escalou user: autorização conta OCR.space + fotos + gravações.
2. **Caminho 3 (Tesseract crop)** — 1 ticket testado falhou, inconclusivo. Precisa test set completo pra decidir. Se bater, zero infra; se falhar, calibragem per-mercado pode encarecer dev.
3. **Caminho 1 (PaddleOCR/docTR)** — último recurso enquanto Caminhos 2/3 não forem medidos. Complexidade Python+Node + risco OOM Render free (decisão B VETADA por Boss: Render Starter $7/mês fora da regra stack $0) + deploy image pesado.

A recomendação final fecha quando:

1. User fornecer 5-10 tickets adicionais + chave OCR.space + fotos + gravações (Boss já pediu · não repetir pedido).
2. Caminho 2 rodar empírico contra test set Cesta — populate agregado total/date %.
3. Caminho 3 ganhar calibragem Froiz correta + re-rodar contra o mesmo test set.
4. Tabela empírica completa → Boss escolhe → S250c implementa.

## Entregas do spike (não-prod)

- Este ADR.
- `scripts/ocr-spike-crop.mjs` — prototipo Caminho 3 (opcional se tempo).
- `scripts/ocr-spike-ocrspace.mjs` — prototipo Caminho 2 (opcional, requer `OCRSPACE_API_KEY` env).
- `qa-benchmark-s250.md` já commitado como baseline Tesseract.

**NÃO** mexe em `cesta-api/src/modules/receipts/ocr.service.ts` nem `receipt-parser.ts`. Nenhum PR merge direto; PR fica aberto pra discussão + review Boss/Reviewer.

## Decisões abertas (Boss resolve)

- (A) Autorizar Dev escalar pro user criar conta OCR.space mesmo no spike (pra rodar Caminho 2 com tickets reais) OU deixar como research-only?
- (B) Caso Caminho 1 viável: Render free aguenta burst PaddleOCR OR pagar Render Starter (US$7/mês) pro service?
- (C) PII: OCR.space free tier não assina DPA; aceitar risco MVP OU só caminho self-host?
