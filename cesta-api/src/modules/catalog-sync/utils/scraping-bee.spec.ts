import {
  __getCounterForTest,
  __resetCounterForTest,
  scrapingBeeCounterSnapshot,
  scrapingBeeFetch,
  scrapingBeeFetchBinary,
} from './scraping-bee';

describe('scrapingBeeFetch (S276 ADR 0093)', () => {
  const originalFetch = global.fetch;
  const originalKey = process.env.SCRAPINGBEE_API_KEY;
  const originalCap = process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY;

  beforeEach(() => {
    __resetCounterForTest();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalKey === undefined) delete process.env.SCRAPINGBEE_API_KEY;
    else process.env.SCRAPINGBEE_API_KEY = originalKey;
    if (originalCap === undefined)
      delete process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY;
    else process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY = originalCap;
  });

  function mockOk(body: string): void {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => body,
    }) as unknown as typeof fetch;
  }

  it('SCRAPINGBEE_API_KEY ausente → retorna null sem HTTP request', async () => {
    delete process.env.SCRAPINGBEE_API_KEY;
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;

    const res = await scrapingBeeFetch('https://example.com/sitemap.xml');
    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('API_KEY presente + 200 → entrega body + conta 1', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    mockOk('<loc>ok</loc>');

    const res = await scrapingBeeFetch('https://example.com/sitemap.xml', {
      label: 'test',
    });
    expect(res).toBe('<loc>ok</loc>');
    expect(__getCounterForTest().calls).toBe(1);
  });

  it('cap hit → retorna null sem HTTP request · counter preservado', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY = '2';
    mockOk('<loc>ok</loc>');

    await scrapingBeeFetch('https://example.com/a');
    await scrapingBeeFetch('https://example.com/b');
    expect(__getCounterForTest().calls).toBe(2);

    // Terceira chamada bate cap — reseta fetch mock pra verificar zero calls
    const fetchMock = jest.fn();
    global.fetch = fetchMock as unknown as typeof fetch;
    const res = await scrapingBeeFetch('https://example.com/c');
    expect(res).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(__getCounterForTest().calls).toBe(2);
  });

  it('cap default 50 quando env ausente', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    delete process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY;
    const snap = scrapingBeeCounterSnapshot();
    expect(snap.cap).toBe(50);
  });

  it('cap inválido (NaN · negativo) → fallback default 50', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY = 'abc';
    expect(scrapingBeeCounterSnapshot().cap).toBe(50);
    process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY = '0';
    expect(scrapingBeeCounterSnapshot().cap).toBe(50);
  });

  it('counter incrementa ANTES do request (conservador pro cap)', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    // Mock que explode para verificar que counter já subiu antes
    global.fetch = jest.fn().mockImplementation(() => {
      // No momento do fetch, counter já deve ser 1
      expect(__getCounterForTest().calls).toBe(1);
      throw new Error('boom');
    }) as unknown as typeof fetch;

    const res = await scrapingBeeFetch('https://example.com/a');
    expect(res).toBeNull();
    // Counter preservado em 1 mesmo após erro — ScrapingBee pode ter
    // cobrado a consulta.
    expect(__getCounterForTest().calls).toBe(1);
  });

  it('4xx response → retorna null · counter preservado', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    global.fetch = jest.fn().mockResolvedValue({
      ok: false,
      status: 429,
      text: async () => '',
    }) as unknown as typeof fetch;

    const res = await scrapingBeeFetch('https://example.com/a');
    expect(res).toBeNull();
    expect(__getCounterForTest().calls).toBe(1);
  });

  it('params incluem premium_proxy=true + country_code=es default', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await scrapingBeeFetch('https://example.com/a');
    const callUrl = fetchMock.mock.calls[0][0] as string;
    expect(callUrl).toContain('premium_proxy=true');
    expect(callUrl).toContain('country_code=es');
    expect(callUrl).toContain('render_js=false');
  });

  it('renderJs=true propaga pros params', async () => {
    process.env.SCRAPINGBEE_API_KEY = 'test-key';
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => 'ok',
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await scrapingBeeFetch('https://example.com/a', { renderJs: true });
    const callUrl = fetchMock.mock.calls[0][0] as string;
    expect(callUrl).toContain('render_js=true');
  });

  describe('scrapingBeeFetchBinary', () => {
    it('API_KEY presente + 200 → entrega Buffer + conta 1', async () => {
      process.env.SCRAPINGBEE_API_KEY = 'test-key';
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        arrayBuffer: async () => bytes,
      }) as unknown as typeof fetch;

      const buf = await scrapingBeeFetchBinary('https://example.com/img.png');
      expect(buf).toBeInstanceOf(Buffer);
      expect(buf!.length).toBe(4);
      expect(__getCounterForTest().calls).toBe(1);
    });

    it('cap compartilhado com scrapingBeeFetch (string)', async () => {
      process.env.SCRAPINGBEE_API_KEY = 'test-key';
      process.env.SCRAPINGBEE_MAX_CALLS_PER_DAY = '2';
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        status: 200,
        text: async () => 'ok',
        arrayBuffer: async () => new Uint8Array([1]).buffer,
      }) as unknown as typeof fetch;

      await scrapingBeeFetch('https://example.com/a');
      await scrapingBeeFetchBinary('https://example.com/img.png');
      expect(__getCounterForTest().calls).toBe(2);

      // Terceira chamada (string ou binary) bate cap
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;
      const res = await scrapingBeeFetchBinary('https://example.com/img2.png');
      expect(res).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('API_KEY ausente → retorna null sem HTTP request', async () => {
      delete process.env.SCRAPINGBEE_API_KEY;
      const fetchMock = jest.fn();
      global.fetch = fetchMock as unknown as typeof fetch;
      const res = await scrapingBeeFetchBinary('https://example.com/img.png');
      expect(res).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
