// Sprint 276 (ADR 0093) — ScrapingBee centralized fetcher com contador + teto
// duro.
//
// Antes: cada adapter (Eroski S268 ADR 0079 + Froiz S275 ADR 0092 + futuro
// backfill-images S276) tinha seu próprio `fetch` inline chamando
// scrapingbee.com. Sem contador global, cota free 1000/mês podia estourar
// silenciosamente (ScrapingBee free tier → paid auto se sem atenção).
//
// Agora: `scrapingBeeFetch()` central aplica:
//   1. Gate `SCRAPINGBEE_API_KEY` ausente → retorna null (fallback opt-in).
//   2. Daily counter in-memory (reset no boot · se restarta várias vezes/dia,
//      cada processo tem sua janela — mas cota real é mensal 1000 e uso
//      projetado ~34/mês longe do limite).
//   3. Hard cap env `SCRAPINGBEE_MAX_CALLS_PER_DAY` (default 50). Chamadas
//      além do teto retornam null sem HTTP request · log warn + Sentry ping
//      (futuro). Previne runaway (ex: backfill-images desbloqueado bate
//      centenas de calls em minutos).
//
// Uso:
//   const xml = await scrapingBeeFetch(url, { timeoutMs: 30000 });
//   if (!xml) fallback or fail
//
// Testabilidade: `__resetCounterForTest()` + `__getCounterForTest()` expõem
// state pra specs sem mexer em singleton externo.

import { Logger } from '@nestjs/common';

const logger = new Logger('ScrapingBee');

const DEFAULT_MAX_PER_DAY = 50;

interface Counter {
  dayKey: string; // YYYY-MM-DD UTC
  calls: number;
}

let counter: Counter = { dayKey: todayKey(), calls: 0 };

function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

function maxPerDay(): number {
  const raw = process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY;
  if (!raw) return DEFAULT_MAX_PER_DAY;
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_MAX_PER_DAY;
}

function rollWindow(): void {
  const today = todayKey();
  if (counter.dayKey !== today) {
    counter = { dayKey: today, calls: 0 };
  }
}

export interface ScrapingBeeOptions {
  /** Timeout de fetch em ms. Default 30s. */
  timeoutMs?: number;
  /** Habilita render_js (SPA). Default false. */
  renderJs?: boolean;
  /** Country code pro residential proxy. Default 'es'. */
  countryCode?: string;
  /** Label pra log e contador segmentado (ex: 'eroski-sitemap'). */
  label?: string;
}

/**
 * Fetch via ScrapingBee residential proxy com cap global diário.
 * Retorna body como string, ou null em:
 *   - SCRAPINGBEE_API_KEY ausente (sem telemetria)
 *   - cap diário atingido (warn + null)
 *   - fetch 4xx/5xx (warn + null)
 *   - timeout/network (warn + null)
 *
 * Importante: count é incrementado ANTES do HTTP request (conservador
 * pro cap — chamada que falha ainda conta porque ScrapingBee pode
 * ter cobrado a consulta mesmo em erro).
 */
export async function scrapingBeeFetch(
  url: string,
  options: ScrapingBeeOptions = {},
): Promise<string | null> {
  const key = process.env.SCRAPINGBEE_API_KEY;
  if (!key) return null;

  rollWindow();
  const cap = maxPerDay();
  if (counter.calls >= cap) {
    logger.warn(
      `cap hit: ${counter.calls}/${cap} calls today (${counter.dayKey}) · recusando ${options.label ?? url}`,
    );
    return null;
  }
  counter.calls += 1;

  const {
    timeoutMs = 30_000,
    renderJs = false,
    countryCode = 'es',
    label,
  } = options;

  const params = new URLSearchParams({
    api_key: key,
    url,
    render_js: renderJs ? 'true' : 'false',
    premium_proxy: 'true',
    country_code: countryCode,
  });

  try {
    const response = await fetch(
      `https://app.scrapingbee.com/api/v1/?${params}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!response.ok) {
      logger.warn(
        `${label ?? url} status=${response.status} (counter ${counter.calls}/${cap})`,
      );
      return null;
    }
    logger.log(
      `${label ?? url} ok (counter ${counter.calls}/${cap})`,
    );
    return await response.text();
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.warn(
      `${label ?? url} erro: ${msg} (counter ${counter.calls}/${cap})`,
    );
    return null;
  }
}

/**
 * Variante binary: retorna Buffer. Conta no mesmo counter + cap. Usado pra
 * backfill-images quando CDN datacenter bloqueia download direto (ex:
 * Eroski 403 em sourceImageUrl · coverage 3.7% baseline).
 */
export async function scrapingBeeFetchBinary(
  url: string,
  options: ScrapingBeeOptions = {},
): Promise<Buffer | null> {
  const key = process.env.SCRAPINGBEE_API_KEY;
  if (!key) return null;

  rollWindow();
  const cap = maxPerDay();
  if (counter.calls >= cap) {
    logger.warn(
      `cap hit: ${counter.calls}/${cap} calls today (${counter.dayKey}) · recusando binary ${options.label ?? url}`,
    );
    return null;
  }
  counter.calls += 1;

  const {
    timeoutMs = 30_000,
    renderJs = false,
    countryCode = 'es',
    label,
  } = options;

  const params = new URLSearchParams({
    api_key: key,
    url,
    render_js: renderJs ? 'true' : 'false',
    premium_proxy: 'true',
    country_code: countryCode,
  });

  try {
    const response = await fetch(
      `https://app.scrapingbee.com/api/v1/?${params}`,
      { signal: AbortSignal.timeout(timeoutMs) },
    );
    if (!response.ok) {
      logger.warn(
        `binary ${label ?? url} status=${response.status} (counter ${counter.calls}/${cap})`,
      );
      return null;
    }
    const arr = await response.arrayBuffer();
    logger.log(
      `binary ${label ?? url} ok ${arr.byteLength}b (counter ${counter.calls}/${cap})`,
    );
    return Buffer.from(arr);
  } catch (error) {
    const msg = error instanceof Error ? error.message : String(error);
    logger.warn(
      `binary ${label ?? url} erro: ${msg} (counter ${counter.calls}/${cap})`,
    );
    return null;
  }
}

/** Expõe snapshot do counter pra admin endpoints / debug. */
export function scrapingBeeCounterSnapshot(): Readonly<Counter> & {
  cap: number;
} {
  rollWindow();
  return { dayKey: counter.dayKey, calls: counter.calls, cap: maxPerDay() };
}

/** Test-only. Reset counter entre specs. */
export function __resetCounterForTest(): void {
  counter = { dayKey: todayKey(), calls: 0 };
}

/** Test-only. Snapshot do counter sem side effects (roll window). */
export function __getCounterForTest(): Readonly<Counter> {
  return { ...counter };
}
