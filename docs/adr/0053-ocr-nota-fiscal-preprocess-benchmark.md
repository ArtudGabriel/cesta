# ADR 0053 — OCR nota fiscal preprocess + benchmark harness (S250)

- **Data:** 2026-11-28
- **Sprint:** S250 (Boss escolha D 2026-11-28 · P1 · OCR nota fiscal real)
- **Status:** Aceito · gate triplo pendente
- **Relaciona:** ADR 0050 (S247 receipt status auto-refresh + OCR parser robustness) · memory project-sprint-247-ocr-status-form · memory project-mvp-stack-zero-cost (VETO serviços pagos AWS/GCP/Azure).

## Contexto

Gate 4 S247 reproduziu em prod (iPhone WebKit · ticket Froiz real) o cenário em que o status page auto-refresh funciona, mas o OCR só detecta `supermarketSlug='froiz'` enquanto `total`, `purchaseDate` e `items[]` ficam vazios. O stack atual (`cesta-api/src/modules/receipts/ocr.service.ts` + `receipt-parser.ts`) usa:

- Tesseract.js v7 com modelo `spa` (worker singleton · S240)
- sharp rotate + grayscale + normalize + resize para 2000px máx
- parser heurístico robusto (`receipt-parser.ts`) com regex TOTAL / DATE / PRICE testadas

Teoria de falha: foto iPhone com flash/sombra/baixo contraste não chega com qualidade suficiente para Tesseract segmentar glifos — grayscale+normalize sozinhos não resolvem. A hipótese do S250 é que **preprocessing mais agressivo + PSM correto** atinge DoD sem trocar engine.

## Decisão

Scope dividido em três entregas commitáveis sem depender de tickets reais em disco:

### 1. Preprocessing stack configurável em `OcrService` (opt-in)

Novo flag `aggressivePreprocess` (default **OFF** · sem regredir cenário base enquanto o benchmark decide). Quando ON, a pipeline sharp vira:

```
sharp(path)
  .rotate()              // EXIF
  .grayscale()
  .normalize()
  .resize(width>2000 ? 2000 : width<1500 ? 1500 lanczos3 : nothing)
  .linear(1.3, -40)      // contraste gain 1.3 · bias -40
  .threshold(170)        // binário preto/branco
  .median(1)             // ruído sal-pimenta
  .toBuffer()
```

Ordem importa: upscale antes de median (evita blur destruir glifos pequenos antes da ampliação); threshold depois de linear (histograma já esparramado).

Config via DI constructor (`new OcrService({ aggressivePreprocess: true, psm: 6 })`) OU env (`OCR_AGGRESSIVE_PREPROCESS=1`, `OCR_PSM=6|4`). Env default 6 single-block.

**Deskew não entra no S250.** Sharp não tem deskew nativo (precisaria OpenCV native OU Hough transform JS — ambos caros) e Tesseract PSM 4/6 tolera skew leve. Se o benchmark sinalizar que skew é o bloqueio, revisitar em S250b com lib leve (e.g. `deskew` npm) ou passar PSM=3 (AUTO) com orientação.

### 2. Benchmark harness `scripts/ocr-benchmark.mjs`

Script ESM que lê `test-fixtures/ocr/*.{jpg,png}` (gitignored) + `test-fixtures/ocr/ground-truth.json` e roda `{aggressive: false|true} × {psm: 4|6}` = **4 combinações por ticket**. Para cada combo imprime linha da tabela markdown com:

- `total_got / total_expected` (match ±0.01 €)
- `date_got / date_expected` (match ISO 8601 exato)
- `items_got / items_expected` (match ±1 linha)
- `ms` (tempo total: preprocess + createWorker + recognize + terminate)

Depois imprime bloco agregado por combo (`total certo n/N (%)` etc). DoD Boss: **total certo em ≥80% test set**. Flags `--filter=froiz`, `--psm=6`, `--aggressive`, `--out=file.md`.

Harness cria worker por combo (não reaproveita singleton) porque o PSM é locked via `setParameters` logo após boot. Custo aceitável offline.

### 3. Fixture dir + README QA

`test-fixtures/ocr/README.md` explica formato + fluxo pro QA alimentar `ground-truth.json` com gabarito manual. `test-fixtures/ocr/ground-truth.sample.json` é template.

`.gitignore` bloqueia `test-fixtures/ocr/*.{jpg,jpeg,png,webp,heic,pdf}` (PII).

## Fallback plano (DoD < 80 % · stack $0 preservado)

Se o benchmark mostrar que mesmo `aggressive + PSM otimizado` fica abaixo de 80 % total certo, S250b/c escolhe entre as opções **gratuitas self-host** abaixo. **VETADO** AWS Textract / Google Vision / Azure Form Recognizer por memory `project-mvp-stack-zero-cost`.

