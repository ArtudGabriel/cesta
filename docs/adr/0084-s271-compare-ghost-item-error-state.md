# ADR 0084 — S271: /comparar ghost item + estado de erro visível

## Status
Aceito — 2026-12-04

## Contexto

User reportou em `/comparar` hoje: "1º item não aparece mas marca 'ya agregado'". Causa composta:

1. `useCompareStore` persiste IDs em `localStorage`. Chip "ya agregado" no `CompareAddSheet` consulta direto o store — sempre consistente com o que o user acabou de adicionar.
2. `useCompare` faz `GET /products/compare?ids=...` — se retorna 503 (ver [ADR 0082](0082-s271-oom-render-bootstrap-sync.md)), `data` fica `undefined`.
3. `CompareClient` renderizava:
   ```tsx
   isPending
     ? <Loader />
     : <CompareGrid products={data ?? []} ... />
   ```
   Quando o query resolve com erro (sem retries restantes), `isPending=false` e `data=undefined`. UI renderiza grid vazio. User vê chip "ya agregado" mas nenhum card.

Combinado, dava a ilusão de "ghost item": o estado client tem o produto, mas a UI do grid está vazia e nenhuma mensagem de erro aparece.

## Decisão

Duas mudanças em `cesta-web/src/features/catalog/`:

### 1. `useCompare` ganha retry explícito em 5xx

```ts
retry: (failureCount, error) => {
  if (error instanceof ApiError && error.statusCode !== undefined) {
    if (error.statusCode >= 400 && error.statusCode < 500) return false;
  }
  return failureCount < 3;
},
```

Só 4xx são "fail fast" (produto não existe, auth); 5xx e erro de rede aproveitam o default do React Query (3 retries com backoff exponencial ~1-4s). Durante um blip de Render o fetch recupera sozinho sem o user precisar clicar nada.

### 2. `CompareClient` renderiza estado de erro visível

Novo branch entre `ids.length < 2` e `isPending`:

```tsx
: isError && !data ? (
    <div role="alert" data-testid="compare-error">
      <AlertCircle />
      <p>{t("errorLoading")}</p>
      <Button onClick={() => void refetch()}>
        <RefreshCw />
        {t("retry")}
      </Button>
    </div>
  )
```

- `isError && !data`: só mostra se não há dado em cache. Com `initialData` SSR ou dado stale do React Query, UI continua renderizando o que tem (não regredimos pra erro em cima de dados válidos).
- Chaves `compare.errorLoading` e `compare.retry` adicionadas em `es.json` e `pt-BR.json`.
- `role="alert"` pra leitor de tela. `data-testid` pra E2E.

## Consequências

- Erro no fetch de compare agora é visível + acionável (retry manual além do retry automático).
- Ghost item (chip + grid vazio) elimina-se: ou dado carrega (retry resolve) ou erro aparece explícito.
- `useCompare` passa `isError`, `refetch` e `isFetching` pro cliente — superfície mínima da API do React Query exposta.

## Rollback

Reverter o commit. UI volta a mostrar grid vazio em erro; retry volta ao default silencioso. Zero efeito em dados prod.
