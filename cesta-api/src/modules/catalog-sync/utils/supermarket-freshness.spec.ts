import {
  __getThresholdsForTest,
  getStaleThresholdHoursForSlug,
  getStaleThresholdMsForSlug,
  parseEnvHours,
} from './supermarket-freshness';

describe('supermarket-freshness (S278 ADR 0095)', () => {
  it('parseEnvHours: raw válido → Math.floor(n)', () => {
    expect(parseEnvHours('24', 48)).toBe(24);
    expect(parseEnvHours('24.9', 48)).toBe(24);
    expect(parseEnvHours(72, 48)).toBe(72);
  });

  it('parseEnvHours: raw ausente/vazio → fallback', () => {
    expect(parseEnvHours(undefined, 48)).toBe(48);
    expect(parseEnvHours('', 48)).toBe(48);
  });

  it('parseEnvHours: raw inválido/neg → fallback', () => {
    expect(parseEnvHours('abc', 48)).toBe(48);
    expect(parseEnvHours('0', 48)).toBe(48);
    expect(parseEnvHours('-5', 48)).toBe(48);
  });

  it('slug diário (mercadona/dia/eroski/lidl/aldi) → 48h default', () => {
    expect(getStaleThresholdHoursForSlug('mercadona')).toBe(48);
    expect(getStaleThresholdHoursForSlug('dia')).toBe(48);
    expect(getStaleThresholdHoursForSlug('eroski')).toBe(48);
    expect(getStaleThresholdHoursForSlug('lidl')).toBe(48);
    expect(getStaleThresholdHoursForSlug('aldi')).toBe(48);
  });

  it('slug semanal (froiz) → 192h ≈ 8 dias', () => {
    expect(getStaleThresholdHoursForSlug('froiz')).toBe(192);
  });

  it('slug retired (alcampo/carrefour) → 48h default', () => {
    // Retired prices stale rapidamente · comportamento desejado pro user.
    expect(getStaleThresholdHoursForSlug('alcampo')).toBe(48);
    expect(getStaleThresholdHoursForSlug('carrefour')).toBe(48);
  });

  it('slug desconhecido OR null → 48h fallback', () => {
    expect(getStaleThresholdHoursForSlug('generico')).toBe(48);
    expect(getStaleThresholdHoursForSlug(null)).toBe(48);
    expect(getStaleThresholdHoursForSlug(undefined)).toBe(48);
    expect(getStaleThresholdHoursForSlug('')).toBe(48);
  });

  it('ms = hours × 3600_000', () => {
    expect(getStaleThresholdMsForSlug('mercadona')).toBe(48 * 60 * 60 * 1000);
    expect(getStaleThresholdMsForSlug('froiz')).toBe(192 * 60 * 60 * 1000);
  });

  it('__getThresholdsForTest expõe daily+weekly', () => {
    const t = __getThresholdsForTest();
    expect(t.daily).toBe(48);
    expect(t.weekly).toBe(192);
  });
});
