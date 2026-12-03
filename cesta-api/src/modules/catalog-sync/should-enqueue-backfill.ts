/**
 * Sprint 263c (ADR 0070 follow-up) — decide se vale enfileirar job
 * backfill-image pro produto após sync do adapter.
 *
 * Contexto: catalog-sync enfileira `from-source` sempre que o produto
 * ainda não aponta pra URL managed (R2). Pós-S263 (DIA hotlink),
 * 2308 produtos DIA têm `imageUrl == sourceImageUrl == www.dia.es/...`
 * (CDN serve direto ao browser). O worker baixaria 403 em IP
 * datacenter e queimaria Render KV + minutos GHA por sync.
 *
 * Skip quando:
 *   (a) **alreadyHotlinked**: `product.imageUrl === rawImageUrl` — já
 *       salvo apontando pra mesma origem · nada a fazer.
 *   (b) **imageFailCount >= 5**: produto no backoff permanente (incluindo
 *       os DIA 403 residuais pós S262 bump) · retentar é fútil.
 */
export interface BackfillCandidateSnapshot {
  imageUrl: string | null;
  imageFailCount: number | null;
}

export const BACKFILL_FAIL_THRESHOLD = 5;

export function shouldEnqueueBackfill(
  product: BackfillCandidateSnapshot,
  rawImageUrl: string,
): boolean {
  if (!rawImageUrl) return false;
  // (a) hotlink já em vigor
  if (product.imageUrl !== null && product.imageUrl === rawImageUrl) {
    return false;
  }
  // (b) backoff permanente
  const fc = product.imageFailCount ?? 0;
  if (fc >= BACKFILL_FAIL_THRESHOLD) return false;
  return true;
}
