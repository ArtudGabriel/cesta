// Parser heurístico de nota fiscal espanhola.
// Formatos variam entre redes; o parser busca padrões comuns:
//  - cabeçalho com nome do mercado
//  - data no formato dd/mm/yyyy
//  - linhas de item: "<quantidade>? <nome> ... <preço>"
//  - rodapé com "TOTAL" + preço

const SUPERMARKET_KEYWORDS: Array<{ slug: string; patterns: RegExp[] }> = [
  { slug: 'mercadona', patterns: [/mercadona/i, /hacendado/i] },
  { slug: 'carrefour', patterns: [/carrefour/i] },
  { slug: 'alcampo', patterns: [/alcampo/i, /auchan/i] },
  { slug: 'lidl', patterns: [/\blidl\b/i] },
  { slug: 'froiz', patterns: [/froiz/i] },
  // Sprint 247: pattern antigo `\bdia %?\b` falhava em "DIA %\n" porque o
  // `\b` final não casa quando `%` precede `\n` (ambos non-word, sem
  // boundary). Novo: linha começa com "dia" (word-boundary final deixa de
  // depender do char seguinte). Pega "DIA", "DIA %", "DIA MAX".
  { slug: 'dia', patterns: [/^\s*dia\b/im, /super\s*dia/i] },
  { slug: 'aldi', patterns: [/\baldi\b/i] },
];

// Regex pra preço espanhol: "1,99" ou "1.99", opcional "€" / "EUR"
const PRICE_REGEX = /(\d{1,4}[.,]\d{2})\s*€?/;
// Sprint 247 (#16): Tesseract às vezes inclui caracteres de ruído no fim
// (pontos, hifens, OCR confusables tipo "·"). Aceitar trailing €/EUR
// e um residual non-digit curto.
const PRICE_END_REGEX = /(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu)?\s*[.\-·]?\s*$/i;
// DATE: Mercadona "24/11/2026", DIA "24-11-2026", algumas notas "24.11.2026".
// Separador whitespace (ex: "24 11 2026") NÃO é aceito aqui porque `\s`
// cruza newline — "35\n24/11" seria capturado como "35-24-11" com year 11
// (fora do range plausível). Se adapter confirmar que algum ticket usa
// espaço mesmo, vira regex secundário com âncora de linha.
const DATE_REGEX = /(\d{2})[\/\-.](\d{2})[\/\-.](\d{2,4})/;
const QTY_REGEX = /^(\d{1,3}(?:[.,]\d+)?)\s*(?:x|X|\*)\s/;
// TOTAL com OCR confusables (T0TAL · TGTAL · TOTAI) + variações de rodapé
// espanhol: "TOTAL", "TOTAL A PAGAR", "IMPORTE TOTAL", "TOTAL FACTURA",
// "TOTAL COMPRA".
//
// Sprint 247 AJUSTE Boss (2026-11-28 PR #234): regex original casava
// SUBTOTAL porque "SUBTOTAL" contém "TOTAL" como sufixo e o regex não
// tinha âncora. Lookbehind `(?<!sub)` bloqueia o match quando as 3
// letras anteriores formam "sub" (case-insensitive via flag /i). Mantém
// `(?!idad)` pra evitar "TOTALIDAD" (subtotal de IVA).
//
// Observação: a regex continua sem âncora de início de linha porque
// `detectTotal` já itera line-by-line — ancorar com `^` deixaria de
// captar "TOTAL... €" com prefixo whitespace que algumas notas trazem.
const TOTAL_LINE =
  /(?<!sub)(?:t[o0g]tal|t[1i]tal|totai|importe\s+t[o0]tal)(?!idad)\b[^0-9]*?(\d{1,4}[.,]\d{2})/i;

// Sprint 250 (ADR 0053 + Boss probe 2026-11-30 PR #240 · decisão A
// 2026-11-30 expandida): fallback chain em `detectTotal`:
//   (1) TOTAL_LINE strict (TOTAL, TOTAL A PAGAR, IMPORTE TOTAL).
//   (2) TOTAL_NOISY_LINE: "sintal:" / "cintal:" (Tesseract garblou
//       "Total:" em Froiz amassado).
//   (3) PAYMENT lines MAX: coleta todos os matches de TARJETA / IMPORTE
//       / EFECTIVO / ENTREGA e escolhe o MAIOR valor. Em pagamento
//       single-method o payment line carrega o mesmo valor do TOTAL;
//       em split, o maior tende a ser o total (ou o valor principal).
//   (4) Exclui qualquer linha contendo SUBTOTAL / BASE / CUOTA (base
//       imponible, cuota IVA, subtotal parcial).
//
// Linhas reais observadas no corpus 2026-11-30 (8 tickets reais):
//   - "TARJETA BANCARIA 35,16"            ← Mercadona (ticket 2)
//   - "Tarjetas: — 3,50 Eur."              ← Froiz (ticket 3)
//   - "OTARIETA TER 3,50 Eur."             ← Froiz garbled (ticket 3)
//   - "IMPORTE: 17,07 EUR"                 ← Carrefour (ticket 1)
//   - "sintal: 5,50 Eur."                  ← Froiz garbled (ticket 7)
//   - "Entrega: — 5,50 Eur:"               ← Froiz amount tendered (t7)
//   - "efreos! — 5,18 Eur"                 ← Froiz Efectivo garbled (t6)

