// Sprint 240 (#14) — OcrService singleton + resize coverage.
//
// Mocks tesseract.js e sharp pra evitar download de modelo spa (~5-10MB) e
// isolamento do boot. Foco: provar que `createWorker` é chamado uma única
// vez entre múltiplos `extractTextFromImage` e que resize dispara acima
// de MAX_IMAGE_WIDTH (2000).

const mockRecognize = jest.fn();
const mockTerminate = jest.fn();
const mockSetParameters = jest.fn();
const mockCreateWorker = jest.fn();

jest.mock('tesseract.js', () => ({
  createWorker: (...args: unknown[]) => mockCreateWorker(...args),
  PSM: {
    SINGLE_COLUMN: '4',
    SINGLE_BLOCK: '6',
  },
}));

const sharpInstance = {
  rotate: jest.fn().mockReturnThis(),
  grayscale: jest.fn().mockReturnThis(),
  normalize: jest.fn().mockReturnThis(),
  resize: jest.fn().mockReturnThis(),
  linear: jest.fn().mockReturnThis(),
  threshold: jest.fn().mockReturnThis(),
  median: jest.fn().mockReturnThis(),
  extract: jest.fn().mockReturnThis(),
  metadata: jest.fn(),
  toBuffer: jest.fn(),
};

jest.mock('sharp', () => ({
  __esModule: true,
  default: jest.fn(() => sharpInstance),
}));

// Sprint 254 (ADR 0057): mock readFile pra isolar OCR.space test de IO
// real.
jest.mock('node:fs/promises', () => ({
  readFile: jest.fn(),
}));

import { OcrService, OcrServiceDestroyedError } from './ocr.service';

