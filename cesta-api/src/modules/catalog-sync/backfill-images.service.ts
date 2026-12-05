import { Inject, Injectable, Logger } from '@nestjs/common';
import {
  STORAGE_SERVICE,
  StorageService,
} from '../storage/storage.service.interface';
import { BackfillImagesRepository } from './backfill-images.repository';
import { scrapingBeeFetchBinary } from './utils/scraping-bee';
import { pickUserAgent, IDENTIFIED_UA } from './utils/user-agents';

// Sprint 133 (consolida S117 + migração imgix→Blob).
// Sprint 135: storage abstraído via StorageService (R2 em prod; antes Vercel
// Blob). Adapters nunca persistem URL de terceiro em Product.imageUrl;
// passam sourceUrl ao job from-source, que baixa + sobe storage + atualiza
// produto.
//
// Fluxos:
//  - `backfillFromSource({ productId, sourceUrl })`: ad-hoc (enfileirado
//    pelo CatalogSyncService quando raw.imageUrl vem do adapter e
//    Product.imageUrl não aponta para storage gerenciado). Pula OFF.
//  - `scanAndBackfill(limit)`: cron fallback; resolve EAN via
//    OpenFoodFacts para produtos sem imagem e sem adapter oficial que
//    tenha thumbnail.

export interface BackfillStats {
  scanned: number;
  uploaded: number;
  fallback: number;
  errored: number;
}

const OFF_BASE = 'https://world.openfoodfacts.org/api/v2/product';
const DOWNLOAD_TIMEOUT_MS = 10_000;
const MIN_JITTER_MS = 300;
const MAX_JITTER_MS = 1200;

interface OffResponse {
  status: 0 | 1;
  product?: {
    image_front_url?: string | null;
    image_url?: string | null;
  } | null;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

function randomInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function inferContentType(url: string): string {
  const u = url.toLowerCase();
  if (u.includes('.webp')) return 'image/webp';
  if (u.includes('.png')) return 'image/png';
  if (u.includes('.jpg') || u.includes('.jpeg')) return 'image/jpeg';
  return 'image/jpeg';
}

function inferExtension(url: string): string {
  const u = url.toLowerCase();
  if (u.includes('.webp')) return 'webp';
  if (u.includes('.png')) return 'png';
  if (u.includes('.jpeg')) return 'jpeg';
  return 'jpg';
}

@Injectable()
export class BackfillImagesService {
  private readonly logger = new Logger(BackfillImagesService.name);

  constructor(
    private readonly repo: BackfillImagesRepository,
    @Inject(STORAGE_SERVICE) private readonly storage: StorageService,
  ) {}

  async scanAndBackfill(limit: number): Promise<BackfillStats> {
    const products = await this.repo.findCandidates(limit);

    this.logger.log(
      `scanAndBackfill: ${products.length} produtos sem imagem (limit=${limit})`,
    );

    const stats: BackfillStats = {
      scanned: products.length,
      uploaded: 0,
      fallback: 0,
      errored: 0,
    };

    for (const p of products) {
      // Sprint 224: resolve prioritário via sourceImageUrl (adapter URL
      // persistida em S224+). Fallback OpenFoodFacts via EAN pra legacy.
      const sourceUrl =
        p.sourceImageUrl ??
        (p.ean ? await this.resolveOpenFoodFacts(p.ean) : null);

      if (!sourceUrl) {
        stats.fallback += 1;
        // Sprint 262 (ADR 0069): marca tentativa pra tirar do topo da fila.
        // Sem src E sem EAN útil = produto dead; failCount sobe → backoff
        // após 5 ciclos.
        await this.repo.markAttemptFail(p.id, 'no-source');
        continue;
      }

      const result = await this.downloadAndUpload(p.id, sourceUrl);
      if (result === 'uploaded') stats.uploaded += 1;
      else stats.errored += 1;
    }

    this.logger.log(
      `scanAndBackfill done: uploaded=${stats.uploaded} fallback=${stats.fallback} errored=${stats.errored}`,
    );
    return stats;
  }

  async backfillFromSource(input: {
    productId: string;
    sourceUrl: string;
  }): Promise<'uploaded' | 'errored' | 'skipped'> {
    const existing = await this.repo.findSnapshot(input.productId);
    if (!existing || existing.deletedAt) return 'skipped';
    // Race: outra thread já migrou para storage (R2). imageUrl de CDN de
    // terceiro ou Blob legacy continua sendo substituída → prossegue.
    if (this.storage.isManagedUrl(existing.imageUrl)) return 'skipped';

    return this.downloadAndUpload(input.productId, input.sourceUrl);
  }

  private async resolveOpenFoodFacts(ean: string): Promise<string | null> {
    await sleep(randomInt(MIN_JITTER_MS, MAX_JITTER_MS));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(`${OFF_BASE}/${encodeURIComponent(ean)}.json`, {
        headers: { 'User-Agent': IDENTIFIED_UA, Accept: 'application/json' },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) return null;
      const data = (await res.json()) as OffResponse;
      if (data.status !== 1 || !data.product) return null;
      return data.product.image_front_url ?? data.product.image_url ?? null;
    } catch {
      clearTimeout(timeout);
      return null;
    }
  }

