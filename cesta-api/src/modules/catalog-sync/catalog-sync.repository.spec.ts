/**
 * Sprint 228 G2 (ADR 0037) — linkSupermarketDuplicate.
 *
 * Testa reconciliação canônica cross-mercado por EAN. Boss guards:
 * - Merge = LIGAR, não apagar → só UPDATE canonical_product_id.
 * - Idempotente → re-run com duplicate já linkado = zero mudança.
 * - Filtro ean IS NULL protege canonical de ser rebatizado como duplicate.
 */
import { CatalogSyncRepository } from './catalog-sync.repository';
import type { PrismaService } from '../../database/prisma.service';

describe('CatalogSyncRepository.linkSupermarketDuplicate (Sprint 228 G2)', () => {
  let repo: CatalogSyncRepository;
  let prisma: {
    product: {
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    productPrice: {
      findUnique: jest.Mock;
      delete: jest.Mock;
    };
    $transaction: jest.Mock;
  };

  beforeEach(() => {
    prisma = {
      product: {
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      productPrice: {
        findUnique: jest.fn(),
        delete: jest.fn(),
      },
      $transaction: jest.fn(),
    };
    repo = new CatalogSyncRepository(prisma as unknown as PrismaService);
  });

  it('acha duplicate (ean=null · mesmo normalizedName · canonicalProductId=null) → UPDATE canonicalProductId', async () => {
    prisma.product.findFirst.mockResolvedValueOnce({ id: 'dup-1' });
    prisma.product.update.mockResolvedValueOnce({ id: 'dup-1' });

    const result = await repo.linkSupermarketDuplicate({
      canonicalId: 'canon-1',
      normalizedName: 'coca-cola-zero-2l',
    });

    expect(result).toEqual({ linked: 1, duplicateId: 'dup-1' });
    expect(prisma.product.findFirst).toHaveBeenCalledWith({
      where: {
        normalizedName: 'coca-cola-zero-2l',
        id: { not: 'canon-1' },
        ean: null,
        canonicalProductId: null,
        deletedAt: null,
      },
      select: { id: true },
    });
    expect(prisma.product.update).toHaveBeenCalledWith({
      where: { id: 'dup-1' },
      data: { canonicalProductId: 'canon-1' },
    });
  });

  it('nenhum duplicate acha → linked=0, duplicateId=null, nenhum UPDATE', async () => {
    prisma.product.findFirst.mockResolvedValueOnce(null);

    const result = await repo.linkSupermarketDuplicate({
      canonicalId: 'canon-1',
      normalizedName: 'produto-sem-dup',
    });

    expect(result).toEqual({ linked: 0, duplicateId: null });
    expect(prisma.product.update).not.toHaveBeenCalled();
  });

  it('Boss guard: NÃO deleta ProductPrice do duplicate (preserva FKs)', async () => {
    prisma.product.findFirst.mockResolvedValueOnce({ id: 'dup-2' });
    prisma.product.update.mockResolvedValueOnce({ id: 'dup-2' });

    await repo.linkSupermarketDuplicate({
      canonicalId: 'canon-2',
      normalizedName: 'leche-entera-1l',
    });

    expect(prisma.productPrice.delete).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('idempotente: duplicate já linkado (canonicalProductId NOT NULL) é excluído pelo filtro findFirst', async () => {
    // findFirst retorna null porque where inclui canonicalProductId: null.
    // Se o duplicate ja tiver canonicalProductId setado, nao bate.
    prisma.product.findFirst.mockResolvedValueOnce(null);

    const result = await repo.linkSupermarketDuplicate({
      canonicalId: 'canon-3',
      normalizedName: 'already-linked',
    });

    expect(result.linked).toBe(0);
  });

  it('filtro ean=null protege: canonical NUNCA rebatizado como duplicate', async () => {
    // Call findFirst — simulate DB has only canonical (ean populated). findFirst
    // returns null porque `ean: null` no where exclui canonical.
    prisma.product.findFirst.mockResolvedValueOnce(null);
    const result = await repo.linkSupermarketDuplicate({
      canonicalId: 'canon-4',
      normalizedName: 'produto-so-canonical',
    });
    expect(result.linked).toBe(0);
    // Confirma que where incluía ean: null.
    const call = prisma.product.findFirst.mock.calls[0][0];
    expect(call.where.ean).toBeNull();
  });
});

describe('CatalogSyncRepository.findProductBySourceListing (Sprint 252 ADR 0056)', () => {
  let repo: CatalogSyncRepository;
  let prisma: {
    productPrice: { findUnique: jest.Mock };
  };

  beforeEach(() => {
    prisma = {
      productPrice: { findUnique: jest.fn() },
    };
    repo = new CatalogSyncRepository(prisma as unknown as PrismaService);
  });

  it('match por (supermarket, externalId) → retorna Product', async () => {
    const product = { id: 'prod-1', deletedAt: null };
    prisma.productPrice.findUnique.mockResolvedValueOnce({
      deletedAt: null,
      product,
    });

    const result = await repo.findProductBySourceListing('super-1', '27348');

    expect(result).toEqual(product);
    const call = prisma.productPrice.findUnique.mock.calls[0][0];
    expect(call.where).toEqual({
      supermarketId_externalId: {
        supermarketId: 'super-1',
        externalId: '27348',
      },
    });
  });

  it('listing sem match → null (não throw)', async () => {
    prisma.productPrice.findUnique.mockResolvedValueOnce(null);
    const result = await repo.findProductBySourceListing('super-1', 'novo-id');
    expect(result).toBeNull();
  });

  it('listing soft-deleted → null (re-ingestiona como novo)', async () => {
    prisma.productPrice.findUnique.mockResolvedValueOnce({
      deletedAt: new Date(),
      product: { id: 'prod-1', deletedAt: null },
    });
    const result = await repo.findProductBySourceListing('super-1', '27348');
    expect(result).toBeNull();
  });

  it('product soft-deleted → null (orfão pré-S252 não retorna)', async () => {
    prisma.productPrice.findUnique.mockResolvedValueOnce({
      deletedAt: null,
      product: { id: 'prod-1', deletedAt: new Date() },
    });
    const result = await repo.findProductBySourceListing('super-1', '27348');
    expect(result).toBeNull();
  });
});

describe('CatalogSyncRepository.updateRun (Sprint 267)', () => {
  let repo: CatalogSyncRepository;
  let prisma: {
    syncRun: {
      update: jest.Mock;
    };
  };

  beforeEach(() => {
    prisma = {
      syncRun: {
        update: jest.fn().mockResolvedValue({ id: 'run-1' }),
      },
    };
    repo = new CatalogSyncRepository(prisma as unknown as PrismaService);
  });

  it('S267 filtra itemsMergedCanonical do payload Prisma (schema sem column)', async () => {
    await repo.updateRun('run-1', {
      status: 'success',
      itemsProcessed: 100,
      itemsCreated: 5,
      itemsUpdated: 95,
      itemsCandidate: 0,
      itemsFailed: 0,
      itemsMergedCanonical: 3,
      errorMessage: null,
      finishedAt: new Date('2026-12-04T05:00:00Z'),
    });
    const call = prisma.syncRun.update.mock.calls[0]?.[0];
    expect(call).toBeDefined();
    expect(call.where).toEqual({ id: 'run-1' });
    expect(call.data).toEqual({
      status: 'success',
      itemsProcessed: 100,
      itemsCreated: 5,
      itemsUpdated: 95,
      itemsCandidate: 0,
      itemsFailed: 0,
      errorMessage: null,
      finishedAt: new Date('2026-12-04T05:00:00Z'),
    });
    expect(call.data).not.toHaveProperty('itemsMergedCanonical');
  });

  it('S267 payload sem itemsMergedCanonical passa-through intacto', async () => {
    await repo.updateRun('run-2', {
      status: 'failed',
      errorMessage: 'adapter block',
      finishedAt: new Date('2026-12-04T05:00:00Z'),
    });
    expect(prisma.syncRun.update).toHaveBeenCalledWith({
      where: { id: 'run-2' },
      data: {
        status: 'failed',
        errorMessage: 'adapter block',
        finishedAt: new Date('2026-12-04T05:00:00Z'),
      },
    });
  });
});
