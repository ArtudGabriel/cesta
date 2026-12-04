import { ProductResponseDto } from './dtos/product-response.dto';
import { interleaveByMarket } from './interleave-by-market';

// Fixture mínima: só `id` e `cheapestSupermarketSlug` importam pro util.
// Cast via Partial pra evitar listar todos os campos do DTO.
function p(id: string, slug: string | null): ProductResponseDto {
  return {
    id,
    cheapestSupermarketSlug: slug,
  } as unknown as ProductResponseDto;
}

describe('interleaveByMarket (S272 ADR 0085)', () => {
  it('lista vazia → vazia', () => {
    expect(interleaveByMarket([])).toEqual([]);
  });

  it('único item → retorna igual', () => {
    const items = [p('a', 'mercadona')];
    expect(interleaveByMarket(items)).toEqual(items);
  });

  it('único mercado → preserva ordem (no-op)', () => {
    const items = [
      p('a', 'mercadona'),
      p('b', 'mercadona'),
      p('c', 'mercadona'),
    ];
    expect(interleaveByMarket(items).map((i) => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('6 mercados 1 cada → round-robin preserva ordem de inserção', () => {
    const items = [
      p('m1', 'mercadona'),
      p('d1', 'dia'),
      p('l1', 'lidl'),
      p('a1', 'aldi'),
      p('e1', 'eroski'),
      p('f1', 'froiz'),
    ];
    expect(interleaveByMarket(items).map((i) => i.id)).toEqual([
      'm1', 'd1', 'l1', 'a1', 'e1', 'f1',
    ]);
  });

  it('Mercadona domina (5x) + 1 DIA → alterna assim que possível', () => {
    const items = [
      p('m1', 'mercadona'),
      p('m2', 'mercadona'),
      p('m3', 'mercadona'),
      p('m4', 'mercadona'),
      p('m5', 'mercadona'),
      p('d1', 'dia'),
    ];
    // Rodada 1: mercadona (m1) + dia (d1). Rodada 2+: só mercadona.
    expect(interleaveByMarket(items).map((i) => i.id)).toEqual([
      'm1', 'd1', 'm2', 'm3', 'm4', 'm5',
    ]);
  });

  it('S272 cenário C9: busca "leche" 4 mercados com DIA+Mercadona dominando', () => {
    const items = [
      // ranking original: ordenado por score + preço (DIA/Mercadona primeiro)
      p('p1', 'dia'),
      p('p2', 'mercadona'),
      p('p3', 'dia'),
      p('p4', 'mercadona'),
      p('p5', 'dia'),
      p('p6', 'lidl'),
      p('p7', 'mercadona'),
      p('p8', 'aldi'),
      p('p9', 'eroski'),
      p('p10', 'froiz'),
    ];
    const out = interleaveByMarket(items).map((i) => i.id);
    // Primeiras 6 posições cobrem todos os 6 mercados (diversidade).
    const firstSix = out.slice(0, 6);
    const uniqueSlugsFirstSix = new Set(
      firstSix.map((id) => items.find((it) => it.id === id)!.cheapestSupermarketSlug),
    );
    expect(uniqueSlugsFirstSix.size).toBe(6);
    // Rodada 1: dia(p1), mercadona(p2), lidl(p6), aldi(p8), eroski(p9), froiz(p10).
    expect(firstSix).toEqual(['p1', 'p2', 'p6', 'p8', 'p9', 'p10']);
  });

  it('cheapestSupermarketSlug null → cai pro fim', () => {
    const items = [
      p('a', 'mercadona'),
      p('n1', null),
      p('b', 'dia'),
      p('n2', null),
    ];
    const out = interleaveByMarket(items).map((i) => i.id);
    expect(out).toEqual(['a', 'b', 'n1', 'n2']);
  });

  it('é estável dentro do mesmo mercado', () => {
    const items = [
      p('m1', 'mercadona'),
      p('d1', 'dia'),
      p('m2', 'mercadona'),
      p('d2', 'dia'),
      p('m3', 'mercadona'),
    ];
    expect(interleaveByMarket(items).map((i) => i.id)).toEqual([
      'm1', 'd1', 'm2', 'd2', 'm3',
    ]);
  });
});
