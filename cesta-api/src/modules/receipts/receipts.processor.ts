import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import {
  recordJobStart,
  recordJobError,
} from '../../common/sentry/processor-observability';
import { PrismaService } from '../../database/prisma.service';
import { withBandwidthOptions } from '../../common/bullmq/worker-options';
import { fuzzyMatchProduct } from './fuzzy-match';
import { OcrService } from './ocr.service';
import { evaluateTrigger, reconcile } from './ocr-reconcile';
import { parseReceipt } from './receipt-parser';
import { ReceiptsRepository } from './receipts.repository';
import type { PriceCorrectionJob } from './price-correction.processor';
import { PRICE_CORRECTION_QUEUE } from './price-correction.processor';
import { RECEIPTS_QUEUE, ReceiptJob } from './receipts.queue';

export { RECEIPTS_QUEUE, ReceiptJob };

@Processor(RECEIPTS_QUEUE, withBandwidthOptions())
export class ReceiptsProcessor extends WorkerHost {
  private readonly logger = new Logger(ReceiptsProcessor.name);

  constructor(
    private readonly repo: ReceiptsRepository,
    private readonly prisma: PrismaService,
    private readonly ocr: OcrService,
    @InjectQueue(PRICE_CORRECTION_QUEUE)
    private readonly priceQueue: Queue<PriceCorrectionJob>,
  ) {
    super();
  }

  async process(job: Job<ReceiptJob>): Promise<void> {
    const { receiptId, imagePath } = job.data;
    this.logger.log(`Processing receipt ${receiptId}`);
    recordJobStart({ queueName: RECEIPTS_QUEUE, job });

    try {
      await this.repo.updateStatus(receiptId, 'processing');

      // Sprint 240 (#14): OCR delegado a OcrService (worker singleton
      // amortizado + resize defensivo). Loga timings pra regressão futura.
      //
      // Sprint 254 (ADR 0057): Tesseract primário + fallback OCR.space
      // via 3 gatilhos (total_missing, items_ne relaxed, payment_ne).
      // Reconcilia via `scoreResult` quando ambos retornam; marca
      // `needs_review` quando ambos falham total.
      const tessOcr = await this.ocr.extractTextFromImage(imagePath);
      const tessText = tessOcr.text;
      this.logger.log(
        `Receipt ${receiptId} Tesseract timings ms: preprocess=${tessOcr.timings.preprocessMs} ocr=${tessOcr.timings.ocrMs} init=${tessOcr.timings.initMs} total=${tessOcr.timings.totalMs} resized=${tessOcr.timings.resized}`,
      );
      const tessParsed = parseReceipt(tessText);
      const trigger = evaluateTrigger(tessParsed);

      let fallbackParsed: ReturnType<typeof parseReceipt> | null = null;
      let fallbackText: string | null = null;
      if (trigger !== 'none' && this.ocr.isOcrspaceConfigured()) {
        try {
          const fbOcr = await this.ocr.extractTextFromImageViaOcrspace(imagePath);
          fallbackText = fbOcr.text;
          fallbackParsed = parseReceipt(fbOcr.text);
          this.logger.log(
            `Receipt ${receiptId} OCR.space fallback trigger=${trigger} totalMs=${fbOcr.timings.totalMs}`,
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Receipt ${receiptId} OCR.space fallback failed: ${msg} · sticking with Tesseract`,
          );
        }
      }

      const reconciled = reconcile(tessParsed, fallbackParsed, trigger);
      const parsed = reconciled.winner;
      const rawTextForStorage =
        reconciled.provider === 'ocrspace' && fallbackText
          ? fallbackText
          : tessText;

      let supermarketId: string | null = null;
      if (parsed.supermarketSlug) {
        const sm = await this.prisma.supermarket.findUnique({
          where: { slug: parsed.supermarketSlug },
        });
        supermarketId = sm?.id ?? null;
      }

      await this.repo.updateParsed(receiptId, {
        supermarketId,
        supermarketSlug: parsed.supermarketSlug,
        purchaseDate: parsed.purchaseDate,
        total: parsed.total,
        ocrRawText: rawTextForStorage,
        ocrProvider: reconciled.provider,
        fallbackReason: reconciled.fallbackReason,
        needsReview: reconciled.needsReview,
      });

      this.logger.log(
        `Receipt ${receiptId} reconcile: provider=${reconciled.provider} fallbackReason=${reconciled.fallbackReason} needsReview=${reconciled.needsReview}`,
      );

      // Fuzzy fallback carrega candidatos UMA vez — se detectamos o mercado,
      // restringe ao catálogo daquele supermarket via productPrices (evita
      // 10k × N items Levenshtein). Sem mercado: fallback catálogo inteiro.
      const fuzzyCandidates = await this.prisma.product.findMany({
        where: {
          deletedAt: null,
          ...(supermarketId
            ? { prices: { some: { supermarketId } } }
            : {}),
        },
        select: { id: true, normalizedName: true },
      });

      // Matching: exato por normalizedName, fallback Levenshtein >= 0.7
      const items = await Promise.all(
        parsed.items.map(async (item) => {
          let productId: string | null = null;

          const exact = await this.prisma.product.findFirst({
            where: {
              normalizedName: item.normalizedName,
              deletedAt: null,
            },
            select: { id: true },
          });

          if (exact) {
            productId = exact.id;
          } else {
            productId = fuzzyMatchProduct(
              item.normalizedName,
              fuzzyCandidates,
              0.7,
            );
          }

          return {
            rawText: item.rawText,
            normalizedName: item.normalizedName,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            total: item.total,
            productId,
            categoryHint: item.categoryHint,
          };
        }),
      );

      await this.repo.replaceItems(receiptId, items);
      await this.repo.updateStatus(receiptId, 'ready');

      // Dispara price-correction só pra items com produto matched e mercado detectado
      if (supermarketId) {
        const matched = items.filter((i) => i.productId);
        for (const item of matched) {
          await this.priceQueue.add('correct', {
            productId: item.productId!,
            supermarketId,
            reportedPrice: item.unitPrice,
            receiptId,
          });
        }
      }

      this.logger.log(
        `Receipt ${receiptId} ready: ${items.length} items, ${
          items.filter((i) => i.productId).length
        } matched`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`Receipt ${receiptId} failed: ${message}`);
      await this.repo.updateStatus(receiptId, 'failed', message);
      recordJobError({ queueName: RECEIPTS_QUEUE, job }, error);
      throw error;
    }
  }

}
