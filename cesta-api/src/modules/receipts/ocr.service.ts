import { readFile } from 'node:fs/promises';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import sharp from 'sharp';
import { createWorker, PSM, type Worker as TesseractWorker } from 'tesseract.js';
import { applyCrop, resolveCropFromEnv, type CropConfig } from './ocr-crop.util';

/**
 * Sprint 240 (#14 OCR Mercadona lento):
 *
 * Bottleneck identificado por leitura do ReceiptsProcessor.runOcr pre-S240:
 * cada job chamava `createWorker('spa')` (download/boot do modelo espanhol
 * ~5-10MB + warm JS worker, 3-10s) e `worker.terminate()` no finally,
 * forçando reinit no próximo job. Em cima disso, o buffer pré-processado
 * preservava o tamanho original do upload (fotos iPhone 4000x3000 rodavam
 * Tesseract em resolução de câmera, ~2-4x mais lento que necessário pra
 * ticket legível).
 *
 * Fix:
 * - Worker singleton Tesseract (OCR é CPU-bound mas BullMQ `receipts` roda
 *   com concurrency default 1 — serial, sem race). Boot amortizado no 1º
 *   job; jobs subsequentes reutilizam o worker vivo (zero init).
 * - Resize defensivo: imagens > MAX_IMAGE_WIDTH (2000px) são downscaled
 *   com `.resize({ width })` mantendo aspect ratio. Tickets Mercadona
 *   impressos legíveis em 1500-2000px wide; manter 4000px só queima CPU.
 * - OnModuleDestroy termina o worker pra shutdown limpo (Nest lifecycle
 *   dispara em SIGTERM — importante pra Render free tier recycle).
 * - Timings expostos no retorno (preprocess, ocr, init). Caller (processor)
 *   loga pra observabilidade de regressão futura.
 *
 * Se no futuro aumentar concurrency do worker receipts, trocar o singleton
 * por um pool keyed pela concurrency (ou usar PoolManager do tesseract.js).
 *
 * Sprint 250 (ADR 0053 · Boss escolha D — OCR real nota fiscal):
 *
 * Gate 4 S247 confirmou que Tesseract no stack atual só detecta supermarket
 * slug em tickets reais (foto iPhone Froiz · 0 campo Total/Data/items). Root
 * cause: imagens tiradas com flash/sombra/baixo contraste não bastam só
 * grayscale+normalize+resize. S250 adiciona preprocessing agressivo opt-in
 * + config PSM configurável via env, pra o benchmark harness
 * (`scripts/ocr-benchmark.mjs`) achar a combinação ótima empírica contra
 * test-fixtures/ocr/ (QA fornece tickets · gabarito em
 * ground-truth.json).
 *
 * Decisões:
 * - Preprocessing aggressive (OCR_AGGRESSIVE_PREPROCESS=1) empilha:
 *   upscale lanczos3 pra >=MIN_UPSCALE_WIDTH quando imagem pequena (foto
 *   recortada / ticket parcial), boost linear contraste, threshold binário
 *   (Otsu-ish via linear+threshold combo), median blur pra ruído sal-pimenta.
 *   Default OFF pra não regredir o cenário base até o benchmark decidir.
 * - PSM configurável (OCR_PSM=4|6) via worker.setParameters. Default 6
 *   (uniform single block), que é o que Tesseract usa de padrão em texto
 *   puro linear. 4 = texto em colunas, útil se ticket vem em 2 colunas
 *   (Mercadona layout).
 * - DoD: benchmark harness alcança total certo em ≥80% test set sem trocar
 *   de engine. Se não, ADR 0053 § Fallback propõe self-host alternativo
 *   (PaddleOCR / docTR · stack $0 preservado · VETO AWS/GCP/Azure).
 */

const MAX_IMAGE_WIDTH = 2000;
const MIN_UPSCALE_WIDTH = 1500;

export type OcrPsm = 4 | 6;