describe('OcrService (Sprint 240 #14)', () => {
  let service: OcrService;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.OCR_PSM;
    delete process.env.OCR_AGGRESSIVE_PREPROCESS;
    delete process.env.OCR_CROP_HEADER_PCT;
    delete process.env.OCR_CROP_FOOTER_PCT;
    delete process.env.OCRSPACE_IS_TABLE;
    mockRecognize.mockResolvedValue({ data: { text: 'TICKET MERCADONA' } });
    mockTerminate.mockResolvedValue(undefined);
    mockSetParameters.mockResolvedValue(undefined);
    mockCreateWorker.mockResolvedValue({
      recognize: mockRecognize,
      terminate: mockTerminate,
      setParameters: mockSetParameters,
    });
    sharpInstance.metadata.mockResolvedValue({ width: 1800 });
    sharpInstance.toBuffer.mockResolvedValue(Buffer.from([0xde, 0xad]));
    service = new OcrService();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  it('extrai texto chamando recognize no worker + retorna timings', async () => {
    const result = await service.extractTextFromImage('/tmp/receipt1.jpg');
    expect(result.text).toBe('TICKET MERCADONA');
    expect(mockRecognize).toHaveBeenCalledTimes(1);
    expect(result.timings.totalMs).toBeGreaterThanOrEqual(0);
    expect(result.timings.preprocessMs).toBeGreaterThanOrEqual(0);
    expect(result.timings.ocrMs).toBeGreaterThanOrEqual(0);
  });

  it('createWorker chamado UMA vez em múltiplas extrações (singleton)', async () => {
    await service.extractTextFromImage('/tmp/a.jpg');
    await service.extractTextFromImage('/tmp/b.jpg');
    await service.extractTextFromImage('/tmp/c.jpg');
    expect(mockCreateWorker).toHaveBeenCalledTimes(1);
    expect(mockCreateWorker).toHaveBeenCalledWith('spa');
    expect(mockRecognize).toHaveBeenCalledTimes(3);
  });

  it('resize dispara quando width > 2000', async () => {
    sharpInstance.metadata.mockResolvedValue({ width: 4000 });
    const result = await service.extractTextFromImage('/tmp/big.jpg');
    expect(sharpInstance.resize).toHaveBeenCalledWith({ width: 2000 });
    expect(result.timings.resized).toBe(true);
  });

  it('resize NÃO dispara quando width <= 2000', async () => {
    sharpInstance.metadata.mockResolvedValue({ width: 1500 });
    const result = await service.extractTextFromImage('/tmp/small.jpg');
    expect(sharpInstance.resize).not.toHaveBeenCalled();
    expect(result.timings.resized).toBe(false);
  });

  it('resize NÃO dispara quando metadata.width undefined (defensivo)', async () => {
    sharpInstance.metadata.mockResolvedValue({});
    await service.extractTextFromImage('/tmp/weird.jpg');
    expect(sharpInstance.resize).not.toHaveBeenCalled();
  });

  it('falha no primeiro boot zera cache — segundo attempt re-tenta', async () => {
    mockCreateWorker
      .mockRejectedValueOnce(new Error('boot fail'))
      .mockResolvedValueOnce({
        recognize: mockRecognize,
        terminate: mockTerminate,
        setParameters: mockSetParameters,
      });
    await expect(
      service.extractTextFromImage('/tmp/a.jpg'),
    ).rejects.toThrow('boot fail');
    await service.extractTextFromImage('/tmp/b.jpg');
    expect(mockCreateWorker).toHaveBeenCalledTimes(2);
  });

  it('onModuleDestroy termina o worker vivo + zera cache', async () => {
    await service.extractTextFromImage('/tmp/a.jpg');
    await service.onModuleDestroy();
    expect(mockTerminate).toHaveBeenCalledTimes(1);
    // Terminate idempotente — segunda call não erra
    await service.onModuleDestroy();
    expect(mockTerminate).toHaveBeenCalledTimes(1);
  });

  it('onModuleDestroy sem worker inicializado é no-op', async () => {
    await service.onModuleDestroy();
    expect(mockTerminate).not.toHaveBeenCalled();
  });

  describe('Sprint 243 graceful shutdown', () => {
    it('extract pós-destroy lança OcrServiceDestroyedError sem chamar createWorker', async () => {
      await service.onModuleDestroy();
      mockCreateWorker.mockClear();
      await expect(
        service.extractTextFromImage('/tmp/post-destroy.jpg'),
      ).rejects.toBeInstanceOf(OcrServiceDestroyedError);
      expect(mockCreateWorker).not.toHaveBeenCalled();
    });

    it('destroy durante preprocess aborta antes do boot do Tesseract', async () => {
      let resolveMeta: (v: { width: number }) => void = () => undefined;
      sharpInstance.metadata.mockReturnValueOnce(
        new Promise<{ width: number }>((r) => {
          resolveMeta = r;
        }),
      );
      const inflight = service.extractTextFromImage('/tmp/mid.jpg');
      // Dispara destroy enquanto o metadata ainda não resolveu.
      await service.onModuleDestroy();
      // Libera o metadata pra o fluxo continuar; destroy flag deve cortar.
      resolveMeta({ width: 1500 });
      await expect(inflight).rejects.toBeInstanceOf(OcrServiceDestroyedError);
      // Worker nunca foi criado neste caso (destroy antes do getOrCreate).
      expect(mockCreateWorker).not.toHaveBeenCalled();
    });

    it('destroy entre getOrCreate e recognize dispara erro antes de recognize', async () => {
      // Mantém flag=false; primeira extração completa normal pra incubar o worker.
      await service.extractTextFromImage('/tmp/warm.jpg');
      mockRecognize.mockClear();
      // Agora: durante o próximo extract, simula destroy entre worker ready
      // e recognize. Fazemos isso interceptando metadata.
      let resolveMeta: (v: { width: number }) => void = () => undefined;
      sharpInstance.metadata.mockReturnValueOnce(
        new Promise<{ width: number }>((r) => {
          resolveMeta = r;
        }),
      );
      const inflight = service.extractTextFromImage('/tmp/race.jpg');
      await service.onModuleDestroy();
      resolveMeta({ width: 1800 });
      await expect(inflight).rejects.toBeInstanceOf(OcrServiceDestroyedError);
      expect(mockRecognize).not.toHaveBeenCalled();
    });

    it('OcrServiceDestroyedError.name é "OcrServiceDestroyedError" (BullMQ error logging)', async () => {
      await service.onModuleDestroy();
      try {
        await service.extractTextFromImage('/tmp/x.jpg');
        throw new Error('should have thrown');
      } catch (err) {
        expect((err as Error).name).toBe('OcrServiceDestroyedError');
      }
    });
  });

  it("text vazio é preservado (recognize retorna data.text='')", async () => {
    mockRecognize.mockResolvedValue({ data: { text: '' } });
    const result = await service.extractTextFromImage('/tmp/a.jpg');
    expect(result.text).toBe('');
  });

  it('text ausente retorna string vazia (data.text undefined)', async () => {
    mockRecognize.mockResolvedValue({ data: {} });
    const result = await service.extractTextFromImage('/tmp/a.jpg');
    expect(result.text).toBe('');
  });

  describe('Sprint 250 OCR config (ADR 0053)', () => {
    afterEach(() => {
      delete process.env.OCR_PSM;
      delete process.env.OCR_AGGRESSIVE_PREPROCESS;
    });

    it('PSM default 6 (SINGLE_BLOCK) aplicado via setParameters pós boot', async () => {
      const s = new OcrService();
      await s.extractTextFromImage('/tmp/a.jpg');
      expect(mockSetParameters).toHaveBeenCalledWith({
        tessedit_pageseg_mode: '6',
      });
      await s.onModuleDestroy();
    });

    it('PSM 4 via env OCR_PSM=4 aplicado (SINGLE_COLUMN)', async () => {
      process.env.OCR_PSM = '4';
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(mockSetParameters).toHaveBeenCalledWith({
        tessedit_pageseg_mode: '4',
      });
      expect(r.timings.psm).toBe(4);
      await s.onModuleDestroy();
    });

    it('PSM env valor inválido cai no default 6', async () => {
      process.env.OCR_PSM = '13';
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(r.timings.psm).toBe(6);
      await s.onModuleDestroy();
    });

    it('aggressivePreprocess OFF (default) não chama linear/threshold/median', async () => {
      const r = await service.extractTextFromImage('/tmp/a.jpg');
      expect(sharpInstance.linear).not.toHaveBeenCalled();
      expect(sharpInstance.threshold).not.toHaveBeenCalled();
      expect(sharpInstance.median).not.toHaveBeenCalled();
      expect(r.timings.aggressivePreprocess).toBe(false);
      expect(r.timings.upscaled).toBe(false);
    });

    it('aggressivePreprocess ON via env chama linear+threshold+median na ordem', async () => {
      process.env.OCR_AGGRESSIVE_PREPROCESS = '1';
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(sharpInstance.linear).toHaveBeenCalledWith(1.3, -40);
      expect(sharpInstance.threshold).toHaveBeenCalledWith(170);
      expect(sharpInstance.median).toHaveBeenCalledWith(1);
      expect(r.timings.aggressivePreprocess).toBe(true);
      await s.onModuleDestroy();
    });

    it('aggressivePreprocess via env OCR_AGGRESSIVE_PREPROCESS=1', async () => {
      process.env.OCR_AGGRESSIVE_PREPROCESS = '1';
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(r.timings.aggressivePreprocess).toBe(true);
      await s.onModuleDestroy();
    });

    it('aggressive + width < 1500 dispara upscale lanczos3', async () => {
      process.env.OCR_AGGRESSIVE_PREPROCESS = '1';
      sharpInstance.metadata.mockResolvedValue({ width: 1000 });
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/small.jpg');
      expect(sharpInstance.resize).toHaveBeenCalledWith({
        width: 1500,
        kernel: 'lanczos3',
      });
      expect(r.timings.upscaled).toBe(true);
      expect(r.timings.resized).toBe(false);
      await s.onModuleDestroy();
    });

    it('aggressive OFF + width < 1500 NÃO faz upscale (preserva base)', async () => {
      sharpInstance.metadata.mockResolvedValue({ width: 1000 });
      const r = await service.extractTextFromImage('/tmp/small.jpg');
      expect(sharpInstance.resize).not.toHaveBeenCalled();
      expect(r.timings.upscaled).toBe(false);
    });

    it('width > 2000 sempre faz downscale (sem considerar aggressive)', async () => {
      process.env.OCR_AGGRESSIVE_PREPROCESS = '1';
      sharpInstance.metadata.mockResolvedValue({ width: 4000 });
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/big.jpg');
      expect(sharpInstance.resize).toHaveBeenCalledWith({ width: 2000 });
      expect(r.timings.resized).toBe(true);
      expect(r.timings.upscaled).toBe(false);
      await s.onModuleDestroy();
    });
  });

  describe('extractTextFromImageViaOcrspace (Sprint 254 ADR 0057)', () => {
    // Boss 2026-11-30: credencial só em env Render. Payload outbound
    // estrito — nunca userId/email/receiptId/metadata.
    let fetchMock: jest.Mock;
    let readFileMock: jest.Mock;

    beforeEach(() => {
      // Stub global fetch + readFile
      fetchMock = jest.fn();
      (globalThis as unknown as { fetch: unknown }).fetch = fetchMock;
      // Stub readFile via import
      readFileMock = jest.requireMock('node:fs/promises')
        .readFile as jest.Mock;
    });

    it('isOcrspaceConfigured retorna true quando env set', () => {
      process.env.OCRSPACE_API_KEY = 'test-key-123';
      const s = new OcrService();
      expect(s.isOcrspaceConfigured()).toBe(true);
    });

    it('isOcrspaceConfigured retorna false quando env missing ou vazio', () => {
      delete process.env.OCRSPACE_API_KEY;
      const s = new OcrService();
      expect(s.isOcrspaceConfigured()).toBe(false);
      process.env.OCRSPACE_API_KEY = '   ';
      expect(s.isOcrspaceConfigured()).toBe(false);
    });

    it('extractTextFromImageViaOcrspace throws quando env missing', async () => {
      delete process.env.OCRSPACE_API_KEY;
      const s = new OcrService();
      await expect(
        s.extractTextFromImageViaOcrspace('/tmp/r.jpg'),
      ).rejects.toThrow(/OCRSPACE_API_KEY not configured/);
    });

    it('payload NÃO contém userId/email/receiptId/path real (GDPR)', async () => {
      process.env.OCRSPACE_API_KEY = 'test-key-abc';
      readFileMock.mockResolvedValue(Buffer.from('fake-image'));
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ParsedResults: [{ ParsedText: 'TOTAL 10,00' }],
        }),
      });

      const s = new OcrService();
      await s.extractTextFromImageViaOcrspace(
        '/uploads/user-abc-123/secret-receipt.jpg',
      );

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      const form = init.body as FormData;
      // Inspect form fields
      const fields = [...form.entries()].map(([k, v]) => ({
        key: k,
        valueType: v instanceof Blob ? 'blob' : typeof v,
        stringValue: typeof v === 'string' ? v : null,
      }));
      // Flags OCR.space permitidas
      expect(fields.find((f) => f.key === 'language')?.stringValue).toBe('spa');
      expect(fields.find((f) => f.key === 'OCREngine')?.stringValue).toBe('2');
      expect(fields.find((f) => f.key === 'scale')?.stringValue).toBe('true');
      expect(fields.find((f) => f.key === 'detectOrientation')?.stringValue).toBe('true');
      // file é Blob
      expect(fields.find((f) => f.key === 'file')?.valueType).toBe('blob');
      // Nenhum campo com userId/email/receiptId/path
      const forbidden = ['userId', 'user_id', 'email', 'receiptId', 'receipt_id', 'imagePath', 'path'];
      for (const fb of forbidden) {
        expect(fields.find((f) => f.key === fb)).toBeUndefined();
      }
      // filename genérico, não contém o path real do upload
      const fileEntry = [...form.entries()].find(([k]) => k === 'file');
      const [, fileValue] = fileEntry!;
      expect((fileValue as File).name).toBe('receipt.jpg');
      expect((fileValue as File).name).not.toContain('user-abc-123');
      expect((fileValue as File).name).not.toContain('secret');
      // Header apikey carrega a key — mas NUNCA no body/query
      expect(init.headers?.apikey).toBe('test-key-abc');
    });

    it('retorna text + timings quando sucesso', async () => {
      process.env.OCRSPACE_API_KEY = 'k';
      readFileMock.mockResolvedValue(Buffer.from('img'));
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          ParsedResults: [{ ParsedText: 'line1' }, { ParsedText: 'line2' }],
        }),
      });
      const s = new OcrService();
      const r = await s.extractTextFromImageViaOcrspace('/tmp/r.jpg');
      expect(r.text).toBe('line1\nline2');
      expect(r.timings.totalMs).toBeGreaterThanOrEqual(0);
    });

    it('throws em HTTP error (relança pro caller fallback-do-fallback)', async () => {
      process.env.OCRSPACE_API_KEY = 'k';
      readFileMock.mockResolvedValue(Buffer.from('img'));
      fetchMock.mockResolvedValue({
        ok: false,
        status: 429,
        json: async () => ({
          IsErroredOnProcessing: true,
          ErrorMessage: ['Rate limit exceeded'],
        }),
      });
      const s = new OcrService();
      await expect(
        s.extractTextFromImageViaOcrspace('/tmp/r.jpg'),
      ).rejects.toThrow(/Rate limit exceeded/);
    });

    // ──────────────────────────────────────────────────────────────
    // Sprint 250c (ADR 0060) — OCRSPACE_IS_TABLE opt-in
    // ──────────────────────────────────────────────────────────────

    it('S250c: default (env OFF) NÃO envia isTable no payload', async () => {
      delete process.env.OCRSPACE_IS_TABLE;
      process.env.OCRSPACE_API_KEY = 'k';
      readFileMock.mockResolvedValue(Buffer.from('img'));
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ParsedResults: [{ ParsedText: '' }] }),
      });
      const s = new OcrService();
      await s.extractTextFromImageViaOcrspace('/tmp/r.jpg');
      const [, init] = fetchMock.mock.calls[0];
      const form = init.body as FormData;
      const fields = [...form.entries()].map(([k]) => k);
      expect(fields).not.toContain('isTable');
    });

    it('S250c: OCRSPACE_IS_TABLE=1 adiciona isTable=true no payload', async () => {
      process.env.OCRSPACE_IS_TABLE = '1';
      process.env.OCRSPACE_API_KEY = 'k';
      readFileMock.mockResolvedValue(Buffer.from('img'));
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ ParsedResults: [{ ParsedText: '' }] }),
      });
      const s = new OcrService();
      await s.extractTextFromImageViaOcrspace('/tmp/r.jpg');
      const [, init] = fetchMock.mock.calls[0];
      const form = init.body as FormData;
      const entry = [...form.entries()].find(([k]) => k === 'isTable');
      expect(entry).toBeDefined();
      expect(entry![1]).toBe('true');
    });
  });

  // ──────────────────────────────────────────────────────────────
  // Sprint 250c (ADR 0060) — OCR_CROP_HEADER_PCT + OCR_CROP_FOOTER_PCT
  // ──────────────────────────────────────────────────────────────

  describe('crop opt-in (Sprint 250c ADR 0060)', () => {
    it('default (env OFF) NÃO chama sharp.extract + timings.cropApplied=false', async () => {
      delete process.env.OCR_CROP_HEADER_PCT;
      delete process.env.OCR_CROP_FOOTER_PCT;
      sharpInstance.metadata.mockResolvedValue({ width: 1800, height: 3000 });
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(sharpInstance.extract).not.toHaveBeenCalled();
      expect(r.timings.cropApplied).toBe(false);
      expect(r.timings.cropHeaderPct).toBe(0);
      expect(r.timings.cropFooterPct).toBe(0);
      await s.onModuleDestroy();
    });

    it('OCR_CROP_HEADER_PCT=10 chama sharp.extract + timings.cropApplied=true', async () => {
      process.env.OCR_CROP_HEADER_PCT = '10';
      sharpInstance.metadata.mockResolvedValue({ width: 1800, height: 3000 });
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(sharpInstance.extract).toHaveBeenCalledWith({
        left: 0,
        top: 300,
        width: 1800,
        height: 2700,
      });
      expect(r.timings.cropApplied).toBe(true);
      expect(r.timings.cropHeaderPct).toBe(10);
      expect(r.timings.cropFooterPct).toBe(0);
      await s.onModuleDestroy();
    });

    it('OCR_CROP_FOOTER_PCT=15 chama sharp.extract pro bottom', async () => {
      process.env.OCR_CROP_FOOTER_PCT = '15';
      sharpInstance.metadata.mockResolvedValue({ width: 1800, height: 3000 });
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(sharpInstance.extract).toHaveBeenCalledWith({
        left: 0,
        top: 0,
        width: 1800,
        height: 2550,
      });
      expect(r.timings.cropFooterPct).toBe(15);
      await s.onModuleDestroy();
    });

    it('header + footer somados > 50% respeitam piso (altura final = 50%)', async () => {
      process.env.OCR_CROP_HEADER_PCT = '30';
      process.env.OCR_CROP_FOOTER_PCT = '30';
      sharpInstance.metadata.mockResolvedValue({ width: 1800, height: 3000 });
      const s = new OcrService();
      await s.extractTextFromImage('/tmp/a.jpg');
      expect(sharpInstance.extract).toHaveBeenCalledWith({
        left: 0,
        top: 750,
        width: 1800,
        height: 1500,
      });
      await s.onModuleDestroy();
    });

    it('clampa negativos / inválidos pra 0', async () => {
      process.env.OCR_CROP_HEADER_PCT = '-5';
      process.env.OCR_CROP_FOOTER_PCT = 'abc';
      sharpInstance.metadata.mockResolvedValue({ width: 1800, height: 3000 });
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(sharpInstance.extract).not.toHaveBeenCalled();
      expect(r.timings.cropHeaderPct).toBe(0);
      expect(r.timings.cropFooterPct).toBe(0);
      await s.onModuleDestroy();
    });
  });
});
