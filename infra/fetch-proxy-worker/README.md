# cesta-fetch-proxy (CF Worker · S275 spike)

Fetch-proxy Worker pra substituir ScrapingBee (abandonado Boss 2026-12-05).

## Problema

Froiz CDN retornou 403 pra IPs Render us-east em 2026-11-28+ (S275).
Eroski CDN já fazia reCAPTCHA page em datacenter (S268 ADR 0079 ·
fallback removido no S276 ADR 0093).

ScrapingBee resolvia via residential proxy (10 reqs trial). Trial
esgotou · Boss não paga. Cloudflare Worker free tier (100k req/dia)
é alternativa gratuita · edge IP Cloudflare ≠ datacenter Render.

## Deploy

```powershell
# Pré-requisito: wrangler CLI logado na conta CF do Gabriel.
cd infra/fetch-proxy-worker

# 1. Set secret (token aleatório 32+ chars).
#    openssl rand -base64 32 | tr -d /= > token.txt  # fora do repo
wrangler secret put PROXY_TOKEN

# 2. Deploy.
wrangler deploy
# → https://cesta-fetch-proxy.<account>.workers.dev

# 3. Copiar URL + token pro Render env do cesta-gsvc:
#    CF_WORKER_PROXY_URL=https://cesta-fetch-proxy.<account>.workers.dev
#    CF_WORKER_PROXY_TOKEN=<segredo>
```

## Smoke test manual

```powershell
$token = "<PROXY_TOKEN>"
$proxy = "https://cesta-fetch-proxy.<account>.workers.dev"
$target = "https://supermercado.froiz.com/sitemap.xml"
$url = "$proxy/?url=$([System.Web.HttpUtility]::UrlEncode($target))"
curl.exe -s -H "X-Proxy-Token: $token" $url | Select-String "<loc>" | Measure-Object
```

- Esperado: 7000+ `<loc>` linhas (sitemap Froiz).
- Se 403 de Froiz: spike reporta falha, Cloudflare edge IP também
  bloqueado · próximo passo = Puppeteer local scripts ou residential
  proxy pago.
- Se 401 do próprio worker: token incorrect.
- Se 403 "host not in allowlist": adicionar hostname em
  `wrangler.toml` `ALLOWED_HOSTS` e re-deploy.

## Segurança

- GET-only · sem body passthrough.
- Token header mandatory.
- Allowlist estrita de hostnames (sem wildcards).
- Sem redirect-follow (SSRF defense).
- Timeout 30s hard.

## Custo

Free tier Cloudflare Workers: 100k requests/dia.

Carga típica:
- Froiz weekly cron: ~2000 category pages + 1 sitemap = 2001 req.
- Eroski (se habilitado): ~1300 category pages + 1 sitemap = 1301 req.
- Total worst-case: ~3300/semana = ~471/dia (0.47% da cota).

**Zero marginal over Cloudflare free tier já em uso (keep-alive)**.
