# ADR 0083 — S271: refresh 5xx não limpa o access token

## Status
Aceito — 2026-12-04

## Contexto

Durante o OOM loop de hoje (ver [ADR 0082](0082-s271-oom-render-bootstrap-sync.md)), o user reportou "DESLOGOU + app erro" ao usar `/comparar`. Olhando `cesta-web/src/lib/api.ts`:

```ts
async function performRefresh(): Promise<string | null> {
  try {
    const res = await fetch(`${base}/auth/refresh`, { ... });
    if (!res.ok) return null;  // ← 503 cai aqui
    ...
  } catch {
    return null;
  }
}

// interceptor:
const newToken = await refreshAccessToken();
if (!newToken) {
  setAccessToken(null);        // ← logout forçado
  ...
}
```

Fluxo do incidente:
1. User abre `/comparar`, GET `/products/compare` retorna 503 (container oomKilled).
2. Antes mesmo de 503, um 401 em qualquer rota protegida dispara `refreshAccessToken()`.
3. `POST /auth/refresh` também pega 503 (mesmo container down).
4. `performRefresh` vê `res.ok === false`, retorna `null`.
5. Interceptor conclui "sessão inválida", chama `setAccessToken(null)` — user desloga.
6. Quando API volta, o cookie refresh ainda é válido, mas o local state já perdeu o access token: user precisa logar de novo.

O erro não é da sessão: é do servidor. Misturar os dois faz o user pagar por uma falha de infra.

## Decisão

`performRefresh` distingue três resultados:

| Status HTTP | Significado | Ação |
|---|---|---|
| 2xx + body válido | Refresh OK | Retorna novo access token |
| 4xx | Sessão realmente inválida | Retorna `null` → interceptor limpa token |
| 5xx / network fail | Servidor indisponível | Lança `UpstreamUnavailableError` → interceptor NÃO limpa token, propaga erro original pro caller |

Implementação:

```ts
export class UpstreamUnavailableError extends Error {
  readonly statusCode: number;
  constructor(statusCode: number) {
    super(`Refresh indisponível (HTTP ${statusCode})`);
    this.name = "UpstreamUnavailableError";
    this.statusCode = statusCode;
  }
}

async function performRefresh(): Promise<string | null> {
  let res: Response;
  try {
    res = await fetch(...);
  } catch {
    throw new UpstreamUnavailableError(0);
  }
  if (res.status >= 500 && res.status <= 599) {
    throw new UpstreamUnavailableError(res.status);
  }
  if (!res.ok) return null;
  ...
}
```

O interceptor captura o erro e desvia:

```ts
let newToken: string | null;
try {
  newToken = await refreshAccessToken();
} catch (refreshErr) {
  if (refreshErr instanceof UpstreamUnavailableError) {
    return Promise.reject(buildApiError(error));
  }
  throw refreshErr;
}
if (!newToken) {
  setAccessToken(null);
  ...
}
```

Quando a API volta, o access token antigo continua no storage. O próximo request pode expirar com 401 de novo; aí o refresh tenta de novo e, com a API saudável, retorna o novo token.

## Consequências

- Sessão sobrevive a crash temporário do Render. Único custo é um access token stale durante o downtime — o backend já valida expiry e reemite via refresh na volta.
- Se o 5xx for permanente (bug na rota de refresh) o user fica preso até o token expirar naturalmente; não é pior do que o comportamento antigo, que deslogava na hora.
- Cuidado: callers que chamam `refreshAccessToken()` fora do interceptor precisam tratar `UpstreamUnavailableError` explicitamente. Só o interceptor chama hoje.

## Rollback

Reverter o commit. Refresh volta a retornar `null` em 5xx; sessão volta a cair em downtime. Zero efeito em dados.