export interface OcrResult {
  text: string;
  timings: {
    preprocessMs: number;
    ocrMs: number;
    initMs: number;
    totalMs: number;
    resized: boolean;
    upscaled: boolean;
    aggressivePreprocess: boolean;
    psm: OcrPsm;
    cropApplied: boolean;
    cropHeaderPct: number;
    cropFooterPct: number;
  };
}

/**
 * Sprint 254 (ADR 0057): OCR.space API free tier fallback.
 * Payload outbound limitado a `file` + flags OCR.space (language, OCREngine,
 * scale, detectOrientation). ZERO userId/email/receiptId/metadata — spec
 * `ocr.service.spec.ts § payload-no-pii` cobre.
 */
export interface OcrspaceResult {
  text: string;
  timings: { totalMs: number };
}

const OCRSPACE_API_URL = 'https://api.ocr.space/parse/image';

/**
 * Sprint 250 hotfix (Reviewer S250 CI failure): lê só env, sem param
 * constructor. Nest DI com `reflect-metadata` emite `Object` pra interface
 * TS → UnknownDependenciesException no boot ("Nest can't resolve OcrService
 * (?) index [0]"). Removendo o parâmetro, o service continua um
 * `@Injectable()` zero-arg que Nest instancia sozinho. Specs setam via
 * `process.env.OCR_PSM` / `OCR_AGGRESSIVE_PREPROCESS` antes de `new OcrService()`.
 */
function resolvePsm(): OcrPsm {
  const raw = process.env.OCR_PSM?.trim();
  if (raw === '4') return 4;
  return 6;
}

function resolveAggressive(): boolean {
  const raw = process.env.OCR_AGGRESSIVE_PREPROCESS?.trim();
  return raw === '1' || raw === 'true';
}

/**
 * Sprint 250c (ADR 0060): OCR.space `isTable` flag opt-in via env.
 * Mercadona ticket longo renderiza itens em duas colunas (nome | preço);
 * `isTable=true` ativa layout analyser tabular no OCR.space OCREngine 2
 * — expectativa: melhora recall da linha de total posicionada depois
 * de 22 itens. Default false pra não regredir tickets não-tabulares.
 */
function resolveOcrspaceIsTable(): boolean {
  const raw = process.env.OCRSPACE_IS_TABLE?.trim();
  return raw === '1' || raw === 'true';
}

/**
 * Sprint 243 (graceful shutdown):
 *
 * Erro propagado quando `extractTextFromImage` roda após `onModuleDestroy`
 * ter iniciado. Antes (S240), `getOrCreateWorker` fazia lazy init sem
 * olhar pra flag de shutdown → logs Render 22:39:46Z mostraram instance
 * `bhh5b` em shutdown re-inicializando Tesseract 2704ms DEPOIS do
 * terminate, consumindo o upload #2 que BullMQ já havia enfileirado no
 * worker local prestes a morrer. Job morria com o processo; retry nunca
 * acontecia na instance nova. Agora: `extractTextFromImage` dispara
 * `OcrServiceDestroyedError` quando destroyed=true; BullMQ marca o job
 * failed; `attempts/backoff` do queue retry em instance saudável.
 */
export class OcrServiceDestroyedError extends Error {
  constructor() {
    super('OcrService is shutting down; job must be retried on another instance');
    this.name = 'OcrServiceDestroyedError';
  }
}

@Injectable()
export class OcrService implements OnModuleDestroy {
  private readonly logger = new Logger(OcrService.name);
  private workerPromise: Promise<TesseractWorker> | null = null;
  private initDurationMs = 0;
  private destroyed = false;
  private readonly psm: OcrPsm;
  private readonly aggressivePreprocess: boolean;
  private readonly cropConfig: CropConfig;
  private readonly ocrspaceIsTable: boolean;

  constructor() {
    this.psm = resolvePsm();
    this.aggressivePreprocess = resolveAggressive();
    this.cropConfig = resolveCropFromEnv();
    this.ocrspaceIsTable = resolveOcrspaceIsTable();
  }

