import type { Sharp } from 'sharp';
import {
  applyCrop,
  clampPct,
  resolveCropFromEnv,
} from './ocr-crop.util';

function makePipelineMock(): Sharp & { extract: jest.Mock } {
  const extract = jest.fn().mockReturnThis();
  return { extract } as unknown as Sharp & { extract: typeof extract };
}

describe('clampPct', () => {
  it('retorna 0 pra valores inválidos / vazios', () => {
    expect(clampPct(undefined)).toBe(0);
    expect(clampPct('')).toBe(0);
    expect(clampPct('abc')).toBe(0);
    expect(clampPct(null)).toBe(0);
  });
  it('clampa negativos pra 0', () => {
    expect(clampPct('-5')).toBe(0);
  });
  it('clampa > 30 pra 30', () => {
    expect(clampPct('100')).toBe(30);
    expect(clampPct('30')).toBe(30);
  });
  it('aceita 0..30', () => {
    expect(clampPct('0')).toBe(0);
    expect(clampPct('10')).toBe(10);
    expect(clampPct('29')).toBe(29);
  });
});

describe('resolveCropFromEnv', () => {
  it('default 0/0 quando env vazio', () => {
    expect(resolveCropFromEnv({})).toEqual({ headerPct: 0, footerPct: 0 });
  });
  it('lê OCR_CROP_HEADER_PCT + OCR_CROP_FOOTER_PCT', () => {
    expect(
      resolveCropFromEnv({
        OCR_CROP_HEADER_PCT: '10',
        OCR_CROP_FOOTER_PCT: '15',
      }),
    ).toEqual({ headerPct: 10, footerPct: 15 });
  });
  it('clampa > 30', () => {
    expect(
      resolveCropFromEnv({
        OCR_CROP_HEADER_PCT: '40',
        OCR_CROP_FOOTER_PCT: '50',
      }),
    ).toEqual({ headerPct: 30, footerPct: 30 });
  });
});

describe('applyCrop', () => {
  const dims = { widthBefore: 1500, heightBefore: 3000 };

  it('no-op quando ambos 0', () => {
    const p = makePipelineMock();
    const r = applyCrop(p, dims, { headerPct: 0, footerPct: 0 });
    expect(r.applied).toBe(false);
    expect(r.cropHeight).toBe(3000);
    expect(p.extract).not.toHaveBeenCalled();
  });

  it('aplica sharp.extract quando só header > 0', () => {
    const p = makePipelineMock();
    const r = applyCrop(p, dims, { headerPct: 10, footerPct: 0 });
    expect(r.applied).toBe(true);
    expect(r.cropTop).toBe(300);
    expect(r.cropHeight).toBe(2700);
    expect(p.extract).toHaveBeenCalledWith({
      left: 0,
      top: 300,
      width: 1500,
      height: 2700,
    });
  });

  it('aplica sharp.extract quando só footer > 0', () => {
    const p = makePipelineMock();
    const r = applyCrop(p, dims, { headerPct: 0, footerPct: 20 });
    expect(r.applied).toBe(true);
    expect(r.cropTop).toBe(0);
    expect(r.cropHeight).toBe(2400);
    expect(p.extract).toHaveBeenCalledWith({
      left: 0,
      top: 0,
      width: 1500,
      height: 2400,
    });
  });

  it('header + footer juntos, soma <= 50%', () => {
    const p = makePipelineMock();
    const r = applyCrop(p, dims, { headerPct: 15, footerPct: 20 });
    expect(r.applied).toBe(true);
    // header 15% de 3000 = 450; footer 20% = 600; remanescente 1950
    expect(r.cropTop).toBe(450);
    expect(r.cropHeight).toBe(1950);
  });

  it('respeita piso 50% altura mesmo quando header+footer somam > 50', () => {
    const p = makePipelineMock();
    const r = applyCrop(p, dims, { headerPct: 30, footerPct: 30 });
    // Soma 60 > 50 → escala por 50/60 = 0.833; header=25, footer=25.
    // 25% de 3000 = 750 topo + 750 base; remanescente 1500 = 50%.
    expect(r.applied).toBe(true);
    expect(r.cropTop).toBe(750);
    expect(r.cropHeight).toBe(1500);
  });

  it('no-op defensivo quando heightBefore inválido', () => {
    const p = makePipelineMock();
    const r = applyCrop(
      p,
      { widthBefore: 1500, heightBefore: 0 },
      { headerPct: 10, footerPct: 10 },
    );
    expect(r.applied).toBe(false);
    expect(p.extract).not.toHaveBeenCalled();
  });
});
