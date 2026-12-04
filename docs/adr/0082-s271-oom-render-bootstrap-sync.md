# ADR 0082 — S271: OOM Render free tier por bootstrap-sync paralelo

## Status
Aceito — 2026-12-04

## Contexto

Prod ficou 503 pro user no roteiro MVP de hoje (2026-12-04 ~15:43 CET). Eventos Render API confirmam 3 OOM kills consecutivos no mesmo instance ID em 3 minutos:

```
15:43:50Z server_failed oomKilled memoryLimit=512Mi
15:45:09Z server_failed oomKilled memoryLimit=512Mi
15:46:44Z server_failed oomKilled memoryLimit=512Mi
```

Cada kill reiniciava o container; cada boot re-executava o mesmo padrão que estourou a RAM. Olhando os logs de boot:

```
[Bootstrap] AUTO_SYNC_ON_BOOT=true → waiting Redis ready (timeout 30s) for slugs=[mercadona,dia,lidl,aldi]...
[Bootstrap] bootstrap-sync mercadona enqueued
[Bootstrap] bootstrap-sync dia enqueued
[Bootstrap] bootstrap-sync lidl enqueued
[Bootstrap] bootstrap-sync aldi enqueued
[CatalogSyncProcessor] Running cron sync for mercadona (jobId=286 priority=0)
[CatalogSyncProcessor] Running cron sync for dia (jobId=287 priority=0)
[CatalogSyncProcessor] Running cron sync for aldi (jobId=279 priority=0)
[CatalogSyncService] Sync dia: adapter retornou 3908 raw products
[AldiAdapter] Aldi: sitemap 3061 URLs · processando 300 (cap=300)
```

Dois mecanismos somavam os mesmos 4 syncs no mesmo boot:

1. `main.ts` (sprints 110/111/119/121/130/187) enfileira `bootstrap-sync` para `mercadona,dia,lidl,aldi` como seed defensivo quando `AUTO_SYNC_ON_BOOT=true` está no env Render.
2. `CatalogSyncProcessor.scheduleCrons` re-registra os repeatables no boot. BullMQ + `@nestjs/schedule` dispara catch-up pros slots perdidos: Mercadona cron é `0 3 * * *`, DIA `30 4 * * *`, Lidl `0 6 * * *`, Aldi `0 7 * * *` — se a instância free tier esteve dormindo durante qualquer um, o primeiro boot do dia replica o trigger.

O `CatalogSyncProcessor` tinha `concurrency: 3`. Três adapters rodando em paralelo + Node baseline + Prisma pool estouravam o teto de 512 MiB. Cada adapter mantém o array `rawProducts` inteiro na memória (~3000 itens × ~1 KB cada), roda Cheerio em HTML sitemaps grandes (Aldi 3061 URLs) e espera a travessia da árvore Mercadona terminar antes de liberar.

Sintomas no frontend:
- `/minha-lista` add item → 503 (POST morreu com o container).
- Busca "paro" depois do add → depois do 503 o axios cliente ainda está no mesmo render, novo request pega instância ainda cold.
- `/comparar` → 1º produto não aparece mas chip "ya agregado" aparece (store client tem o ID persistido em localStorage, fetch comparar retorna 503 → grid vazio).
- Desloga → `/auth/refresh` pegou 503, `performRefresh` retornava `null` em qualquer `!res.ok`, interceptor chamava `setAccessToken(null)` → sessão vai embora mesmo o cookie refresh estando válido.

## Decisão

Três correções no mesmo PR, uma por eixo do incidente:

### 1. `main.ts` — remover bootstrap-sync enqueue (este ADR)

Dropar a enfileiração automática no boot. Cron schedule noturno é a fonte única da verdade (03:00 / 04:30 / 05:00 / 06:00 / 07:00 CET, staggered). Se `AUTO_SYNC_ON_BOOT=true` seguir no env do Render, fica apenas um log warn + no-op; não removemos a env agora pra não exigir mudança manual ops (user permissão requerida).

Seed inicial (deploy de um ambiente novo) continua via `npm run sync:<slug>`.

### 2. `catalog-sync.processor.ts` — concurrency 3 → 1

Ambos processors (cron e manual) descem pra `concurrency: 1`. Com o cron schedule já staggered, zero backlog adicional no caminho feliz; se dois jobs coincidirem (ex: cron catch-up + manual trigger) roda serial em vez de competir por RAM.

### 3. `/auth/refresh` 5xx não limpa o access token

Ver ADR 0083.

### 4. `/comparar` mostra erro em vez de grid vazio

Ver ADR 0084.

## Consequências

- Deploy onde o DB está vazio precisa de um `npm run sync:<slug>` manual: trade-off aceito, deploys são raros.
- Adapter cron ainda pode OOMar sozinho se um adapter individual crescer (ex: Mercadona passar de ~5000 raw products): monitorar e cortar concurrency interno do adapter ou mover pra pageamento se o teto voltar.
- Cron catch-up (BullMQ + @nestjs/schedule) continua ativo. Se o box reiniciou passando do horário de cron, o job sobe no boot — mas agora roda serial, um por vez, então não estoura o teto.

## Rollback

Reverter o commit. `AUTO_SYNC_ON_BOOT=true` volta a enfileirar; `concurrency` volta pra 3. Não há mudança de schema nem de dado prod.
