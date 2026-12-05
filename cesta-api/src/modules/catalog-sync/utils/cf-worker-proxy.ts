/**
 * Sprint 275 (ADR 0092) — Cloudflare Worker fetch-proxy fallback.
 *
 * Contexto: ScrapingBee ABANDONADO 2026-12-05 (trial esgotou · Boss não
 * paga). Froiz CDN retornou 403 pra IP Render us-east · Eroski CDN
 * retornou reCAPTCHA page (S268). Alternativa gratuita = Cloudflare
 * Worker edge IP (free tier 100k req/dia).
 *
 * Worker code: `infra/fetch-proxy-worker/` (deploy Boss · ver README).
 *
 * Interface: `GET <CF_WORKER_PROXY_URL>/?url=<encoded>` +
 * `X-Proxy-Token: <CF_WORKER_PROXY_TOKEN>`. Response passthrough.
 *
 * Fail soft: retorna null se env não configurada OU chamada falhar
 * (401, 403 upstream, 502, timeout). Caller segue sem fallback.
 */

export interface CfWorkerFetchOptions {
  label?: string;
  timeoutMs?: number;
  accept?: string;
}

const DEFAULT_TIMEOUT_MS = 35_000;

export function isCfWorkerProxyConfigured(): boolean {
  return Boolean(
    process.env.CF_WORKER_PROXY_URL && process.env.CF_WORKER_PROXY_TOKEN,
  );
}

export async function cfWorkerFetch(
  targetUrl: string,
  options: CfWorkerFetchOptions = {},
): Promise<string | null> {
  const proxyBase = process.env.CF_WORKER_PROXY_URL;
  const token = process.env.CF_WORKER_PROXY_TOKEN;
  if (!proxyBase || !token) return null;

  const url = new URL(proxyBase);
  url.searchParams.set('url', targetUrl);

  const ac = new AbortController();
  const timer = setTimeout(
    () => ac.abort(),
    options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  );
  try {
    // Sprint 275 (Boss 2026-12-05 VETO UA browser): NÃO propaga UA do
    // adapter. Worker hardcoda UA identificada Cesta/1.0 pra scraping
    // transparente · ignora X-Forwarded-UA caso algum caller tente.
    const response = await fetch(url.toString(), {
      method: 'GET',
      signal: ac.signal,
      headers: {
        'X-Proxy-Token': token,
        'X-Forwarded-Accept': options.accept ?? 'text/html,*/*',
      },
    });
    if (!response.ok) {
      // eslint-disable-next-line no-console
      console.warn(
        `[cf-worker-proxy] label=${options.label ?? 'none'} target=${targetUrl} proxy_status=${response.status}`,
      );
      return null;
    }
    return await response.text();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    // eslint-disable-next-line no-console
    console.warn(
      `[cf-worker-proxy] label=${options.label ?? 'none'} target=${targetUrl} err=${msg}`,
    );
    return null;
  } finally {
    clearTimeout(timer);
  }
}
