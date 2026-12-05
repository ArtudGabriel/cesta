// Sprint 277 (ADR 0094) — Open Food Facts name-search STRICT match pra
// enriquecimento nutricional quando EAN ausente (S274 ADR 0090 revelou
// EAN gap ≈100% prod).
//
// Princípio: dado saúde errado é pior que vazio. STRICT match = ALL três
// critérios devem passar:
//   1. Brand match (case-insensitive · normalize acentos · substring OK)
//   2. Name tokens overlap — todos os top-3 tokens significativos do
//      Product.name devem aparecer no OFF product name
//   3. Size match — packageSize + packageUnit batem com OFF `quantity`
//      dentro ±10% (parse de "1 L", "500 g", "1,5 L", "6 x 250 g" etc)
//
// Rejeita match quando 1+ critério falha → `null` → script pula produto.
// Zero false-positive tolerance.

export interface OffSearchProduct {
  code?: string | null;
  product_name?: string | null;
  product_name_es?: string | null;
  brands?: string | null;
  quantity?: string | null;
  nutriments?: Record<string, number | string | null | undefined> | null;
}

export interface OffSearchResponse {
  count?: number;
  products?: OffSearchProduct[];
}

export interface StrictMatchInput {
  name: string;
  brand: string | null;
  packageSize: number | null;
  packageUnit: 'GRAM' | 'LITER' | 'MILLILITER' | 'UNIT' | string | null;
}

export interface StrictMatchResult {
  match: OffSearchProduct;
  score: {
    brand: boolean;
    tokens: boolean;
    size: boolean;
    sizeDelta: number | null; // ±% desvio pro size · null quando OFF quantity não parseável
  };
}

// Sprint 277 AJUSTE Reviewer (#282): `sin`/`con` NÃO são stopwords.
// "Yogur Danone sin azúcar" (SEM açúcar) vs "Yogur Danone con azúcar"
// (COM açúcar) — negação muda totalmente o dado nutricional. Dropar
// `sin` fazia OFF search bater qualquer OFF "con azúcar" porque top-3
// tokens (yogur, danone, azucar) eram iguais nos dois. Mantém como
// significativos pra forçar match literal da palavra que inverte o
// sentido (dado saúde errado pior que vazio).
const STOPWORDS = new Set([
  'de',
  'del',
  'la',
  'las',
  'el',
  'los',
  'y',
  'o',
  'para',
  'por',
  'pack',
  'marca',
  'ml',
  'g',
  'kg',
  'l',
]);

// Sprint 277 AJUSTE 3 Reviewer (#282): qualificador só no OFF produzia
// false-positive. Ex:
//   "Leche semi" (produto) vs OFF "Leche semi SIN LACTOSA" (COM qualifier
//   ausente no produto) → tokensMatch retornava TRUE (todos tokens produto
//   presentes no OFF). Dado sem/com lactose inverte perfil nutricional.
//   "Pan" vs OFF "Pan INTEGRAL" · "Coca-Cola" vs OFF "Coca-Cola ZERO" seguem
//   mesmo padrão.
// Fix: checagem simétrica — qualifier em um lado que falta no outro → reject.
// Bias false-negative preservado (dado saúde errado pior que vazio).
const SYMMETRIC_QUALIFIERS = new Set([
  // Negação nutricional
  'sin',
  'con',
  // Nutrientes (pareados com sin/con, OR standalone "zero lactosa")
  'lactosa',
  'azucar',
  'azucares',
  'gluten',
  'sal',
  'cafeina',
  'grasa',
  'grasas',
  // Dietético / tipo
  'zero',
  'light',
  'diet',
  'integral',
  'natural',
  // Leite / lácteo
  'entera',
  'semi',
  'semidesnatada',
  'desnatada',
  // Café
  'descafeinado',
  'desafeinado',
  // Orgânico
  'bio',
  'eco',
  'ecologico',
  'organico',
  // Preparação
  'rallado',
  'picado',
  'molido',
  'entero',
]);

