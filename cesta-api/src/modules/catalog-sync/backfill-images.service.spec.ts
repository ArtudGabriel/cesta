import { Logger } from '@nestjs/common';
import { BackfillImagesService } from './backfill-images.service';
import { BackfillImagesRepository } from './backfill-images.repository';
import type { StorageService } from '../storage/storage.service.interface';
import { __resetCounterForTest } from './utils/scraping-bee';

type Fetch = typeof globalThis.fetch;

function mockFetchSequence(responses: Array<Partial<Response>>): jest.Mock {
  const fn = jest.fn();
  for (const r of responses) fn.mockResolvedValueOnce(r);
  return fn;
}

type RepoMock = jest.Mocked<Pick<
  BackfillImagesRepository,
  'findCandidates' | 'findSnapshot' | 'updateImageUrl' | 'markAttemptFail'
>>;

function buildRepoMock(): RepoMock {
  return {
    findCandidates: jest.fn(),
    findSnapshot: jest.fn(),
    updateImageUrl: jest.fn(),
    // Sprint 262 (ADR 0069): starvation fix — mark fail + reason.
    markAttemptFail: jest.fn(),
  };
}

type StorageMock = jest.Mocked<StorageService>;

function buildStorageMock(): StorageMock {
  return {
    uploadImage: jest.fn(),
    getPublicUrl: jest.fn((key) => `https://pub.r2.dev/${key}`),
    isManagedUrl: jest.fn(),
  };
}

