# ADR 0093 — ScrapingBee ABANDONADO + fallback Eroski removido (S276)

**Status**: Proposto
**Data**: 2026-12-05
**Sprint**: S276 (repurposed · Boss 2026-12-05 veto SB)
**Autor**: Dev (Cesta banda)

## Contexto

Boss 2026-12-05 (nota Sprints topo):

> NÃO paga, abandona ScrapingBee. Aplica AJUSTEs Reviewer nos 4 PRs;
> #280/#281 sem SB (remove fallback, remove código SB morto). Froiz:
> spike Cloudflare Worker fetch-proxy (token secreto, free tier) pro
> sitemap+páginas; se 403 também, reporta.

Memory `project-scrapingbee-api-available` atualizado 2026-12-05:

> Trial 1000cr esgotado sem renovação, não paga; PR novo chamando SB
> = REPROVA; premium=10cr/call.

Histórico SB em Cesta:
- S128/S130/S134 (Carrefour · retired · Akamai refusa)
- S138 (Puppeteer local scripts)
- S268 ADR 0079 (Eroski sitemap fallback · 1 call/dia)
- S276 original (central fetcher + counter + cap · PR #281)

S276 original adicionava `utils/scraping-bee.ts` central + wiring em
Eroski + fallback em backfill-images. Reviewer apontou:

> counter in-memory L37 não é teto global + conta calls não créditos
> (premium=10cr) → usar /usage ou KV + cap mensal em créditos.

Correto. Em vez de corrigir, Boss decidiu abandonar SB de vez (trial
esgotado · não paga). PR #281 reaproveitado pra REMOVER fallback
inline S268 do Eroski.

## Decisão

1. **PR #281 reset to main** · descarta S276 original (central fetcher +
   wiring Eroski + backfill fallback · nunca lançado).
2. **Remove inline SB de `eroski.adapter.ts`** (S268 ADR 0079):
   - Delete bloco "Sprint 268: último recurso = ScrapingBee" (L191-200).
   - Delete `private scrapingBeeFetch` (L231-258).
   - Mantém comentário histórico curto explicando abandono.
3. Comentário aponta spike S275 Cloudflare Worker (#280) como
   substituto em avaliação pra Froiz sitemap · Eroski segue mesmo
   caminho se spike bem-sucedido.

Alcampo/Carrefour retired · comentários históricos SB preservados
(não são código live · referência ADR 0009).

## Alternativas descartadas

- **Pagar SB** ($50+/mês premium): user vetou. Teto US\$10/serviço
  ([[feedback-budget-10usd-per-service.md]]).
- **Corrigir counter em KV** (Reviewer suggestion): trabalho sem
  retorno · trial esgotado · sem budget.
- **Deixar SB inline dead code** (branch check `SCRAPINGBEE_API_KEY`
  nunca ativa): dead code não ajuda legibilidade; prefere remover.

## Verificação

- `grep -r ScrapingBee cesta-api/src/`: só comentários históricos
  (retry.ts ADR 0009 ref, alcampo/carrefour retired).
- `grep -r SCRAPINGBEE_API_KEY cesta-api/src/`: zero refs code live.
- Eroski adapter: 46 linhas deletadas (fallback + método privado).
- Nenhum spec do Eroski testava path SB (só `scrapingBeeFetch` interno
  retornando null quando env ausente).

## Smoke esperado (pós-deploy prod)

- Eroski sitemap cron (06:00 CET weekly) continua funcionando SE
  bareFetch + robots.txt fallback passarem.
- Se Eroski CDN retornar reCAPTCHA page (S268 observation 2026-11-28+),
  adapter retorna 0 categorias · cron grava zero updates · badges stale
  firarão (post-S278 per-slug threshold).
- Follow-up: se Eroski degradar, aplicar spike CF Worker (S275) com
  escopo Eroski também.

## Rollout

1. Dev (este PR): remove SB de Eroski + ADR.
2. Boss review gate 3.
3. Boss merge · Render auto-deploy main.
4. Monitorar logs prod Eroski cron próximas 24h.

## Custo

Zero. Deletion-only.

**Elimina risco cota surpresa** (trial esgotou sem aviso · sem budget
SB reposto · request pós-trial = 402 payment required).

## Boss guards

- Nenhum novo arquivo · delete-only.
- Reversível via `git revert` se decisão reverter (improvável · trial
  esgotado · premium 10cr/call fora envelope).
- Eroski fica com 2 paths de fetch (bareFetch direto + robots.txt
  fallback) mantidos.

## Referências

- Memory `project-scrapingbee-api-available` (2026-12-05 abandono).
- Memory `feedback-budget-10usd-per-service` (teto US\$10/serviço).
- ADR 0079 S268 (fallback original · agora removido).
- Spike S275 (#280) Cloudflare Worker · substituto em avaliação.
