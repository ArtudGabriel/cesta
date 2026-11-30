/**
 * Sprint 254 (ADR 0057) — gatilho + reconciliação Tesseract × OCR.space.
 * Unit specs sem DI (fns puros). Cobrem Boss direction 2026-11-30:
 * relaxed items check (≥3 + >10%), payment comparison (0.01€),
 * reconciliation scoring, both_failed needs_review.
 */
import {
  evaluateTrigger,
  reconcile,
  scoreResult,
  sumItems,
} from './ocr-reconcile';
import type { ParsedReceipt } from './receipt-parser';

function makeParsed(opts: Partial<ParsedReceipt> = {}): ParsedReceipt {
  return {
    supermarketSlug: opts.supermarketSlug ?? null,
    purchaseDate: opts.purchaseDate ?? null,
    total: opts.total ?? null,
    items: opts.items ?? [],
    paymentValue: opts.paymentValue ?? null,
  };
}

function makeItems(totals: number[]): ParsedReceipt['items'] {
  return totals.map((t, i) => ({
    rawText: `item${i}`,
    normalizedName: `item-${i}`,
    quantity: 1,
    unitPrice: t,
    total: t,
    categoryHint: null,
  }));
}

describe('evaluateTrigger — Sprint 254', () => {
  it('total null → total_missing', () => {
    expect(evaluateTrigger(makeParsed({ total: null }))).toBe('total_missing');
  });

  it('items < 3 NÃO dispara items_ne mesmo com diff grande', () => {
    const parsed = makeParsed({ total: 10, items: makeItems([1, 2]) });
    // sum = 3, diff 7, relativo 70% — mas items < 3 bloqueia gatilho
    expect(evaluateTrigger(parsed)).toBe('none');
  });

  it('items ≥ 3 + diff ≤ 10% → none (consistente)', () => {
    const parsed = makeParsed({
      total: 10,
      items: makeItems([3, 3, 3.5]), // sum 9.5, diff 5%
    });
    expect(evaluateTrigger(parsed)).toBe('none');
  });

  it('items ≥ 3 + diff > 10% → items_ne', () => {
    const parsed = makeParsed({
      total: 10,
      items: makeItems([1, 1, 1]), // sum 3, diff 70%
    });
    expect(evaluateTrigger(parsed)).toBe('items_ne');
  });

  it('payment diff > 0.01€ → payment_ne', () => {
    const parsed = makeParsed({
      total: 10,
      paymentValue: 10.05, // diff 0.05
    });
    expect(evaluateTrigger(parsed)).toBe('payment_ne');
  });

  it('payment diff ≤ 0.01€ → none', () => {
    const parsed = makeParsed({ total: 10, paymentValue: 10.0 });
    expect(evaluateTrigger(parsed)).toBe('none');
  });

  it('todas 3 checagens passam → none', () => {
    const parsed = makeParsed({
      total: 10,
      items: makeItems([3, 3, 4]), // sum 10
      paymentValue: 10,
    });
    expect(evaluateTrigger(parsed)).toBe('none');
  });

  it('precedência: total_missing antes de items_ne antes de payment_ne', () => {
    // total null → total_missing mesmo com items OK
    const p1 = makeParsed({ total: null, paymentValue: 10 });
    expect(evaluateTrigger(p1)).toBe('total_missing');
    // total ok mas items off → items_ne antes de olhar payment
    const p2 = makeParsed({
      total: 10,
      items: makeItems([1, 1, 1]),
      paymentValue: 99,
    });
    expect(evaluateTrigger(p2)).toBe('items_ne');
  });
});

describe('scoreResult — Sprint 254', () => {
  it('total null → -1', () => {
    expect(scoreResult(makeParsed({ total: null }))).toBe(-1);
  });

  it('total + items + payment OK → 3', () => {
    const parsed = makeParsed({
      total: 10,
      items: makeItems([3, 3, 4]),
      paymentValue: 10,
    });
    expect(scoreResult(parsed)).toBe(3);
  });

  it('só total → 1', () => {
    expect(scoreResult(makeParsed({ total: 10 }))).toBe(1);
  });

  it('total + payment match, items off → 2', () => {
    const parsed = makeParsed({
      total: 10,
      items: makeItems([1, 1, 1]), // off
      paymentValue: 10,
    });
    expect(scoreResult(parsed)).toBe(2);
  });
});

describe('reconcile — Sprint 254', () => {
  it('fallback null → fica Tesseract (fast path)', () => {
    const tess = makeParsed({ total: 10, paymentValue: 10 });
    const r = reconcile(tess, null, 'none');
    expect(r.provider).toBe('tesseract');
    expect(r.fallbackReason).toBe('none');
    expect(r.needsReview).toBe(false);
    expect(r.winner).toBe(tess);
  });

  it('fallback null + trigger fired → fallbackReason carrega motivo', () => {
    const tess = makeParsed({ total: 10 });
    const r = reconcile(tess, null, 'items_ne');
    expect(r.fallbackReason).toBe('items_ne');
    expect(r.provider).toBe('tesseract');
  });

  it('ambos com total mas fallback score maior → fallback vence', () => {
    const tess = makeParsed({ total: 10 }); // score 1
    const fb = makeParsed({
      total: 10,
      items: makeItems([3, 3, 4]),
      paymentValue: 10,
    }); // score 3
    const r = reconcile(tess, fb, 'items_ne');
    expect(r.provider).toBe('ocrspace');
    expect(r.winner).toBe(fb);
    expect(r.needsReview).toBe(false);
  });

  it('tie score + Tesseract total != null → Tesseract primário (both)', () => {
    const tess = makeParsed({ total: 10, paymentValue: 10 });
    const fb = makeParsed({ total: 10, paymentValue: 10 });
    const r = reconcile(tess, fb, 'items_ne');
    expect(r.provider).toBe('both');
    expect(r.winner).toBe(tess);
  });

  it('Tesseract total null + fallback total ok → fallback vence', () => {
    const tess = makeParsed({ total: null });
    const fb = makeParsed({ total: 10 });
    const r = reconcile(tess, fb, 'total_missing');
    expect(r.provider).toBe('ocrspace');
    expect(r.winner).toBe(fb);
  });

  it('ambos score -1 (total null) → both_failed + needsReview', () => {
    const tess = makeParsed({ total: null });
    const fb = makeParsed({ total: null });
    const r = reconcile(tess, fb, 'total_missing');
    expect(r.provider).toBe('both');
    expect(r.fallbackReason).toBe('both_failed');
    expect(r.needsReview).toBe(true);
  });
});

describe('sumItems — Sprint 254', () => {
  it('items vazios → 0', () => {
    expect(sumItems(makeParsed({ items: [] }))).toBe(0);
  });
  it('soma items.total', () => {
    expect(sumItems(makeParsed({ items: makeItems([1.5, 2.5, 3]) }))).toBe(7);
  });
});
