import { Injectable, Logger } from '@nestjs/common';
import * as cheerio from 'cheerio';
import { politeFetchRaw } from '../utils/polite-fetch';
import { pickUserAgent } from '../utils/user-agents';
import type {
  RawPackageUnit,
  RawProduct,
  SupermarketAdapter,
  SupermarketDefinition,
} from './supermarket-adapter.interface';

// Froiz (supermercado.froiz.com) — Nuxt SSR app com sitemap público.
// Sprint 141: impl real substitui stub do S7. Pattern Eroski (S124/S125):
// sitemap via bareFetch (CDN pode filtrar Sec-Fetch headers XHR-like
// de IP datacenter), categoria HTML via politeFetchRaw com jitter.
//
// Sprint 221: 5º pattern distinto catalogado — sitemap+html-cards.
// Diferente de Eroski S220 (data-metrics ecommerce JSON) e Aldi S219
// (JSON-LD detail pages): Froiz tem só DOM cards puros em
// `.product-grid .product`, sem IDs estáveis, sem EAN, sem structured
// data. Match no DB via normalizedName (S116 auto).
//
// Pipeline:
//  1. bareFetch sitemap.xml → ~8287 <loc> (7105 produtos + 1182 cats).
//  2. Filtra categorias depth 3 e 4 (leaf = tem produtos; 1043 total).
//  3. Pra cada categoria: politeFetchRaw → Cheerio → `.product` cards.
//  4. Extrai name + current/previous price + offer flag + image.
//  5. Normalized match pelo nome (sem EAN público).
//
// Sprint 221: cap default 60 → 300. Audit sitemap live 2026-11-27 revelou
// 1043 folhas lvl3+4 reais. Cap 60 × avg 6.7 cards/leaf = ceiling ~400;
// DB prod estava em 366 (~91% coverage do cap). Cap 300 destrava ceiling
// teórico ~2010 produtos (300 × 6.7). Remoção total pra sprint seguinte
// quando empírico validar rate-limit Froiz + tempo de sync.
const BASE = 'https://supermercado.froiz.com';
const SITEMAP_URL = `${BASE}/sitemap.xml`;
const DEFAULT_MAX_CATEGORIES = 300;
const LEAF_DEPTHS = new Set([3, 4]);

function resolveMaxCategories(): number {
  const raw = process.env.FROIZ_MAX_CATEGORIES;
  if (!raw) return DEFAULT_MAX_CATEGORIES;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_CATEGORIES;
}

@Injectable()
export class FroizAdapter implements SupermarketAdapter {
  readonly slug = 'froiz';
  readonly definition: SupermarketDefinition = {
    slug: 'froiz',
    name: 'Froiz',
    color: '#4BA82E',
  };
  private readonly logger = new Logger(FroizAdapter.name);
  private readonly ua = pickUserAgent();

  async fetchProducts(): Promise<RawProduct[]> {
    // Sprint 221: observability por dropout cause (paridade Eroski S220 /
    // Aldi S219 / Mercadona S217). Expõe por que tiles não viraram produto
    // final — permite debugar yield baixo sem pedir shell prod.
    const dropouts = {
      sitemapEmpty: 0,
      categoryFetchFail: 0,
      categoryNoTiles: 0,
      tileNoName: 0,
      tileNoPrice: 0,
      tileBadPrice: 0,
      tileNoId: 0,
      tileDuplicate: 0,
    };

    const categoryUrls = await this.loadCategoryUrls();
    if (categoryUrls.length === 0) {
      dropouts.sitemapEmpty = 1;
      throw new Error(
        'Froiz: 0 categorias no sitemap — CDN block ou sitemap vazio (ver logs loadCategoryUrls)',
      );
    }

    const seen = new Set<string>();
    const products: RawProduct[] = [];
    const slice = categoryUrls.slice(0, resolveMaxCategories());
    const errors: string[] = [];
    let fetchedCategories = 0;

    for (const url of slice) {
      try {
        const html = await this.fetchHtml(url);
        if (!html) {
          dropouts.categoryFetchFail += 1;
          errors.push(`${url}: fetchHtml null (CDN block ou timeout)`);
          continue;
        }
        fetchedCategories += 1;
        const extracted = this.extractFromCategory(html, dropouts, seen);
        if (extracted.rawTiles === 0) {
          dropouts.categoryNoTiles += 1;
        }
        for (const raw of extracted.products) {
          products.push(raw);
        }
      } catch (error) {
        const msg = error instanceof Error ? error.message : String(error);
        this.logger.error(`Froiz category "${url}" falhou: ${msg}`);
        errors.push(`${url}: ${msg}`);
      }
    }

    if (products.length === 0 && errors.length > 0) {
      throw new Error(
        `Froiz: 0 produtos em ${slice.length} categorias · últimos erros: ${errors.slice(-3).join(' | ')}`,
      );
    }

    this.logger.log(
      `Froiz: ${products.length} produtos coletados (${fetchedCategories}/${slice.length} categorias ok) · dropouts fetch=${dropouts.categoryFetchFail} notiles=${dropouts.categoryNoTiles} noname=${dropouts.tileNoName} noprice=${dropouts.tileNoPrice} badprice=${dropouts.tileBadPrice} noid=${dropouts.tileNoId} dup=${dropouts.tileDuplicate}`,
    );
    return products;
  }

