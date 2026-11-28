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
  metadata: jest.fn(),
  toBuffer: jest.fn(),
};

jest.mock('sharp', () => ({
  __esModule: true,
  default: jest.fn(() => sharpInstance),
}));

import { OcrService, OcrServiceDestroyedError } from './ocr.service';

describe('OcrService (Sprint 240 #14)', () => {
  let service: OcrService;

  beforeEach(() => {
    jest.clearAllMocks();
    delete process.env.OCR_PSM;
    delete process.env.OCR_AGGRESSIVE_PREPROCESS;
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

    it('PSM 4 via config constructor aplicado (SINGLE_COLUMN)', async () => {
      const s = new OcrService({ psm: 4 });
      const r = await s.extractTextFromImage('/tmp/a.jpg');
      expect(mockSetParameters).toHaveBeenCalledWith({
        tessedit_pageseg_mode: '4',
      });
      expect(r.timings.psm).toBe(4);
      await s.onModuleDestroy();
    });

    it('PSM via env OCR_PSM=4 override quando config vazio', async () => {
      process.env.OCR_PSM = '4';
      const s = new OcrService();
      const r = await s.extractTextFromImage('/tmp/a.jpg');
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

    it('aggressivePreprocess ON chama linear+threshold+median na ordem', async () => {
      const s = new OcrService({ aggressivePreprocess: true });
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
      sharpInstance.metadata.mockResolvedValue({ width: 1000 });
      const s = new OcrService({ aggressivePreprocess: true });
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
      sharpInstance.metadata.mockResolvedValue({ width: 4000 });
      const s = new OcrService({ aggressivePreprocess: true });
      const r = await s.extractTextFromImage('/tmp/big.jpg');
      expect(sharpInstance.resize).toHaveBeenCalledWith({ width: 2000 });
      expect(r.timings.resized).toBe(true);
      expect(r.timings.upscaled).toBe(false);
      await s.onModuleDestroy();
    });
  });
});
