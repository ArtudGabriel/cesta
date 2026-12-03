/**
 * Sprint 250c (ADR 0060) · OCR crop top/bottom.
 *
 * Tickets longos Mercadona (22 itens, ~55€) misturam cabeçalho (nome loja,
 * NIF, endereço, telefone, data) e rodapé (publicidade "Gracias por su
 * visita", devolución 30 días, blocos de barras, CIF) com o corpo útil
 * (itens + total). O volume de texto fora do corpo reduz confiança dos
 * glifos do corpo em Tesseract — especialmente quando o papel enruga e o
 * contraste cai nas margens.
 *
 * Esta utilidade cria um pipeline `sharp.extract` opcional em percentuais
 * configuráveis via env (`OCR_CROP_HEADER_PCT`, `OCR_CROP_FOOTER_PCT`,
 * clampeados [0,30]). Default 0/0 = no-op. A chamada é pura: dado um
 * `sharp.Sharp` + `{ widthBefore, heightBefore }` já extraídos via metadata,
 * retorna o mesmo pipeline COM crop aplicado quando os percentuais > 0, ou
 * o pipeline inalterado quando ambos são 0.
 *
 * Função pura (não executa IO aqui) → testável sem imagem real.
 */
import type { Sharp } from 'sharp';

export interface CropConfig {
  headerPct: number;
  footerPct: number;
}

const MIN_PCT = 0;
const MAX_PCT = 30;

export function clampPct(raw: unknown): number {
  const n = typeof raw === 'string' ? Number.parseInt(raw.trim(), 10) : NaN;
  if (!Number.isFinite(n)) return 0;
  if (n < MIN_PCT) return 0;
  if (n > MAX_PCT) return MAX_PCT;
  return n;
}

export function resolveCropFromEnv(env: NodeJS.ProcessEnv = process.env): CropConfig {
  return {
    headerPct: clampPct(env.OCR_CROP_HEADER_PCT),
    footerPct: clampPct(env.OCR_CROP_FOOTER_PCT),
  };
}

export interface CropDims {
  widthBefore: number;
  heightBefore: number;
}

export interface CropResult {
  applied: boolean;
  cropTop: number;
  cropHeight: number;
}

/**
 * Aplica `sharp.extract` quando qualquer percentual > 0. Mantém largura
 * total; só mexe em altura. Garante altura final >= 50% da original mesmo
 * com valores máximos (30+30 = 60 → 40% restante bateria piso de 50% →
 * reduz ambos proporcionalmente pra respeitar o piso).
 */
export function applyCrop(
  pipeline: Sharp,
  dims: CropDims,
  cfg: CropConfig,
): CropResult {
  const { widthBefore, heightBefore } = dims;
  let { headerPct, footerPct } = cfg;
  if (headerPct === 0 && footerPct === 0) {
    return { applied: false, cropTop: 0, cropHeight: heightBefore };
  }
  if (!Number.isFinite(heightBefore) || heightBefore <= 0) {
    return { applied: false, cropTop: 0, cropHeight: heightBefore };
  }
  // Piso 50% altura preservada.
  const totalPct = headerPct + footerPct;
  if (totalPct > 50) {
    const scale = 50 / totalPct;
    headerPct = Math.floor(headerPct * scale);
    footerPct = Math.floor(footerPct * scale);
  }
  const cropTop = Math.floor((headerPct / 100) * heightBefore);
  const cropBottom = Math.floor((footerPct / 100) * heightBefore);
  const cropHeight = heightBefore - cropTop - cropBottom;
  if (cropHeight <= 0) {
    return { applied: false, cropTop: 0, cropHeight: heightBefore };
  }
  pipeline.extract({
    left: 0,
    top: cropTop,
    width: widthBefore,
    height: cropHeight,
  });
  return { applied: true, cropTop, cropHeight };
}