  private async loadCategoryUrls(): Promise<string[]> {
    // Sprint 275 (ADR 0092): Froiz CDN agora retorna 403 em
    // supermercado.froiz.com/sitemap.xml para IP datacenter Render
    // (prod logs 2026-12-01 05:00 UTC: "Froiz bareFetch sitemap status=403"
    // disparado em todas as 3 tentativas repeat:* do cron weekly · S267
    // ADR 0078 diagnose preliminar · sync morto 8d). Pattern igual Eroski
    // S268 ADR 0079.
    let xml = await this.bareFetch(SITEMAP_URL, 'application/xml, text/xml');
    let source = SITEMAP_URL;
    if ((!xml || !xml.includes('<loc>')) && process.env.SCRAPINGBEE_API_KEY) {
      this.logger.warn(
        `Froiz: sitemap bareFetch inválido (len=${xml?.length ?? 0}) · tentando ScrapingBee residential proxy (S275 ADR 0092)`,
      );
      const bee = await this.scrapingBeeFetch(SITEMAP_URL);
      if (bee && bee.includes('<loc>')) {
        xml = bee;
        source = `${SITEMAP_URL} (via ScrapingBee)`;
      }
    }
    if (!xml) {
      this.logger.warn('Froiz: sitemap body null após fallback');
      return [];
    }
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    const cats = locs.filter((u) => !u.includes('/product/'));
    const filtered = cats.filter((u) => {
      try {
        const path = new URL(u).pathname;
        const depth = path.split('/').filter(Boolean).length;
        return LEAF_DEPTHS.has(depth);
      } catch {
        return false;
      }
    });
    this.logger.log(
      `Froiz sitemap source=${source} xmlLen=${xml.length} totalLocs=${locs.length} categoriasLeaf=${filtered.length}`,
    );
    return filtered;
  }

