# ADR 0090 — S274 nutrition drain + EAN-gap finding

**Status**: Aceito (empirical read-only + no-op apply · gap descoberto)
**Data**: 2026-12-04
**Sprint**: S274 (MVP polish drenagem nutricional via OFF · Dev autorizado sem OK Boss [[feedback-image-enrichment-no-ok]])
**Autor**: Dev (Cesta banda)
**Relacionado**: ADR 0088 (S273 nutrition OFF service + script)

## Contexto

S273 entregou `enrich-nutrition-off.mjs` + `nutrition-enrichment.service.ts` (ADR 0088). Estratégia: scan canonical ativos com `ean != null` + `calories == null`, chama Open Food Facts por EAN, mapeia nutriments, grava. S274 era rodar `--apply` em prod pra drenar.

Expectativa ADR 0088: "coverage nutricional vai saltar do ~0% atual pra talvez 40-70%".

## Decisão + achado empírico

### Script enhancement (S274 Dev)

`coverageSnapshot()` ganhou `perSuper[]`: por supermarket (ativo) retorna `{ slug, name, total, withNutrition, withEan, pct, pctOfEan }`. Permite diagnose granular pós-drain + PR body auditado por super (Boss ask explícito).

Script header + usage atualizados pra citar [[feedback-image-enrichment-no-ok]] (Dev autoriza `--apply` sem OK, paridade com fotos).

### Apply prod run 2026-12-04

Executado via wrapper scratchpad (puxa `DATABASE_URL` via Render API, env in-process, zero secret persistido):

```
=== Coverage antes ===
totalCanonicalActive: 21834
withNutrition: 0       withEan: 0
pct: 0.00              pctOfEan: 0.00
perSuper:
- Mercadona  8220  withEan=0  pct=0.00
- DIA        7735  withEan=0  pct=0.00
- LIDL       3969  withEan=0  pct=0.00
- Aldi        807  withEan=0  pct=0.00
- Eroski      744  withEan=0  pct=0.00
- Froiz       333  withEan=0  pct=0.00
- Alcampo      46  withEan=0  pct=0.00
- Carrefour     0  (zerado após S213 ADR 0025 RETIRED)

=== Apply (limit=200) ===
Candidatos: 0 · Scanned 0 · Updated 0 · Errored 0 · MissingAtOff 0

=== Coverage depois ===
(idêntico ao antes · delta 0)
```

**Finding**: prod tem **ZERO produtos com EAN populado** em TODOS os supermarkets. Adapter audit (grep `'ean:'` em adapters/*.adapter.ts):

| Adapter | Estratégia EAN |
|---------|----------------|
| Mercadona | `raw.ean ?? null` — API `assets.mercadona.es` não retorna `ean` no payload |
| Aldi | `detail.ean` via fetch detail page — `detail.ean` sempre null em prod (produto JSON-LD schema.org não expõe gtin na página listagem) |
| Alcampo | `gtin13 ?? gtin ?? gtin8` — retired S213 (46 produtos stale), zero populated |
| Carrefour | retired S213 |
| DIA, Eroski, Froiz, LIDL | **hard-coded `ean: null`** no adapter |

Resultado: filtro `ean: { not: null }` seleciona 0 rows. Script é **no-op estrutural** no estado atual de prod.

### Produtos com calories (fora do baseFilter)

Raw count (sem filtro): 21 produtos com `calories != null`. Todos têm `ean: null` + provavelmente foram seed fixture Perplexity Google Sheets (CLAUDE.md referencia seed inicial do catálogo). `coverageSnapshot` com `baseFilter` (deletedAt=null + canonicalProductId=null + prices.some(isAvailable=true)) retorna 0 → fixture provavelmente soft-deleted OU sem preços ativos OU vinculado como duplicate canonical.

## Alternativas descartadas pra S274

- **Scope-creep S274**: estender script com OFF `/cgi/search.pl` por nome/marca. ADR 0088 marcou isso como out-of-scope ("D11c futuro"). Mantém.
- **Reverter S273**: service + script continuam úteis quando EAN existir; keep.
- **Rodar `--apply` com `--limit` maior**: inútil (filtro de candidatos é structural, não de count).

## Consequências

1. **D11 user complaint segue aberto**: zero produto tem tabela nutricional em prod. ADR 0088 "coverage vai saltar pra 40-70%" **não se materializa** até EAN existir OU fallback name-based.
2. **Follow-up sprints propostas** (Boss escolhe prioridade):
   - **S274a (EAN backfill via adapter)**: cada adapter com detail-page fetch extrai `gtin13` do schema.org / JSON-LD / microdata do produto. Prioridade: Mercadona (maior volume 8220) + LIDL (3969) + DIA (7735).
   - **S274b (OFF name-search fallback no script)**: estender `enrich-nutrition-off.mjs` com `/cgi/search.pl?search_terms=X` pra match por nome + brand quando EAN missing. Precisão menor (false-positive risk), curadoria manual pode ser necessária.
   - **S274c (seed curado)**: importar nutrition pra top N produtos + marca própria regional via CSV manual (fallback bare-minimum pra MVP).

## Custo PR

Zero código fora de `enrich-nutrition-off.mjs` (enhancement perSuper + createRequire para consistência com outros scripts audit-*). Zero schema. Zero env. Zero dep. Apply prod 2026-12-04 fez zero write (0 candidates). OFF rate NÃO consumido (zero fetches).

**Envelope US\$10/serviço preservado**.

## Rollback

N/A — zero write executado.

## Referências

- ADR 0088 — S273 nutrition OFF service + script
- Memory `feedback-image-enrichment-no-ok` — enrichment tier Dev-autorizado
- Memory `feedback-dryrun-dev-apply-boss` — baseline pra outros apply (não aplica aqui porque nutrição está no tier image-enrichment)
