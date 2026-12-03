import { shouldEnqueueBackfill, BACKFILL_FAIL_THRESHOLD } from './should-enqueue-backfill';

describe('shouldEnqueueBackfill (Sprint 263c ADR 0070 follow-up)', () => {
  const RAW_DIA_URL = 'https://www.dia.es/product_images/1243/1243_ISO_0_ES.jpg';
  const RAW_MERC_URL = 'https://prod-mercadona.imgix.net/images/abc.jpg';

  it('skipa quando product.imageUrl === rawImageUrl (DIA hotlink)', () => {
    const product = { imageUrl: RAW_DIA_URL, imageFailCount: 0 };
    expect(shouldEnqueueBackfill(product, RAW_DIA_URL)).toBe(false);
  });

  it('skipa quando imageFailCount >= 5 (backoff permanente)', () => {
    const product = {
      imageUrl: null,
      imageFailCount: BACKFILL_FAIL_THRESHOLD,
    };
    expect(shouldEnqueueBackfill(product, RAW_DIA_URL)).toBe(false);
  });

  it('skipa quando imageFailCount > 5', () => {
    const product = { imageUrl: null, imageFailCount: 10 };
    expect(shouldEnqueueBackfill(product, RAW_DIA_URL)).toBe(false);
  });

  it('enfileira quando imageUrl diferente E failCount < 5', () => {
    const product = { imageUrl: null, imageFailCount: 0 };
    expect(shouldEnqueueBackfill(product, RAW_MERC_URL)).toBe(true);
  });

  it('enfileira quando imageUrl é URL R2 antiga E raw mudou (migration path)', () => {
    const product = {
      imageUrl: 'https://pub.r2.dev/products/old-key.jpg',
      imageFailCount: 0,
    };
    expect(shouldEnqueueBackfill(product, RAW_MERC_URL)).toBe(true);
  });

  it('enfileira quando failCount = 4 (ainda sob threshold)', () => {
    const product = { imageUrl: null, imageFailCount: 4 };
    expect(shouldEnqueueBackfill(product, RAW_DIA_URL)).toBe(true);
  });

  it('skipa quando rawImageUrl vazio', () => {
    const product = { imageUrl: null, imageFailCount: 0 };
    expect(shouldEnqueueBackfill(product, '')).toBe(false);
  });

  it('aceita imageFailCount null (produto antigo pré-S262) como 0', () => {
    const product = { imageUrl: null, imageFailCount: null };
    expect(shouldEnqueueBackfill(product, RAW_DIA_URL)).toBe(true);
  });

  it('S263c scenario real: product.imageUrl == hotlink DIA + failCount=0 → skipa', () => {
    const product = { imageUrl: RAW_DIA_URL, imageFailCount: 0 };
    expect(shouldEnqueueBackfill(product, RAW_DIA_URL)).toBe(false);
  });

  it('S263c scenario real: DIA 403 residual pós S262 bump failCount=5 → skipa', () => {
    const product = { imageUrl: null, imageFailCount: 5 };
    expect(shouldEnqueueBackfill(product, RAW_DIA_URL)).toBe(false);
  });
});
