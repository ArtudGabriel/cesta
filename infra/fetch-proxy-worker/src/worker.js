// Fetch-proxy Worker — forwards GET requests pra URLs em ALLOWED_HOSTS.
//
// Request: GET https://<worker>/?url=<target> + header X-Proxy-Token: <secret>
// Response: status + body + content-type do target.
//
// Defense-in-depth:
//   1. Método GET-only.
//   2. Token auth header (X-Proxy-Token) · constant-time equals seria
//      ideal mas env.PROXY_TOKEN é o único segredo · simples `===` OK.
//   3. ALLOWED_HOSTS allowlist estrita (sem wildcards).
//   4. url param DEVE ser http/https · DEVE ter hostname no allowlist.
//   5. Sem redirect-follow (redirect:'manual') pra evitar SSRF via Location.
//   6. Response passa content-type do origin · corpo original sem transform.

const DEFAULT_TIMEOUT_MS = 30_000;

function parseAllowedHosts(env) {
  const raw = (env.ALLOWED_HOSTS || '').trim();
  if (!raw) return new Set();
  return new Set(
    raw.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean),
  );
}

function hostAllowed(target, allowed) {
  try {
    const u = new URL(target);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return false;
    return allowed.has(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('method not allowed', { status: 405 });
    }

    const expectedToken = env.PROXY_TOKEN;
    if (!expectedToken) {
      return new Response('proxy misconfigured', { status: 500 });
    }
    const provided = request.headers.get('x-proxy-token');
    if (provided !== expectedToken) {
      return new Response('unauthorized', { status: 401 });
    }

    const reqUrl = new URL(request.url);
    const target = reqUrl.searchParams.get('url');
    if (!target) {
      return new Response('missing ?url', { status: 400 });
    }

    const allowed = parseAllowedHosts(env);
    if (!hostAllowed(target, allowed)) {
      return new Response('host not in allowlist', { status: 403 });
    }

    // Sprint 275 (Boss 2026-12-05 VETO UA browser): worker HARDCODES
    // UA identificada, NUNCA aceita X-Forwarded-UA do caller. Scraping
    // ético = "boa cidadã" mesmo quando CDN bloqueia · se origin ban,
    // ban transparente, não mascarado como Mozilla/5.0 datacenter.
    //
    // UA via env var `IDENTIFIED_UA` (set em wrangler.toml [vars] ou
    // secret) · fallback literal contact-free. Boss customiza contact
    // string no deploy sem commit email.
    const IDENTIFIED_UA =
      env.IDENTIFIED_UA ||
      'Cesta/1.0 (+contact-via: cesta-fetch-proxy)';

    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), DEFAULT_TIMEOUT_MS);
    try {
      const upstream = await fetch(target, {
        method: request.method,
        redirect: 'manual',
        signal: ac.signal,
        headers: {
          'User-Agent': IDENTIFIED_UA,
          Accept:
            request.headers.get('x-forwarded-accept') || 'text/html,*/*',
          'Accept-Language': 'es-ES,es;q=0.9',
        },
        cf: { cacheTtl: 0, cacheEverything: false },
      });
      const body = await upstream.arrayBuffer();
      // Spike-friendly log: status + length + hostname pra diagnóstico.
      console.log(
        'proxy',
        JSON.stringify({
          host: new URL(target).hostname,
          status: upstream.status,
          len: body.byteLength,
        }),
      );
      return new Response(body, {
        status: upstream.status,
        headers: {
          'content-type':
            upstream.headers.get('content-type') ||
            'application/octet-stream',
          'x-proxy-origin-status': String(upstream.status),
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(
        'proxy error',
        JSON.stringify({ target, msg }),
      );
      return new Response(`upstream error: ${msg}`, { status: 502 });
    } finally {
      clearTimeout(timer);
    }
  },
};
