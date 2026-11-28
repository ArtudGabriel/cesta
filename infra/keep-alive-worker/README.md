# Keep-Alive Worker

Cloudflare Worker que pinga `GET /health` da API em Render a cada 10 min para
evitar o spin-down do free tier (15 min idle → cold start ~30 s).

Substitui o cron do GitHub Actions `.github/workflows/keep-alive.yml` (que
sofria throttling em repo privado — ver S236 e ADR 0048).

## Deploy

Pré-requisito: `R2_API_TOKEN` com escopo `Workers Scripts:Edit` e
`R2_ACCOUNT_ID` em `$env:USERPROFILE\.claude\secrets\cloudflare-r2.env`.

```powershell
cd infra/keep-alive-worker
npm install -g wrangler
$env:CLOUDFLARE_API_TOKEN = (Get-Content "$env:USERPROFILE\.claude\secrets\cloudflare-r2.env" | Select-String '^R2_API_TOKEN=' | ForEach-Object { $_ -replace '^R2_API_TOKEN=', '' })
$env:CLOUDFLARE_ACCOUNT_ID = (Get-Content "$env:USERPROFILE\.claude\secrets\cloudflare-r2.env" | Select-String '^R2_ACCOUNT_ID=' | ForEach-Object { $_ -replace '^R2_ACCOUNT_ID=', '' })
wrangler deploy
```

## Observabilidade

- `wrangler tail cesta-keep-alive` para logs ao vivo.
- Dashboard: Cloudflare → Workers & Pages → `cesta-keep-alive` → Logs/Cron Events.

## Troubleshooting

- **5xx no /health**: Render pode estar suspenso por billing/quota — ver nota
  vault `projeto/cesta/render-suspenso-billing-2026-11.md`.
- **Worker nunca roda**: checar Cron Trigger ativo no dashboard e
  `compatibility_date` ≤ hoje.
