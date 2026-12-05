// Sprint 278 (ADR 0095) — frescor diário per-supermarket.
//
// Antes: `PRICE_STALE_THRESHOLD_HOURS` global (48h default) marca stale
// qualquer price sem update recente. Problema: Froiz é weekly (cron terça
// 06:00 CET · 168h cycle) · stale com threshold 48h flipa SEMPRE true
// imediatamente após 2 dias sem run, mesmo que Froiz tenha rodado conforme
// esperado. Resultado prod 2026-11-27: Froiz 3/3 lastSyncedAt 12d, coluna
// isStale=false (Boss report ADR 0078 preliminar).
//
// Depois: threshold por slug baseado em cadência do cron (S225 ADR 0033
// MASTER_SCHEDULE):
//   - Diário (mercadona/dia/eroski/lidl/aldi): 48h (2 ciclos de tolerância)
//   - Semanal (froiz): 192h ≈ 8 dias (1.14 ciclos · 1 miss aceito antes de
//     stale)
//   - Retired (carrefour/alcampo): 48h global (fallback · super não sync
//     mas prices retidas na DB · stale esperado enquanto não removido ·
//     ver S270 ADR 0091 que esconde alcampo)
//   - Unknown slug: fallback env `PRICE_STALE_THRESHOLD_HOURS` default 48h.

import { DAILY_SYNC_SLUGS, WEEKLY_SYNC_SLUGS } from '../catalog-sync.schedule';

const HOUR_MS = 60 * 60 * 1000;

const DEFAULT_DAILY_HOURS = 48;
const DEFAULT_WEEKLY_HOURS = 192; // 8 dias · 1.14 ciclos semanais

export function parseEnvHours(
  raw: string | number | undefined,
  fallback: number,
): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = typeof raw === 'number' ? raw : Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : fallback;
}

const DAILY_THRESHOLD_HOURS = parseEnvHours(
  process.env.PRICE_STALE_THRESHOLD_HOURS,
  DEFAULT_DAILY_HOURS,
);
const WEEKLY_THRESHOLD_HOURS = parseEnvHours(
  process.env.PRICE_STALE_THRESHOLD_HOURS_WEEKLY,
  DEFAULT_WEEKLY_HOURS,
);

const DAILY_SET: ReadonlySet<string> = new Set(DAILY_SYNC_SLUGS);
const WEEKLY_SET: ReadonlySet<string> = new Set(WEEKLY_SYNC_SLUGS);

/**
 * Hora limite pra considerar price stale, em HORAS, pro supermarket slug.
 * null → produto sem slug conhecido · caller aplica fallback global.
 */
export function getStaleThresholdHoursForSlug(
  slug: string | null | undefined,
): number {
  if (!slug) return DAILY_THRESHOLD_HOURS;
  if (WEEKLY_SET.has(slug)) return WEEKLY_THRESHOLD_HOURS;
  if (DAILY_SET.has(slug)) return DAILY_THRESHOLD_HOURS;
  // Retired OR unknown → cai no default diário. Alcampo/Carrefour
  // (RETIRED_SLUGS) terão prices stale quase sempre, o que é o comportamento
  // desejado (user sabe que preço é velho).
  return DAILY_THRESHOLD_HOURS;
}

export function getStaleThresholdMsForSlug(
  slug: string | null | undefined,
): number {
  return getStaleThresholdHoursForSlug(slug) * HOUR_MS;
}

// Test-only. Snapshot dos thresholds effective pra debug.
export function __getThresholdsForTest(): {
  daily: number;
  weekly: number;
} {
  return { daily: DAILY_THRESHOLD_HOURS, weekly: WEEKLY_THRESHOLD_HOURS };
}