/** Normaliza string: lowercase + sem acentos + espaços únicos. */
export function normalize(s: string): string {
  return s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Top-3 tokens significativos do name (dropa stopwords + números puros). */
export function significantTokens(name: string, top = 3): string[] {
  const out: string[] = [];
  for (const raw of normalize(name).split(' ')) {
    if (raw.length < 3) continue;
    if (STOPWORDS.has(raw)) continue;
    if (/^\d+$/.test(raw)) continue;
    out.push(raw);
    if (out.length >= top) break;
  }
  return out;
}

/**
 * Parse OFF `quantity` string pra { value, unit } canonical.
 * Suporta:
 *   "1 L" / "1,5 L" / "500 g" / "500 ml"
 *   "6 x 250 g" → multiplicador
 *   "1kg" (sem espaço) / "1Kg"
 *   "500ml"
 * Retorna null quando não parseável.
 */
export function parseOffQuantity(
  qty: string | null | undefined,
): { grams: number | null; mls: number | null; units: number | null } | null {
  if (!qty || typeof qty !== 'string') return null;
  const normalized = qty.toLowerCase().replace(',', '.').trim();
  // Multiplicador: "N x Y UNIT"
  const mulMatch = normalized.match(
    /^(\d+(?:\.\d+)?)\s*x\s*(\d+(?:\.\d+)?)\s*(kg|g|l|ml|cl|uds?|u)\b/,
  );
  if (mulMatch) {
    const n = Number.parseFloat(mulMatch[1]);
    const v = Number.parseFloat(mulMatch[2]);
    const unit = mulMatch[3];
    return canonToSize(n * v, unit);
  }
  // Single: "Y UNIT"
  const singleMatch = normalized.match(
    /^(\d+(?:\.\d+)?)\s*(kg|g|l|ml|cl|uds?|u)\b/,
  );
  if (singleMatch) {
    const v = Number.parseFloat(singleMatch[1]);
    const unit = singleMatch[2];
    return canonToSize(v, unit);
  }
  return null;
}

function canonToSize(
  value: number,
  unit: string,
): { grams: number | null; mls: number | null; units: number | null } {
  if (!Number.isFinite(value) || value <= 0) {
    return { grams: null, mls: null, units: null };
  }
  switch (unit) {
    case 'kg':
      return { grams: value * 1000, mls: null, units: null };
    case 'g':
      return { grams: value, mls: null, units: null };
    case 'l':
      return { grams: null, mls: value * 1000, units: null };
    case 'ml':
      return { grams: null, mls: value, units: null };
    case 'cl':
      return { grams: null, mls: value * 10, units: null };
    case 'u':
    case 'ud':
    case 'uds':
      return { grams: null, mls: null, units: value };
    default:
      return { grams: null, mls: null, units: null };
  }
}

/** Converte Product packageSize/packageUnit pra forma canonical. */
function productToSize(
  size: number | null,
  unit: string | null,
): { grams: number | null; mls: number | null; units: number | null } {
  if (size == null || !Number.isFinite(size) || size <= 0) {
    return { grams: null, mls: null, units: null };
  }
  switch (unit) {
    case 'GRAM':
      return { grams: size, mls: null, units: null };
    case 'LITER':
      return { grams: null, mls: size * 1000, units: null };
    case 'MILLILITER':
      return { grams: null, mls: size, units: null };
    case 'UNIT':
      return { grams: null, mls: null, units: size };
    default:
      return { grams: null, mls: null, units: null };
  }
}

/**
 * Size match: comparar canonical (grams|mls|units) com ±10% tolerância.
 * Retorna `{ok, delta}`:
 *   - ok=true + delta=N → bateu (|delta|<=10%)
 *   - ok=false + delta=N → não bateu (|delta|>10%)
 *   - ok=false + delta=null → impossível comparar (units diferentes · size
 *     ausente em um dos lados)
 */
export function sizeMatch(
  product: StrictMatchInput,
  offQty: string | null | undefined,
): { ok: boolean; delta: number | null } {
  const offSize = parseOffQuantity(offQty);
  const prodSize = productToSize(product.packageSize, product.packageUnit);
  if (!offSize) return { ok: false, delta: null };
  // Unit match: tem que ter a mesma categoria populated nos dois
  if (prodSize.grams != null && offSize.grams != null) {
    const delta =
      ((offSize.grams - prodSize.grams) / prodSize.grams) * 100;
    return { ok: Math.abs(delta) <= 10, delta };
  }
  if (prodSize.mls != null && offSize.mls != null) {
    const delta = ((offSize.mls - prodSize.mls) / prodSize.mls) * 100;
    return { ok: Math.abs(delta) <= 10, delta };
  }
  if (prodSize.units != null && offSize.units != null) {
    const delta =
      ((offSize.units - prodSize.units) / prodSize.units) * 100;
    return { ok: Math.abs(delta) <= 10, delta };
  }
  return { ok: false, delta: null };
}

/**
 * Brand match: product brand aparece como PALAVRA INTEIRA em algum
 * OFF brand CSV token (normalized). Case-insensitive. Null-safe.
 *
 * Sprint 277 AJUSTE 2 Reviewer (#282): substring `includes` produzia
 * false-positive em brand. Ex: product brand "Dia" (supermercado DIA)
 * includes-match em OFF "Diamante" (brand homônima diferente). Mesmo
 * bug que tokensMatch pré-AJUSTE 1. Fix: word-boundary regex
 * `\bproductBrand\b` contra cada OFF token. Exact equality continua
 * OK (strict igualdade normalizada).
 */
export function brandMatch(
  productBrand: string | null,
  offBrands: string | null | undefined,
): boolean {
  if (!productBrand || !offBrands) return false;
  const p = normalize(productBrand);
  if (!p) return false;
  // OFF brands pode ser CSV: "Hacendado,Mercadona". Normaliza cada token.
  const offTokens = offBrands
    .split(',')
    .map((b) => normalize(b))
    .filter((b) => b.length > 0);
  if (offTokens.length === 0) return false;
  const safe = p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`\\b${safe}\\b`);
  return offTokens.some((t) => t === p || re.test(t));
}