  async extractTextFromImage(imagePath: string): Promise<OcrResult> {
    if (this.destroyed) throw new OcrServiceDestroyedError();

    const totalStart = Date.now();

    const preprocessStart = Date.now();
    const base = sharp(imagePath).rotate().grayscale().normalize();
    const meta = await base.metadata();
    let resized = false;
    let upscaled = false;
    // Sprint 250c: crop opt-in via env — cortado ANTES do resize pra não
    // amplificar ruído do header/footer antes de descartá-lo.
    const cropResult = applyCrop(
      base,
      {
        widthBefore: meta.width ?? 0,
        heightBefore: meta.height ?? 0,
      },
      this.cropConfig,
    );
    if (meta.width && meta.width > MAX_IMAGE_WIDTH) {
      base.resize({ width: MAX_IMAGE_WIDTH });
      resized = true;
    } else if (
      this.aggressivePreprocess &&
      meta.width &&
      meta.width < MIN_UPSCALE_WIDTH
    ) {
      // Sprint 250: ticket parcial / foto recortada vem abaixo do limite
      // em que Tesseract segmenta glifos com confiança. Lanczos3 preserva
      // bordas melhor que bilinear/bicubic no upscale pra OCR.
      base.resize({ width: MIN_UPSCALE_WIDTH, kernel: 'lanczos3' });
      upscaled = true;
    }
    if (this.aggressivePreprocess) {
      // Linear boost contraste pré-threshold (gain 1.3 · bias -40) espalha
      // o histograma; threshold binário (170) separa texto preto do fundo
      // branco/cinza. Median blur suaviza ruído sal-pimenta sem borrar
      // bordas de glifo. Ordem importa: upscale → contraste → threshold →
      // median (evita median destruir glifos pequenos antes do upscale).
      base.linear(1.3, -40).threshold(170).median(1);
    }
    const preprocessed = await base.toBuffer();
    const preprocessMs = Date.now() - preprocessStart;

    // Sprint 243: segunda checagem antes de materializar o worker. Se o
    // shutdown chegou enquanto o sharp preprocessing estava awaitado,
    // aborta antes de pagar o boot do Tesseract.
    if (this.destroyed) throw new OcrServiceDestroyedError();

    const worker = await this.getOrCreateWorker();

    // Terceira checagem: worker ficou pronto durante shutdown. BullMQ
    // sinaliza stalled e um retry na instance viva pega o job.
    if (this.destroyed) throw new OcrServiceDestroyedError();

    const ocrStart = Date.now();
    const result = await worker.recognize(preprocessed);
    const ocrMs = Date.now() - ocrStart;

    return {
      text: result.data.text ?? '',
      timings: {
        preprocessMs,
        ocrMs,
        initMs: this.initDurationMs,
        totalMs: Date.now() - totalStart,
        resized,
        upscaled,
        aggressivePreprocess: this.aggressivePreprocess,
        psm: this.psm,
        cropApplied: cropResult.applied,
        cropHeaderPct: this.cropConfig.headerPct,
        cropFooterPct: this.cropConfig.footerPct,
      },
    };
  }

  /**
   * Primeiro chamador paga o custo de boot (~3-10s). Chamadores seguintes
   * recebem o worker vivo. Falhas durante o boot zeram o cache pra permitir
   * nova tentativa; sem isso, uma falha transiente deixaria o worker
   * permanentemente quebrado (workerPromise pending rejected).
   *
   * Sprint 243: dispara `OcrServiceDestroyedError` se o service já foi
   * shutdown — evita re-criar o worker entre o terminate e o fim do
   * processo (Render SIGTERM grace window).
   *
   * Sprint 250: aplica PSM via setParameters logo após boot. Fica preso
   * ao worker (singleton) pelo tempo de vida do service — trocar PSM em
   * runtime exigiria re-init. Benchmark harness roda isolado com env
   * OCR_PSM distinto por combo.
   */
  private async getOrCreateWorker(): Promise<TesseractWorker> {
    if (this.destroyed) throw new OcrServiceDestroyedError();
    if (this.workerPromise) return this.workerPromise;
    const initStart = Date.now();
    this.workerPromise = createWorker('spa')
      .then(async (worker) => {
        await worker.setParameters({
          tessedit_pageseg_mode:
            this.psm === 4 ? PSM.SINGLE_COLUMN : PSM.SINGLE_BLOCK,
        });
        this.initDurationMs = Date.now() - initStart;
        this.logger.log(
          `Tesseract worker singleton initialized in ${this.initDurationMs}ms (psm=${this.psm} aggressive=${this.aggressivePreprocess})`,
        );
        return worker;
      })
      .catch((err) => {
        this.workerPromise = null;
        throw err;
      });
    return this.workerPromise;
  }

