import {
  cfWorkerFetch,
  isCfWorkerProxyConfigured,
} from './cf-worker-proxy';

const ORIGINAL_ENV = { ...process.env };

function withEnv(url?: string, token?: string) {
  if (url !== undefined) process.env.CF_WORKER_PROXY_URL = url;
  else delete process.env.CF_WORKER_PROXY_URL;
  if (token !== undefined) process.env.CF_WORKER_PROXY_TOKEN = token;
  else delete process.env.CF_WORKER_PROXY_TOKEN;
}

describe('cf-worker-proxy (S275 spike · ADR 0092)', () => {
  let fetchSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
    fetchSpy?.mockRestore();
    warnSpy.mockRestore();
    jest.restoreAllMocks();
  });

  describe('isCfWorkerProxyConfigured', () => {
    it('false sem env', () => {
      withEnv(undefined, undefined);
      expect(isCfWorkerProxyConfigured()).toBe(false);
    });
    it('false com só URL', () => {
      withEnv('https://p.workers.dev', undefined);
      expect(isCfWorkerProxyConfigured()).toBe(false);
    });
    it('false com só token', () => {
      withEnv(undefined, 'secret');
      expect(isCfWorkerProxyConfigured()).toBe(false);
    });
    it('true com ambos', () => {
      withEnv('https://p.workers.dev', 'secret');
      expect(isCfWorkerProxyConfigured()).toBe(true);
    });
  });

  describe('cfWorkerFetch', () => {
    it('retorna null sem env', async () => {
      withEnv(undefined, undefined);
      const r = await cfWorkerFetch('https://x.com/a');
      expect(r).toBeNull();
    });

    it('request URL inclui ?url=<encoded> + token header', async () => {
      withEnv('https://p.workers.dev', 'sk-abc');
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('<xml>ok</xml>', {
          status: 200,
          headers: { 'content-type': 'application/xml' },
        }),
      );
      const result = await cfWorkerFetch(
        'https://supermercado.froiz.com/sitemap.xml',
        { label: 'froiz-sitemap' },
      );
      expect(result).toBe('<xml>ok</xml>');
      const call = fetchSpy.mock.calls[0];
      expect(call[0]).toContain('https://p.workers.dev/');
      expect(call[0]).toContain(
        'url=https%3A%2F%2Fsupermercado.froiz.com%2Fsitemap.xml',
      );
      expect(call[1].headers['X-Proxy-Token']).toBe('sk-abc');
    });

    // Sprint 275 (Boss 2026-12-05 VETO UA browser): worker hardcoda UA
    // identificada · util NÃO propaga UA do caller. Caller passa só
    // accept via X-Forwarded-Accept.
    it('propaga X-Forwarded-Accept · NÃO propaga UA (worker hardcoda identificada)', async () => {
      withEnv('https://p.workers.dev', 'sk');
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('x', { status: 200 }),
      );
      await cfWorkerFetch('https://x.com/a', {
        accept: 'application/xml',
      });
      const headers = fetchSpy.mock.calls[0][1].headers;
      expect(headers['X-Forwarded-Accept']).toBe('application/xml');
      expect(headers['X-Forwarded-UA']).toBeUndefined();
      expect(headers['User-Agent']).toBeUndefined();
    });

    it('retorna null em 401 (token errado)', async () => {
      withEnv('https://p.workers.dev', 'sk');
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('unauthorized', { status: 401 }),
      );
      const r = await cfWorkerFetch('https://x.com/a');
      expect(r).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
    });

    it('retorna null em 502 upstream erro', async () => {
      withEnv('https://p.workers.dev', 'sk');
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('upstream error', { status: 502 }),
      );
      const r = await cfWorkerFetch('https://supermercado.froiz.com/x');
      expect(r).toBeNull();
    });

    it('retorna null em thrown error', async () => {
      withEnv('https://p.workers.dev', 'sk');
      fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockRejectedValue(new Error('timeout'));
      const r = await cfWorkerFetch('https://x.com/a');
      expect(r).toBeNull();
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('err=timeout'),
      );
    });

    it('timeout default 35s configurável via options', async () => {
      withEnv('https://p.workers.dev', 'sk');
      fetchSpy = jest.spyOn(global, 'fetch').mockResolvedValue(
        new Response('x', { status: 200 }),
      );
      await cfWorkerFetch('https://x.com/a', { timeoutMs: 5000 });
      // signal propagado pro fetch
      const opts = fetchSpy.mock.calls[0][1];
      expect(opts.signal).toBeDefined();
    });
  });
});
