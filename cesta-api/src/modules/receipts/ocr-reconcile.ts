/**
 * Sprint 254 (ADR 0057) — gatilho de fallback + reconciliação Tesseract
 * × OCR.space. Isolado em util pra testabilidade (processor spec cobre
 * só integração).
 *
 * Boss direction 2026-11-30: gatilho dispara OCR.space quando:
 *   (a) parser não acha `total` → "total_missing"
 *   (b) items parse inconsistente (≥3 items + diff > 10%) → "items_ne"
 *   (c) linha pagamento != total (diff > 0.01€) → "payment_ne"
 *
 * Reconciliação: ambos retornam → vence o que passa mais checagens.
 * Tie + Tesseract total != null → Tesseract (primário). Ambos score -1
 * (total null) → marca `both_failed`, `needsReview=true`.
 */
import type { ParsedReceipt } from './receipt-parser';

export type FallbackReason =
  | 'none'
  | 'total_missing'
  | 'items_ne'
  | 'payment_ne'
  | 'both_failed';

export type OcrProvider = 'tesseract' | 'ocrspace' | 'both';

export interface ReconcileResult {
  provider: OcrProvider;
  fallbackReason: FallbackReason;
  winner: ParsedReceipt;
  needsReview: boolean;
}

const PAYMENT_EPS = 0.01;
const ITEMS_MIN_COUNT = 3;
const ITEMS_RELATIVE_THRESHOLD = 0.10;

/**
 * Soma dos items.total parseados. Usa só items com total plausível
 * (parser já filtra total > 0 && total < 10k). Retorna 0 se items vazio
 * (caller trata separadamente).
 */
export function sumItems(parsed: ParsedReceipt): number {
  return parsed.items.reduce((s, i) => s + i.total, 0);
}

/**
 * Avalia 3 gatilhos. Retorna "none" quando TODOS passam.
 */
export function evaluateTrigger(parsed: ParsedReceipt): FallbackReason {
  if (parsed.total == null) return 'total_missing';
  const items = parsed.items;
  if (items.length >= ITEMS_MIN_COUNT) {
    const itemsSum = sumItems(parsed);
    const relDiff = Math.abs(parsed.total - itemsSum) / parsed.total;
    if (relDiff > ITEMS_RELATIVE_THRESHOLD) return 'items_ne';
  }
  if (
    parsed.paymentValue != null &&
    Math.abs(parsed.total - parsed.paymentValue) > PAYMENT_EPS
  ) {
    return 'payment_ne';
  }
  return 'none';
}

/**
 * Score por quantas checagens o resultado passa. -1 se total null.
 * Checagens: total exists (+1) · items consistent (+1) · payment match (+1).
 * Max 3; min -1. Score maior = mais confiável.
 */
export function scoreResult(parsed: ParsedReceipt): number {
  if (parsed.total == null) return -1;
  let s = 1;
  const items = parsed.items;
  if (items.length >= ITEMS_MIN_COUNT) {
    const itemsSum = sumItems(parsed);
    const relDiff = Math.abs(parsed.total - itemsSum) / parsed.total;
    if (relDiff <= ITEMS_RELATIVE_THRESHOLD) s += 1;
  }
  if (
    parsed.paymentValue != null &&
    Math.abs(parsed.total - parsed.paymentValue) <= PAYMENT_EPS
  ) {
    s += 1;
  }
  return s;
}

/**
 * Reconcilia Tesseract + OCR.space. `tess` sempre fornecido (primário);
 * `fallback` nulo quando OCR.space não foi chamado (ex: `trigger === 'none'`).
 *
 * Decisão:
 * - `fallback == null` → fica Tesseract (fast path, trigger none).
 * - ambos retornam total: score maior ganha; tie + Tesseract total != null
 *   → Tesseract primário.
 * - ambos score -1 (total null) → marca `both_failed` + `needsReview=true`,
 *   retorna Tesseract (menor erro) como winner "formal" mas needsReview
 *   bloqueia UI de confiar nos campos.
 */
export function reconcile(
  tess: ParsedReceipt,
  fallback: ParsedReceipt | null,
  trigger: FallbackReason,
): ReconcileResult {
  if (fallback == null) {
    return {
      provider: 'tesseract',
      fallbackReason: trigger === 'none' ? 'none' : trigger,
      winner: tess,
      needsReview: false,
    };
  }

  const tessScore = scoreResult(tess);
  const fbScore = scoreResult(fallback);

  // Ambos sem total → both_failed
  if (tessScore === -1 && fbScore === -1) {
    return {
      provider: 'both',
      fallbackReason: 'both_failed',
      winner: tess, // retorna tesseract só pra ter shape; needsReview bloqueia UI
      needsReview: true,
    };
  }

  // Fallback vence (score estritamente maior OU Tesseract total null)
  if (fbScore > tessScore || (tessScore === -1 && fbScore >= 0)) {
    return {
      provider: 'ocrspace',
      fallbackReason: trigger,
      winner: fallback,
      needsReview: false,
    };
  }

  // Tie ou Tesseract ganha: fica Tesseract primário
  return {
    provider: 'both',
    fallbackReason: trigger,
    winner: tess,
    needsReview: false,
  };
}
