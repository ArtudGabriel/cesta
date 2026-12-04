import { ProductResponseDto } from './dtos/product-response.dto';

/**
 * Sprint 272 (ADR 0085): round-robin estável por supermercado mais barato
 * (`cheapestSupermarketSlug`), preservando ordem relativa dentro de cada
 * mercado. Produtos sem cheapestSupermarketSlug (`null`) ficam no fim.
 *
 * Objetivo: busca 'leche' em `/products` retornava DIA + Mercadona em bloco
 * no topo (menor preço) enquanto Lidl/Aldi/Eroski/Froiz sumiam pra páginas
 * posteriores. Round-robin após ranking injeta diversidade sem perder o
 * sinal de match (produto top-ranked de cada mercado sai primeiro na
 * rodada 1, segundo na rodada 2, etc).
 *
 * Complexidade O(n). Estável (produtos com mesmo slug mantêm ordem do input).
 */
export function interleaveByMarket(
  items: ProductResponseDto[],
): ProductResponseDto[] {
  if (items.length <= 1) return items;

  const queues = new Map<string, ProductResponseDto[]>();
  const slugOrder: string[] = [];
  const nulls: ProductResponseDto[] = [];

  for (const item of items) {
    const slug = item.cheapestSupermarketSlug;
    if (!slug) {
      nulls.push(item);
      continue;
    }
    let queue = queues.get(slug);
    if (!queue) {
      queue = [];
      queues.set(slug, queue);
      slugOrder.push(slug);
    }
    queue.push(item);
  }

  if (slugOrder.length <= 1) {
    // Único mercado → retorna direto (ordem preservada + nulls no fim).
    return [...items.filter((i) => i.cheapestSupermarketSlug), ...nulls];
  }

  const out: ProductResponseDto[] = [];
  let hasRemaining = true;
  while (hasRemaining) {
    hasRemaining = false;
    for (const slug of slugOrder) {
      const queue = queues.get(slug);
      if (queue && queue.length > 0) {
        out.push(queue.shift()!);
        if (queue.length > 0) hasRemaining = true;
      }
    }
  }

  return [...out, ...nulls];
}