// TOTAL_NOISY_LINE: Tesseract confunde letras iniciais em "Total:" sob
// papel amassado. Observado "sintal:" (Froiz amassado). Lista explícita,
// zero FP tipo "frontal/mortal".
const TOTAL_NOISY_LINE =
  /\b(?:sintal|cintal|sintai|cintai)\b[^0-9]*?(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;

// TARJETA_LINE: Mercadona "TARJETA BANCARIA 35,16", Froiz "Tarjetas: —
// 3,50 Eur." + variante OCR "OTARIETA TER" (O-prefixo + "T" lido como
// "E"/"R"). Aceita tbm "TARJETA TEF" (terminal TEF Froiz).
const TARJETA_LINE =
  /\b(?:tarjetas?|otarjetas?|otariet[aer]+)(?:\s+(?:bancaria|tef|ter))?\b[^0-9]{0,20}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
// IMPORTE_LINE: "IMPORTE: 17,07 EUR" (Carrefour sozinho). Negative
// lookahead `(?!\s+t[o0]tal)` evita re-cair quando "IMPORTE TOTAL"
// já foi capturado pela TOTAL_LINE acima. `(?!idad)` evita IMPORTIDAD.
const IMPORTE_LINE =
  /\bimporte\b(?!\s+t[o0]tal)(?!idad)[^0-9]{0,15}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
// EFECTIVO_LINE: Froiz "Efectivo: X,XX Eur." Tesseract garbla pra
// "efreos" em papel amassado. Lista explícita + variante com 'ef' +
// qualquer letra até Eur (conservador: 'ef' precede, 'Eur' sucede).
const EFECTIVO_LINE =
  /\b(?:efectivo|efrectivo|efrecti|efrectos|efreos|efrees|efectos|efres)\b[^0-9]{0,20}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
// ENTREGA_LINE: Froiz amount tendered — "Entrega: — 5,50 Eur." (não é
// delivery charge; nestes tickets casa o total pago em cash). Observado
// em ticket 7. Idem ENTREGADO verbose.
const ENTREGA_LINE =
  /\bentrega(?:do)?\b[^0-9]{0,20}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;

const PAYMENT_LINES = [
  TARJETA_LINE,
  IMPORTE_LINE,
  EFECTIVO_LINE,
  ENTREGA_LINE,
];

// Linhas excluídas do fallback MAX (não representam total final).
const PAYMENT_EXCLUDE_RE = /\b(?:subtotal|base|cuota)\b/i;

export interface ParsedItem {
  rawText: string;
  normalizedName: string;
  quantity: number;
  unitPrice: number;
  total: number;
  categoryHint: string | null;
}

export interface ParsedReceipt {
  supermarketSlug: string | null;
  purchaseDate: Date | null;
  total: number | null;
  items: ParsedItem[];
  // Sprint 254 (ADR 0057): valor da maior linha de pagamento (TARJETA /
  // IMPORTE / Tarjetas / Efectivo / Entrega), excluindo SUBTOTAL/BASE/
  // CUOTA. Usado pelo ReceiptsProcessor pra decidir fallback OCR.space:
  // se `total != paymentValue` com diff > 0.01€, dispara trigger `payment_ne`.
  paymentValue: number | null;
}

function toNumber(raw: string): number {
  return parseFloat(raw.replace(/\./g, '').replace(',', '.'));
}

function slugifyLine(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function detectSupermarket(text: string): string | null {
  const head = text.slice(0, Math.min(text.length, 500));
  for (const entry of SUPERMARKET_KEYWORDS) {
    if (entry.patterns.some((p) => p.test(head))) return entry.slug;
  }
  return null;
}

function detectDate(text: string): Date | null {
  const match = text.match(DATE_REGEX);
  if (!match) return null;
  const day = parseInt(match[1], 10);
  const month = parseInt(match[2], 10);
  let year = parseInt(match[3], 10);
  if (year < 100) year += 2000;
  if (
    day < 1 ||
    day > 31 ||
    month < 1 ||
    month > 12 ||
    year < 2015 ||
    year > 2100
  ) {
    return null;
  }
  const date = new Date(Date.UTC(year, month - 1, day));
  return Number.isNaN(date.getTime()) ? null : date;
}

function detectTotal(text: string): number | null {
  // Sprint 250 Boss decisão A 2026-11-30: coleta candidatos de TODAS
  // as regex (TOTAL strict + TOTAL noisy + payment lines) e escolhe o
  // MAIOR. Observado em ticket 2 (Mercadona): TOTAL_LINE casa garbage
  // "TOTAL A L 2,03." (fragmento OCR da linha SUBTOTAL) e TARJETA
  // BANCARIA 35,16 tem o valor real. Comparando MAX: 35,16 > 2,03 →
  // vence o verdadeiro.
  //
  // Guard: linhas contendo SUBTOTAL / BASE / CUOTA são ignoradas
  // em TODAS as regex (SUBTOTAL já tinha lookbehind no TOTAL_LINE;
  // este guard de linha complementa pros payment fallbacks).
  //
  // Em recibos normais (TOTAL 3,24 + TARJETA 3,24): MAX=3,24, mesmo
  // valor — zero regressão. Em split-pay (TOTAL 10 + TARJETA 7 +
  // CASH 3): MAX=10 (strict vence). Em payment-only (Carrefour
  // IMPORTE 17,07): MAX=17,07 (fallback vence).
  const lines = text.split(/\r?\n/);
  const isValid = (n: number) =>
    Number.isFinite(n) && n > 0 && n < 100000;

  const candidates: number[] = [];
  for (const line of lines) {
    if (PAYMENT_EXCLUDE_RE.test(line)) continue;
    for (const regex of [
      TOTAL_LINE,
      TOTAL_NOISY_LINE,
      ...PAYMENT_LINES,
    ]) {
      const m = line.match(regex);
      if (m) {
        const n = toNumber(m[1]);
        if (isValid(n)) candidates.push(n);
      }
    }
  }
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}

function parseItemLine(rawLine: string): ParsedItem | null {
  const cleaned = rawLine.trim();
  if (cleaned.length < 4) return null;

  // Ignora linhas que claramente são totais/subtotais/impostos
  if (
    /subtotal|total|iva\b|efectivo|tarjeta|cambio|cnif|c\.i\.f|cif:|^gracias/i.test(
      cleaned,
    )
  ) {
    return null;
  }

  // Tenta extrair preço final da linha
  const priceMatch = cleaned.match(PRICE_END_REGEX);
  if (!priceMatch) return null;
  const total = toNumber(priceMatch[1]);
  if (!Number.isFinite(total) || total <= 0 || total > 9999) return null;

  // Remove o preço do fim pra pegar nome
  const nameRegion = cleaned
    .slice(0, cleaned.length - priceMatch[0].length)
    .trim();

  // Quantidade opcional no início ("2 x arroz", "0,5 kg")
  let quantity = 1;
  let name = nameRegion;
  const qtyMatch = nameRegion.match(QTY_REGEX);
  if (qtyMatch) {
    const q = toNumber(qtyMatch[1]);
    if (Number.isFinite(q) && q > 0 && q < 100) {
      quantity = q;
      name = nameRegion.slice(qtyMatch[0].length).trim();
    }
  }

  // Nome muito curto ou numérico → provavelmente ruído
  if (name.length < 3 || /^[\d\s.,]+$/.test(name)) return null;

  const unitPrice =
    quantity > 0 ? Math.round((total / quantity) * 100) / 100 : total;

  return {
    rawText: cleaned,
    normalizedName: slugifyLine(name),
    quantity,
    unitPrice,
    total,
    categoryHint: null,
  };
}

function detectPaymentValue(text: string): number | null {
  const lines = text.split(/\r?\n/);
  const isValid = (n: number) =>
    Number.isFinite(n) && n > 0 && n < 100000;
  const vals: number[] = [];
  for (const line of lines) {
    if (PAYMENT_EXCLUDE_RE.test(line)) continue;
    for (const re of PAYMENT_LINES) {
      const m = line.match(re);
      if (m) {
        const n = toNumber(m[1]);
        if (isValid(n)) vals.push(n);
      }
    }
  }
  if (vals.length === 0) return null;
  return Math.max(...vals);
}

export function parseReceipt(rawText: string): ParsedReceipt {
  const supermarketSlug = detectSupermarket(rawText);
  const purchaseDate = detectDate(rawText);
  const total = detectTotal(rawText);
  const paymentValue = detectPaymentValue(rawText);

  const lines = rawText.split(/\r?\n/);
  const items: ParsedItem[] = [];
  for (const line of lines) {
    const parsed = parseItemLine(line);
    if (parsed) items.push(parsed);
  }

  return { supermarketSlug, purchaseDate, total, items, paymentValue };
}

// Exportado para testes/debug
export const __test__ = {
  parseItemLine,
  detectSupermarket,
  detectTotal,
  detectPaymentValue,
  PRICE_REGEX,
};