  /**
   * Sprint 254 (ADR 0057): OCR.space fallback. Lê `OCRSPACE_API_KEY` do
   * env a cada chamada (não cacheia) pra permitir rotação de key sem
   * reboot. Payload outbound estrito: `file` + 4 flags OCR.space.
   * NUNCA inclui userId/email/receiptId/metadata — unit test cobre.
   *
   * Erros (401/429/5xx/timeout/rede) são relançados; caller decide
   * fallback-do-fallback (ReceiptsProcessor volta pro resultado Tesseract
   * que já tinha).
   */
  isOcrspaceConfigured(): boolean {
    return !!process.env.OCRSPACE_API_KEY?.trim();
  }

  async extractTextFromImageViaOcrspace(
    imagePath: string,
  ): Promise<OcrspaceResult> {
    const apiKey = process.env.OCRSPACE_API_KEY?.trim();
    if (!apiKey) {
      throw new Error('OCRSPACE_API_KEY not configured');
    }
    const start = Date.now();
    const buf = await readFile(imagePath);
    const form = new FormData();
    // Flags OCR.space apenas. Zero PII.
    form.append('language', 'spa');
    form.append('OCREngine', '2');
    form.append('scale', 'true');
    form.append('detectOrientation', 'true');
    // Sprint 250c: `isTable=true` opt-in via OCRSPACE_IS_TABLE=1.
    // Ativa layout analyser tabular — testar em ticket Mercadona 55,40
    // (22 itens em 2 colunas nome|preço). Default OFF.
    if (this.ocrspaceIsTable) {
      form.append('isTable', 'true');
    }
    // Blob + filename genérico; filename NUNCA é o imagePath real
    // (poderia carregar userId do path upload) — hardcoded "receipt.jpg".
    form.append('file', new Blob([buf]), 'receipt.jpg');
    const res = await fetch(OCRSPACE_API_URL, {
      method: 'POST',
      headers: { apikey: apiKey },
      body: form,
    });
    const data = (await res.json()) as {
      IsErroredOnProcessing?: boolean;
      ErrorMessage?: string[];
      ParsedResults?: Array<{ ParsedText?: string }>;
    };
    if (!res.ok || data.IsErroredOnProcessing) {
      const msg = data.ErrorMessage?.join('; ') ?? `HTTP ${res.status}`;
      throw new Error(`OCR.space failed: ${msg}`);
    }
    const text = (data.ParsedResults ?? [])
      .map((r) => r.ParsedText ?? '')
      .join('\n');
    return { text, timings: { totalMs: Date.now() - start } };
  }

  async onModuleDestroy(): Promise<void> {
    // Sprint 243: setar o flag ANTES de qualquer await bloqueia novas
    // chamadas a extractTextFromImage / getOrCreateWorker. Ordem de
    // Nest lifecycle: ReceiptsProcessor.onModuleDestroy (WorkerHost
    // close) corre antes por depender de OcrService, mas BullMQ pode
    // ter despachado um job sync que já está em extractTextFromImage
    // — ele agora falha com OcrServiceDestroyedError nas checagens
    // intermediárias.
    this.destroyed = true;
    if (!this.workerPromise) {
      this.logger.log('OcrService destroy: no worker to terminate');
      return;
    }
    try {
      const worker = await this.workerPromise;
      await worker.terminate();
      this.logger.log('Tesseract worker terminated on module destroy');
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Tesseract terminate failed: ${message}`);
    } finally {
      this.workerPromise = null;
    }
  }
}