  private async downloadAndUpload(
    productId: string,
    sourceUrl: string,
  ): Promise<'uploaded' | 'errored'> {
    // S269b (ADR 0089): log per-produto downgradeado pra debug — reduz
    // bandwidth Render log drain em runs de centenas/milhares de produtos
    // (baseline 25MB/h observado ADR 0081). Logger.debug suprimido no
    // perfil padrão NestJS prod; habilitar via LOG_LEVELS se precisar
    // troubleshoot individual.
    this.logger.debug(`download → ${productId} src=${sourceUrl}`);
    const dl = await this.downloadBytes(sourceUrl);
    if (!dl.bytes) {
      this.logger.warn(`download fail → ${productId} reason=${dl.reason}`);
      // Sprint 262 (ADR 0069): marca falha com reason pra diagnosticar.
      await this.repo.markAttemptFail(productId, dl.reason);
      return 'errored';
    }

    const ext = inferExtension(sourceUrl);
    const contentType = inferContentType(sourceUrl);

    try {
      const { url } = await this.storage.uploadImage({
        productId,
        bytes: dl.bytes,
        contentType,
        extension: ext,
      });
      await this.repo.updateImageUrl(productId, url);
      // S269b (ADR 0089): log per-produto debug — ver nota em `download →`.
      this.logger.debug(`upload ok → ${productId} url=${url}`);
      return 'uploaded';
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`upload fail → ${productId}: ${message}`);
      await this.repo.markAttemptFail(productId, `upload-fail:${message.slice(0, 80)}`);
      return 'errored';
    }
  }

  /**
   * Sprint 262 (ADR 0069): retorna motivo da falha quando bytes=null.
   *   - '404'      → status 404.
   *   - 'http-4xx' → 4xx não-404 (bloqueio CDN · auth).
   *   - 'http-5xx' → 5xx (CDN caiu · retry útil).
   *   - 'timeout'  → abort após DOWNLOAD_TIMEOUT_MS.
   *   - 'network'  → erro rede.
   *
   * Sprint 276 (ADR 0093): quando CDN retorna 403/429 (datacenter block
   * típico Eroski/Froiz/DIA), tenta ScrapingBee residential proxy antes
   * de desistir. Gate SCRAPINGBEE_API_KEY + hard cap diário preserva
   * free tier 1000/mês (utils/scraping-bee).
   */
  private async downloadBytes(
    url: string,
  ): Promise<{ bytes: Buffer | null; reason: string }> {
    const direct = await this.directDownload(url);
    if (direct.bytes || !shouldTryScrapingBee(direct.reason)) {
      return direct;
    }
    const bee = await this.scrapingBeeDownload(url);
    if (bee.bytes) return bee;
    // Mantém reason do direct — ScrapingBee foi fallback, não causa.
    return { bytes: null, reason: direct.reason };
  }

  private async directDownload(
    url: string,
  ): Promise<{ bytes: Buffer | null; reason: string }> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': pickUserAgent() },
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (!res.ok) {
        const reason =
          res.status === 404
            ? '404'
            : res.status >= 500
              ? `http-${res.status}`
              : `http-${res.status}`;
        return { bytes: null, reason };
      }
      const arr = await res.arrayBuffer();
      return { bytes: Buffer.from(arr), reason: 'ok' };
    } catch (err) {
      clearTimeout(timeout);
      const message = err instanceof Error ? err.message : String(err);
      const reason = /aborted|abort/i.test(message) ? 'timeout' : 'network';
      return { bytes: null, reason };
    }
  }

  /**
   * Sprint 276 (ADR 0093): fallback ScrapingBee pra CDNs que bloqueiam
   * datacenter IPs (Eroski foto coverage 3.7% · muitos 403). scrapingBeeFetchBinary
   * aplica cap diário → chamadas além do teto retornam null sem HTTP request,
   * previne runaway no backfill (pode processar centenas/produto).
   */
  private async scrapingBeeDownload(
    url: string,
  ): Promise<{ bytes: Buffer | null; reason: string }> {
    const bytes = await scrapingBeeFetchBinary(url, {
      label: `backfill-image:${url.slice(0, 80)}`,
      timeoutMs: DOWNLOAD_TIMEOUT_MS,
    });
    if (bytes) return { bytes, reason: 'ok-via-scrapingbee' };
    return { bytes: null, reason: 'scrapingbee-null' };
  }
}

/**
 * Sprint 276 (ADR 0093): quais reasons do direct download disparam fallback
 * ScrapingBee. Lista conservadora: só patterns conhecidos de CDN datacenter
 * block (403, 429, 451). 404 nunca retry (recurso de fato não existe).
 * 5xx já retentam no próximo ciclo (transiente CDN), não precisa proxy.
 */
function shouldTryScrapingBee(reason: string): boolean {
  return reason === 'http-403' || reason === 'http-429' || reason === 'http-451';
}