| Alternativa | Custo | Prós | Contras |
|-------------|-------|------|---------|
| **PaddleOCR** (Python server) | $0 self-host | SoTA receipts · lang detection auto · bbox line-level | Requer sidecar Python em Render (não plug Node direto) · ~500MB imagem |
| **docTR** (Python PyTorch) | $0 self-host | Deep learning end-to-end · receipt-specific models | Mesmo sidecar · ~800MB · lento CPU |
| **tesseract.js WASM com LSTM best + user_words** | $0 Node | Mesma stack · bbox output mais rico · pode treinar palavras-chave (Mercadona · Hacendado · TOTAL) | Ainda Tesseract · ganho marginal · configuração user_patterns/user_words |
| **mindee/receipt-parser self-host** | $0 em dev · freemium prod | Pipeline ML receipts · boa para Spain | Modelo prod free limit · depende de registro |

Ordem preferida se piloto falhar: (1) tesseract.js com user_patterns + user_words (menor refactor · ~1 dia) → (2) PaddleOCR sidecar (maior refactor · ~3-5 dias). docTR fica como plano B de PaddleOCR.

## Testes

`cesta-api/src/modules/receipts/ocr.service.spec.ts` ganha 10 novos testes cobrindo:

- PSM default 6 aplicado pós boot.
- PSM 4 via config constructor + via env `OCR_PSM=4`.
- PSM env inválido cai no default.
- aggressivePreprocess OFF não chama linear/threshold/median.
- aggressivePreprocess ON chama linear(1.3,-40) + threshold(170) + median(1) na ordem.
- aggressive via env `OCR_AGGRESSIVE_PREPROCESS=1`.
- aggressive + width<1500 → upscale lanczos3.
- aggressive OFF + width<1500 NÃO faz upscale.
- width>2000 sempre downscale (aggressive irrelevante).

Resultado: **24 pass · 0 fail** (14 S240/S243 preservados + 10 S250 novos).

## Gate triplo (S250)

- [ ] **Reviewer gate 3** — code review ocr.service.ts + spec + benchmark + ADR + README. Memory regras: cor hardcoded reprova · feature fora roadmap reprova · SDD-lite bugfix mantém fluxo direto (não feature grande → sem OpenAPI/Zod obrigatório).
- [ ] **QA benchmark** — QA copia 3 tickets reais (Froiz · Mercadona · DIA) sem PII pra `test-fixtures/ocr/`, preenche `ground-truth.json`, roda `node scripts/ocr-benchmark.mjs --out=qa-benchmark.md` e anexa tabela no PR como comentário.
- [ ] **Boss decide default prod** — baseado na tabela QA, Boss escolhe `{aggressive, psm}` default (talvez `aggressive=true, psm=6`). Atualiza env vars Render `OCR_AGGRESSIVE_PREPROCESS` + `OCR_PSM`.
- [ ] **Boss merge** — se DoD ≥80 % total certo, merge; senão, Boss abre S250b com fallback plano.

## Rollback

Default OFF — merge sem ativar env var produz zero mudança de comportamento. Pra ativar prod:

```sh
# Render dashboard · cesta-api service · Environment:
OCR_PSM=6
OCR_AGGRESSIVE_PREPROCESS=1
```

Desativar = remover as duas vars. Nenhuma migração de dado.

## Hotfix S250 (Reviewer pós-merge · CI UnknownDependenciesException)

Boot em `cesta-api` quebrou com `UnknownDependenciesException: Nest can't resolve OcrService (?) index [0]` no step "Dump OpenAPI spec ADR 0022". Root: `constructor(config: OcrServiceConfig = {})` — Nest DI via `reflect-metadata` emite `Object` como runtime type pra parâmetro cuja tipagem é uma interface TS. Sem provider registrado, o container não resolve e o boot falha.

Fix opção (b) do Reviewer — **menor cirurgia**, mantém env como única fonte:

- Remove `OcrServiceConfig` interface.
- `constructor()` sem parâmetro.
- `resolvePsm()` / `resolveAggressive()` leem `process.env.OCR_PSM` / `OCR_AGGRESSIVE_PREPROCESS` inline (sem `fromConfig`).
- Specs setam via `process.env.OCR_PSM = '4'` + `new OcrService()` em vez de `new OcrService({ psm: 4 })`.
- 1 spec consolidado (PSM 4 via env) · total **23/23 pass** (antes 24/24 via config+env duplicado).

Alternativas descartadas: (a) `@Optional() @Inject('OCR_CONFIG')` — exige provider na module com token manual; (c) token provider explícito em `receipts.module.ts` — mesma complexidade. Env-only é suficiente pra prod (Render env vars) + benchmark harness (spawn env var).