  /**
   * Fetch minimalista pra sitemap — só UA + Accept. Alguns CDNs filtram
   * requests datacenter com Sec-Fetch-* headers XHR-like default do
   * politeFetchRaw.
   */
  private async bareFetch(url: string, accept: string): Promise<string | null> {
    try {
      const response = await fetch(url, {
        headers: {
          'User-Agent': this.ua,
          Accept: accept,
          'Accept-Language': 'es-ES,es;q=0.9',
        },
      });
      if (!response.ok) {
        this.logger.warn(`Froiz bareFetch ${url} status=${response.status}`);
        return null;
      }
      return await response.text();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Froiz bareFetch ${url} erro: ${msg}`);
      return null;
    }
  }

  /**
   * Sprint 275 (ADR 0092): residential proxy fallback via ScrapingBee.
   * Chamado só quando bareFetch sitemap.xml retornou 403 (datacenter block).
   * Scoped sitemap-only · 1 call/semana · ~4/mês dentro ScrapingBee free
   * 1000/mês. Combinado com Eroski (~30/mês) + Froiz (~4/mês) = ~34/mês
   * total; margem larga preservada.
   * Retorna null se env não configurada OU chamada falhar (cota, 500, etc).
   */
  private async scrapingBeeFetch(url: string): Promise<string | null> {
    const key = process.env.SCRAPINGBEE_API_KEY;
    if (!key) return null;
    try {
      const params = new URLSearchParams({
        api_key: key,
        url,
        render_js: 'false',
        premium_proxy: 'true',
        country_code: 'es',
      });
      const response = await fetch(
        `https://app.scrapingbee.com/api/v1/?${params}`,
        { signal: AbortSignal.timeout(30000) },
      );
      if (!response.ok) {
        this.logger.warn(
          `Froiz ScrapingBee ${url} status=${response.status}`,
        );
        return null;
      }
      return response.text();
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Froiz ScrapingBee ${url} erro: ${msg}`);
      return null;
    }
  }

  private async fetchHtml(url: string): Promise<string | null> {
    try {
      const result = await politeFetchRaw<string>(url, {
        userAgent: this.ua,
        referer: `${BASE}/`,
        accept: 'text/html,application/xhtml+xml',
        minJitterMs: 1000,
        maxJitterMs: 3000,
      });
      if (result.status !== 200 || typeof result.body !== 'string') {
        this.logger.warn(`Froiz fetch ${url} status=${result.status}`);
        return null;
      }
      return result.body;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      this.logger.warn(`Froiz fetch ${url} erro: ${msg}`);
      return null;
    }
  }

  private extractFromCategory(
    html: string,
    dropouts: {
      tileNoName: number;
      tileNoPrice: number;
      tileBadPrice: number;
      tileNoId: number;
      tileDuplicate: number;
    },
    seen: Set<string>,
  ): { products: RawProduct[]; rawTiles: number } {
    const $ = cheerio.load(html);
    const products: RawProduct[] = [];
    let rawTiles = 0;
    $('.product-grid .product').each((_, el) => {
      rawTiles += 1;
      const card = $(el);
      const name = card.find('.name').last().text().trim();
      if (!name) {
        dropouts.tileNoName += 1;
        return;
      }
      const priceSpans = card
        .find('.price span')
        .toArray()
        .map((e) => this.parsePrice($(e).text()))
        .filter((v): v is number => v != null);
      const onPromotion = card.find('.offer').text().trim().length > 0;

      if (priceSpans.length === 0) {
        dropouts.tileNoPrice += 1;
        return;
      }

      let current: number | null = null;
      let previous: number | null = null;
      if (onPromotion && priceSpans.length >= 2) {
        // em promoção: [previous, current]
        previous = priceSpans[0];
        current = priceSpans[1];
      } else {
        current = priceSpans[0];
      }
      if (current == null || !Number.isFinite(current) || current <= 0) {
        dropouts.tileBadPrice += 1;
        return;
      }

      const img = card.find('img').attr('src') ?? null;
      const { packageSize, packageUnit, comparisonUnit } =
        this.parsePackage(name);
      const externalId = this.normalizeId(name);
      if (!externalId) {
        dropouts.tileNoId += 1;
        return;
      }
      if (seen.has(externalId)) {
        dropouts.tileDuplicate += 1;
        return;
      }
      seen.add(externalId);

      products.push({
        externalId,
        name,
        brand: null,
        ean: null,
        categoryHint: null,
        imageUrl: img,
        packageSize,
        packageUnit,
        comparisonUnit,
        price: Math.round(current * 100) / 100,
        onPromotion,
        previousPrice:
          previous != null && Number.isFinite(previous) ? previous : null,
        isAvailable: true,
      });
    });
    return { products, rawTiles };
  }

  private parsePrice(text: string): number | null {
    // "1,49 €" OR "1,49&nbsp;€" (NBSP já decodificado pela Cheerio).
    const m = text.replace(/ /g, ' ').match(/(\d+(?:[.,]\d+)?)\s*€/);
    if (!m) return null;
    const v = parseFloat(m[1].replace(',', '.'));
    return Number.isFinite(v) && v > 0 ? v : null;
  }

  private parsePackage(name: string): {
    packageSize: number;
    packageUnit: RawPackageUnit;
    comparisonUnit: RawPackageUnit;
  } {
    // Multi-pack: "pack 3", "3x100 g"
    const packMatch = name.match(
      /(\d+)\s*(?:x|×)\s*(\d+(?:[.,]\d+)?)\s*(l|ml|kg|g|gr)\b/i,
    );
    if (packMatch) {
      const count = parseInt(packMatch[1], 10);
      const each = parseFloat(packMatch[2].replace(',', '.'));
      const unit = this.unitFromToken(packMatch[3]);
      if (count > 0 && Number.isFinite(each) && each > 0 && unit) {
        return {
          packageSize: Math.round(count * each * 1000) / 1000,
          packageUnit: unit,
          comparisonUnit: this.toComparison(unit),
        };
      }
    }
    const single = name.match(/(\d+(?:[.,]\d+)?)\s*(l|ml|kg|g|gr)\b/i);
    if (single) {
      const value = parseFloat(single[1].replace(',', '.'));
      const unit = this.unitFromToken(single[2]);
      if (Number.isFinite(value) && value > 0 && unit) {
        return {
          packageSize: value,
          packageUnit: unit,
          comparisonUnit: this.toComparison(unit),
        };
      }
    }
    return { packageSize: 1, packageUnit: 'UNIT', comparisonUnit: 'UNIT' };
  }

  private unitFromToken(token: string): RawPackageUnit | null {
    switch (token.toLowerCase()) {
      case 'l':
        return 'LITER';
      case 'ml':
        return 'MILLILITER';
      case 'kg':
        return 'KILOGRAM';
      case 'g':
      case 'gr':
        return 'GRAM';
      default:
        return null;
    }
  }

  private toComparison(unit: RawPackageUnit): RawPackageUnit {
    if (unit === 'LITER' || unit === 'MILLILITER') return 'LITER';
    if (unit === 'KILOGRAM' || unit === 'GRAM') return 'KILOGRAM';
    return 'UNIT';
  }

  /** Sem EAN e sem product-id estável no DOM. ID derivado do nome
   * (normalizado) pra dedup dentro do run. Match com Product no DB
   * acontece via normalizedName no CatalogSyncService (S116). */
  private normalizeId(name: string): string | null {
    const slug = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
    return slug.length > 0 ? slug : null;
  }
}