/**
 * Tokens match: TODOS os significativos do product.name devem aparecer
 * no OFF product name (normalized) **COMO PALAVRA INTEIRA**.
 *
 * Sprint 277 AJUSTE Reviewer (#282): substring `includes` produzia
 * false-positives com token curto. Match usa word-boundary regex
 * `\btoken\b` em string normalizada.
 *
 * Sprint 277 AJUSTE 2 Reviewer (#282): top-3 cortava qualificador no
 * fim. Ex:
 *   "Yogur natural Danone sin azucar" → top-3 = yogur, natural, danone.
 *   OFF "Yogur natural Danone CON azucar" (COM açúcar) bate mesmos 3.
 *   False-positive catastrófico (dado nutricional inverso).
 *   "Leche semidesnatada Pascual sin lactosa" → mesmo bug com lactose.
 * Fix: `topN` default = Infinity · exige TODOS tokens significativos.
 * Bias false-negative (perder match real) aceitável · false-positive
 * em dado de saúde inaceitável.
 *
 * Sprint 277 AJUSTE 3 Reviewer (#282): qualificador só no OFF produzia
 * false-positive residual pós AJUSTE 2. TODOS tokens produto estarem no OFF
 * NÃO basta — OFF pode ter tokens extras que invertem o perfil:
 *   "Leche semi" (produto) vs OFF "Leche semi SIN LACTOSA" → all-in passa.
 *   "Pan" vs OFF "Pan INTEGRAL" · "Coca-Cola" vs OFF "Coca-Cola ZERO" idem.
 * Fix: checagem simétrica via SYMMETRIC_QUALIFIERS — qualifier em um lado
 * que falta no outro → reject.
 *
 * `name_es` prioridade · fallback `name`.
 */
export function tokensMatch(
  productName: string,
  offProduct: OffSearchProduct,
  topN: number = Infinity,
): boolean {
  const tokens = significantTokens(productName, topN);
  if (tokens.length === 0) return false;
  const normalizedProductName = normalize(productName);
  const offName = normalize(
    offProduct.product_name_es ?? offProduct.product_name ?? '',
  );
  if (!offName) return false;

  // AJUSTE 2: TODOS tokens significativos do produto aparecem no OFF
  // (word-boundary).
  const allIn = tokens.every((t) => {
    // Escape regex metachars no token (números+letras do normalize NÃO
    // introduzem metachars, mas defensive).
    const safe = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${safe}\\b`).test(offName);
  });
  if (!allIn) return false;

  // AJUSTE 3: checagem simétrica de qualificadores. Qualifier presente em
  // um nome mas ausente no outro → reject. Set-based lookup O(|QUAL|) com
  // tokens completos (não só top-N) nos dois lados.
  const productWords = new Set(
    normalizedProductName.split(' ').filter((w) => w.length >= 3),
  );
  const offWords = new Set(offName.split(' ').filter((w) => w.length >= 3));
  for (const q of SYMMETRIC_QUALIFIERS) {
    if (productWords.has(q) !== offWords.has(q)) return false;
  }
  return true;
}

/**
 * STRICT match: percorre OFF search results, retorna primeiro produto que
 * passa TODOS os 3 critérios. Retorna null se nenhum passar.
 */
export function pickStrictMatch(
  input: StrictMatchInput,
  offProducts: OffSearchProduct[],
): StrictMatchResult | null {
  for (const off of offProducts) {
    const brand = brandMatch(input.brand, off.brands);
    const tokens = tokensMatch(input.name, off);
    const size = sizeMatch(input, off.quantity);
    if (brand && tokens && size.ok) {
      return {
        match: off,
        score: { brand, tokens, size: size.ok, sizeDelta: size.delta },
      };
    }
  }
  return null;
}