describe('BackfillImagesService', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    jest.restoreAllMocks();
  });

  function buildService(
    repo: RepoMock,
    storage: StorageMock,
  ): BackfillImagesService {
    return new BackfillImagesService(
      repo as unknown as BackfillImagesRepository,
      storage,
    );
  }

  it('backfillFromSource: baixa bytes, upload storage e atualiza Product.imageUrl', async () => {
    const repo = buildRepoMock();
    const storage = buildStorageMock();
    repo.findSnapshot.mockResolvedValue({
      id: 'p1',
      imageUrl: null,
      deletedAt: null,
    });
    repo.updateImageUrl.mockResolvedValue();
    storage.isManagedUrl.mockReturnValue(false);
    storage.uploadImage.mockResolvedValue({
      url: 'https://pub.r2.dev/products/p1.jpg',
      key: 'products/p1.jpg',
    });

    globalThis.fetch = mockFetchSequence([
      {
        ok: true,
        arrayBuffer: async () => new Uint8Array([1, 2, 3, 4]).buffer,
      } as Partial<Response>,
    ]) as unknown as Fetch;

    const svc = buildService(repo, storage);
    const result = await svc.backfillFromSource({
      productId: 'p1',
      sourceUrl: 'https://prod-mercadona.imgix.net/images/88451.jpg',
    });

    expect(result).toBe('uploaded');
    expect(storage.uploadImage).toHaveBeenCalledWith({
      productId: 'p1',
      bytes: expect.any(Buffer),
      contentType: 'image/jpeg',
      extension: 'jpg',
    });
    expect(repo.updateImageUrl).toHaveBeenCalledWith(
      'p1',
      'https://pub.r2.dev/products/p1.jpg',
    );
  });

  it('backfillFromSource: migra legacy Blob → R2 quando storage não reconhece', async () => {
    const repo = buildRepoMock();
    const storage = buildStorageMock();
    repo.findSnapshot.mockResolvedValue({
      id: 'p2',
      imageUrl: 'https://xyz.public.blob.vercel-storage.com/products/p2.jpg',
      deletedAt: null,
    });
    repo.updateImageUrl.mockResolvedValue();
    // storage (R2) não reconhece Blob legacy → prossegue com re-upload
    storage.isManagedUrl.mockReturnValue(false);
    storage.uploadImage.mockResolvedValue({
      url: 'https://pub.r2.dev/products/p2.jpg',
      key: 'products/p2.jpg',
    });

    globalThis.fetch = mockFetchSequence([
      {
        ok: true,
        arrayBuffer: async () => new Uint8Array([5, 5, 5]).buffer,
      } as Partial<Response>,
    ]) as unknown as Fetch;

    const svc = buildService(repo, storage);
    const result = await svc.backfillFromSource({
      productId: 'p2',
      sourceUrl: 'https://prod-mercadona.imgix.net/images/p2.jpg',
    });

    expect(result).toBe('uploaded');
    expect(repo.updateImageUrl).toHaveBeenCalledWith(
      'p2',
      'https://pub.r2.dev/products/p2.jpg',
    );
  });

  it('backfillFromSource: skipa quando Product já aponta pro storage gerenciado (race)', async () => {
    const repo = buildRepoMock();
    const storage = buildStorageMock();
    repo.findSnapshot.mockResolvedValue({
      id: 'p3',
      imageUrl: 'https://pub.r2.dev/products/p3.jpg',
      deletedAt: null,
    });
    storage.isManagedUrl.mockReturnValue(true);

    const svc = buildService(repo, storage);
    const result = await svc.backfillFromSource({
      productId: 'p3',
      sourceUrl: 'https://prod-mercadona.imgix.net/images/p3.jpg',
    });

    expect(result).toBe('skipped');
    expect(storage.uploadImage).not.toHaveBeenCalled();
    expect(repo.updateImageUrl).not.toHaveBeenCalled();
  });

  it('scanAndBackfill: resolve EAN via OFF, chama storage e conta stats', async () => {
    const repo = buildRepoMock();
    const storage = buildStorageMock();
    repo.findCandidates.mockResolvedValue([
      { id: 'p1', name: 'Leche entera', ean: '8480000181732', sourceImageUrl: null },
      { id: 'p2', name: 'Sem EAN', ean: null, sourceImageUrl: null },
    ]);
    repo.updateImageUrl.mockResolvedValue();
    storage.isManagedUrl.mockReturnValue(false);
    storage.uploadImage.mockResolvedValue({
      url: 'https://pub.r2.dev/products/p1.jpg',
      key: 'products/p1.jpg',
    });

    globalThis.fetch = mockFetchSequence([
      {
        ok: true,
        json: async () => ({
          status: 1,
          product: { image_front_url: 'https://off.img/front.jpg' },
        }),
      } as Partial<Response>,
      {
        ok: true,
        arrayBuffer: async () => new Uint8Array([9, 9, 9]).buffer,
      } as Partial<Response>,
    ]) as unknown as Fetch;

    const svc = buildService(repo, storage);
    const stats = await svc.scanAndBackfill(10);

    expect(repo.findCandidates).toHaveBeenCalledWith(10);
    expect(stats).toEqual({
      scanned: 2,
      uploaded: 1,
      fallback: 1,
      errored: 0,
    });
    expect(repo.updateImageUrl).toHaveBeenCalledWith(
      'p1',
      'https://pub.r2.dev/products/p1.jpg',
    );
  });

  // Sprint 224 (MVP Bloco 2): scan prioriza sourceImageUrl sobre EAN+OFF.
  it('scanAndBackfill: usa sourceImageUrl direto sem fetchar OpenFoodFacts', async () => {
    const repo = buildRepoMock();
    const storage = buildStorageMock();
    repo.findCandidates.mockResolvedValue([
      {
        id: 'p-src',
        name: 'Eroski produto',
        ean: null,
        sourceImageUrl: 'https://supermercado.eroski.es/images/42.jpg',
      },
    ]);
    repo.updateImageUrl.mockResolvedValue();
    storage.uploadImage.mockResolvedValue({
      url: 'https://pub.r2.dev/products/p-src.jpg',
      key: 'products/p-src.jpg',
    });

    const fetchMock = jest.fn().mockResolvedValueOnce({
      ok: true,
      arrayBuffer: async () => new Uint8Array([7, 7, 7]).buffer,
    } as Partial<Response>);
    globalThis.fetch = fetchMock as unknown as Fetch;

    const svc = buildService(repo, storage);
    const stats = await svc.scanAndBackfill(5);

    expect(stats).toEqual({ scanned: 1, uploaded: 1, fallback: 0, errored: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://supermercado.eroski.es/images/42.jpg',
    );
    expect(repo.updateImageUrl).toHaveBeenCalledWith(
      'p-src',
      'https://pub.r2.dev/products/p-src.jpg',
    );
  });

  it('backfillFromSource: errored quando storage.uploadImage throw', async () => {
    const repo = buildRepoMock();
    const storage = buildStorageMock();
    repo.findSnapshot.mockResolvedValue({
      id: 'p9',
      imageUrl: null,
      deletedAt: null,
    });
    storage.isManagedUrl.mockReturnValue(false);
    storage.uploadImage.mockRejectedValue(new Error('r2 403'));

    globalThis.fetch = mockFetchSequence([
      {
        ok: true,
        arrayBuffer: async () => new Uint8Array([1]).buffer,
      } as Partial<Response>,
    ]) as unknown as Fetch;

    const svc = buildService(repo, storage);
    const result = await svc.backfillFromSource({
      productId: 'p9',
      sourceUrl: 'https://any/x.jpg',
    });
    expect(result).toBe('errored');
    expect(repo.updateImageUrl).not.toHaveBeenCalled();
  });

  // Sprint 276 (ADR 0093): direct download 403 → fallback ScrapingBee.
  describe('S276: ScrapingBee binary fallback em CDN datacenter block', () => {
    const originalKey = process.env.SCRAPINGBEE_API_KEY;

    afterEach(() => {
      if (originalKey === undefined) delete process.env.SCRAPINGBEE_API_KEY;
      else process.env.SCRAPINGBEE_API_KEY = originalKey;
      __resetCounterForTest();
    });

    it('direct 403 + API_KEY presente → ScrapingBee binary entrega bytes', async () => {
      process.env.SCRAPINGBEE_API_KEY = 'test-key';
      __resetCounterForTest();

      const repo = buildRepoMock();
      const storage = buildStorageMock();
      repo.findSnapshot.mockResolvedValue({
        id: 'p-eroski',
        imageUrl: null,
        deletedAt: null,
      });
      repo.updateImageUrl.mockResolvedValue();
      storage.isManagedUrl.mockReturnValue(false);
      storage.uploadImage.mockResolvedValue({
        url: 'https://pub.r2.dev/products/p-eroski.jpg',
        key: 'products/p-eroski.jpg',
      });

      globalThis.fetch = mockFetchSequence([
        // direct Eroski CDN → 403
        { ok: false, status: 403 } as Partial<Response>,
        // ScrapingBee proxy → 200 + bytes
        {
          ok: true,
          status: 200,
          arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer,
        } as Partial<Response>,
      ]) as unknown as Fetch;

      const svc = buildService(repo, storage);
      const result = await svc.backfillFromSource({
        productId: 'p-eroski',
        sourceUrl: 'https://supermercado.eroski.es/images/42.jpg',
      });

      expect(result).toBe('uploaded');
      expect(repo.updateImageUrl).toHaveBeenCalled();
    });

    it('direct 404 → NÃO tenta ScrapingBee (recurso de fato não existe)', async () => {
      process.env.SCRAPINGBEE_API_KEY = 'test-key';
      __resetCounterForTest();

      const repo = buildRepoMock();
      const storage = buildStorageMock();
      repo.findSnapshot.mockResolvedValue({
        id: 'p-dead',
        imageUrl: null,
        deletedAt: null,
      });
      storage.isManagedUrl.mockReturnValue(false);

      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 404 } as Partial<Response>);
      globalThis.fetch = fetchMock as unknown as Fetch;

      const svc = buildService(repo, storage);
      const result = await svc.backfillFromSource({
        productId: 'p-dead',
        sourceUrl: 'https://supermercado.eroski.es/deleted.jpg',
      });

      expect(result).toBe('errored');
      // Apenas 1 fetch — direct. ScrapingBee skipped.
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(repo.markAttemptFail).toHaveBeenCalledWith('p-dead', '404');
    });

    it('direct 403 + API_KEY ausente → errored sem fallback', async () => {
      delete process.env.SCRAPINGBEE_API_KEY;
      __resetCounterForTest();

      const repo = buildRepoMock();
      const storage = buildStorageMock();
      repo.findSnapshot.mockResolvedValue({
        id: 'p-block',
        imageUrl: null,
        deletedAt: null,
      });
      storage.isManagedUrl.mockReturnValue(false);

      const fetchMock = jest
        .fn()
        .mockResolvedValueOnce({ ok: false, status: 403 } as Partial<Response>);
      globalThis.fetch = fetchMock as unknown as Fetch;

      const svc = buildService(repo, storage);
      const result = await svc.backfillFromSource({
        productId: 'p-block',
        sourceUrl: 'https://supermercado.eroski.es/blocked.jpg',
      });

      expect(result).toBe('errored');
      // Só 1 fetch (direct) · ScrapingBee gated por API_KEY.
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
