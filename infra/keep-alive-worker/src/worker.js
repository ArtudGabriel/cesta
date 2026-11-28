// Keep-alive worker: pinga Render /health a cada 10min.
//
// Render free tier faz spin-down após 15min idle (cold start ~30s para user
// real). Este Worker roda via Cron Trigger da Cloudflare e mantém o dyno quente.
//
// Fail soft: 5xx/timeout são logados mas o Worker nunca lança (evita alertas
// falsos quando Render reinicia por deploy ou está sob quota).

const DEFAULT_TIMEOUT_MS = 60_000;

async function pingHealth(env) {
  const url = env.HEALTH_URL;
  const timeoutMs = Number(env.TIMEOUT_MS) || DEFAULT_TIMEOUT_MS;

  const started = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  try {
    const res = await fetch(url, {
      method: "GET",
      signal: ac.signal,
      cf: { cacheTtl: 0, cacheEverything: false },
      headers: { "user-agent": "cesta-keep-alive/1.0 (+cloudflare-worker)" },
    });
    const elapsedMs = Date.now() - started;
    const body = await res.text().catch(() => "");
    const summary = {
      ok: res.ok,
      status: res.status,
      elapsedMs,
      bodyPreview: body.slice(0, 200),
    };
    if (res.ok) {
      console.log("keep-alive ok", JSON.stringify(summary));
    } else {
      console.warn("keep-alive non-2xx", JSON.stringify(summary));
    }
    return summary;
  } catch (err) {
    const elapsedMs = Date.now() - started;
    const summary = {
      ok: false,
      status: 0,
      elapsedMs,
      error: err?.name === "AbortError" ? "timeout" : String(err?.message || err),
    };
    console.warn("keep-alive error", JSON.stringify(summary));
    return summary;
  } finally {
    clearTimeout(timer);
  }
}

export default {
  // Cron Trigger entrypoint.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(pingHealth(env));
  },

  // HTTP entrypoint só para health check manual do próprio Worker
  // (GET https://cesta-keep-alive.<subdomain>.workers.dev). Facilita debug
  // sem precisar esperar o cron.
  async fetch(_req, env) {
    const summary = await pingHealth(env);
    return new Response(JSON.stringify(summary, null, 2), {
      status: summary.ok ? 200 : 502,
      headers: { "content-type": "application/json" },
    });
  },
};
