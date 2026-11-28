/**
 * Sprint 245b (ADR 0047 · refina ADR 0046) — classifier refinado após
 * dry-run S245 marcar 41% de erro (23/56 grupos) vs limite Boss 5%.
 *
 * Principais correções:
 *   (1) Azeite: HEAD NOUN check — nome deve COMEÇAR com "aceite" (não
 *       "melva en aceite de oliva" / "atún en aceite de oliva" que caíam
 *       como aceite-oliva). Grau separado em typeKeys distintos
 *       (virgen-extra, virgen, oliva-refinado, oliva-suave, oliva-intenso).
 *       Aromatizados (trufa/ajo/guindilla/limón) FORA.
 *   (2) Água: "con gas"/"con sabor"/"vitaminada" separam typeKey OU
 *       saem fora. Sem size parseável → FORA. Nunca inferir size.
 *   (3) Leite: FORA bebida-lactea/batido/cabra/oveja/arroz/soja/coco/
 *       almendra/avena. Enriquecido (calcio/omega-3/proteinas/fibra/
 *       vitaminas) separa variante.
 *   (4) Ovos: chave composta classe (S/M/L/XL) + quantidade + cría
 *       (suelo/camperos/ecologicos/jaula).
 *   (5) Pão molde: variante OBRIGATÓRIA (blanco/integral/especial).
 *       Sem variante → FORA.
 *   (6) Size: use Product.packageSize + packageUnit como fonte autoritativa
 *       (`sizeFromDb`). Name parse só fallback quando DB vazio. Null → FORA.
 *
 * typeKey enum (piloto S245b expandido):
 *   leche-entera, leche-semi, leche-desnatada
 *   agua-mineral-plana  (gas/vitaminada/sabor fora)
 *   huevos  (chave inclui grade + cría no variantKey)
 *   aceite-oliva-ve     (virgen extra)
 *   aceite-oliva-virgen (virgen · sem extra)
 *   aceite-oliva-refinado (suave/intenso/refinado — grau único)
 *   pan-molde  (variante blanco|integral|especial obrigatória)
 */

import { extractVariants, sizeFromDb, parseSize, extractBrand } from './brand-normalize.mjs';

// ────────────────────────────────────────────────────────────
// Helper: lightweight normalize (SEM strip de genéricas) — mantém
// "con", "sin", "en", "de" pra os guards rodarem contra o nome real.
// ────────────────────────────────────────────────────────────

function lightNormalize(name) {
  if (!name) return '';
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[.,;:!?/\\()\[\]"'`’_®™]/g, ' ')
    .replace(/-+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Remove brand do nome normalizado leve pra os head-noun checks baterem
 * sem a interferência da marca (ex: "La masía" tem "aceite" no nome
 * da marca? Não neste caso, mas defesa).
 */
function stripBrandLight(norm, brand) {
  if (!brand) return norm;
  const escaped = brand
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/[-\s]+/g, '[-\\s]+');
  return norm.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// ────────────────────────────────────────────────────────────
// Classifiers por categoria — cada um retorna typeKey OU null.
// Head-noun check: nome deve COMEÇAR com o head noun pra evitar
// false positives tipo "melva EN aceite de oliva".
// ────────────────────────────────────────────────────────────

const ACEITE_AROMATIZADO_OUT = /\b(trufa|ajo|guindilla|limon|romero|albahaca|aromatizad[oa]|infusionad)\b/;

function classifyAceite(norm) {
  // Head noun: name DEVE começar com "aceite".
  if (!/^aceite\b/.test(norm)) return null;
  // Deve conter "oliva" (fora: aceite girasol, aceite semilla, aceite soja etc).
  if (!/\boliva\b/.test(norm)) return null;
  // Aromatizados FORA.
  if (ACEITE_AROMATIZADO_OUT.test(norm)) return null;
  // Grau — ordem importa (virgen extra antes de virgen).
  if (/\bvirgen\s+extra\b/.test(norm)) return 'aceite-oliva-ve';
  if (/\bvirgen\b/.test(norm)) return 'aceite-oliva-virgen';
  // Suave/intenso/refinado = mesmo typeKey "refinado" (grau único · variant
  // key fica em variantKey pra distinguir dentro).
  if (/\b(suave|intenso|refinado)\b/.test(norm)) return 'aceite-oliva-refinado';
  return null;
}

// Sprint 245c (Boss bug 1): água só agrupa quando é ÁGUA MINERAL / MANANTIAL
// potável para consumo. Expandiu OUT com casos observados no dry-run b:
// colonia/oxigenada/micelar/destilada/fuerte/plancha/coco/tónica/perfumada/
// desinfectante/antiséptico. Aceita sufixo flexional [ao] feminino/masculino.
const AGUA_OUT = /\b(gas|gasificad[ao]?|vitaminad[ao]?|alcalin[ao]?|infusionad[ao]?|aromatizad[ao]?|carbonat[ao]?|sabor|colonia|oxigenad[ao]?|micelar|destilad[ao]?|fuerte|plancha|coco|tonica|perfumad[ao]?|desinfectant[eo]?|antiseptico|limpiahogar)\b/;

const AGUA_REQUIRED = /\b(mineral|manantial)\b/;

function classifyAgua(norm) {
  // Head noun check — "agua" no começo.
  if (!/^agua\b/.test(norm)) return null;
  // Excluir qualquer variação não-plana ou não-potável.
  if (AGUA_OUT.test(norm)) return null;
  // Boss rule 1 S245c: exige "mineral" OR "manantial" — sem isso, produto
  // é ambíguo (colonia/cosmético/industrial) e sai do piloto.
  if (!AGUA_REQUIRED.test(norm)) return null;
  return 'agua-mineral-plana';
}

const LECHE_OUT = /\b(bebida|batido|cabra|oveja|arroz|soja|coco|almendra|avena|espelta|cereales|chocolate|vainilla|fresa|cafe)\b/;

function classifyLeche(norm) {
  // Head noun check — "leche" no começo.
  if (!/^leche\b/.test(norm)) return null;
  // Excluir bebidas láctea, batidos, leites não vacunos, saborizados.
  if (LECHE_OUT.test(norm)) return null;
  if (/\bentera\b/.test(norm)) return 'leche-entera';
  if (/\b(semidesnatada|semi)\b/.test(norm)) return 'leche-semi';
  if (/\b(desnatada|sin\s+lactosa)\b/.test(norm)) return 'leche-desnatada';
  return null;
}

// Sprint 245d (Boss 2026-11-28 diagnose): Eroski/Hobea usam singular "Huevo"
// no nome · Mercadona + Dia usam plural "Huevos" · classifier aceitava só
// plural → todos ovos Eroski caíam fora do piloto (RC2).
const HUEVOS_HEAD = /^huevo(s)?\b/;
// Processados/novelty (cocido · hilado · revuelto · pasteurizad · chocolate)
// são produtos distintos (preços-unidade incomparáveis com ovo fresco).
// "cocido" apanha "Huevo cocido EROSKI" + "Huevos cocidos" Mercadona (RC extra).
const HUEVOS_OUT = /\b(codorniz|pato|chocolate|cocid[oa]s?|hilad[oa]s?|revuelt[oa]s?|pasteurizad[oa]s?|liofilizad[oa]s?|batid[oa]s?|caserio|caseri[oa]s?)\b/;

function classifyHuevos(norm) {
  if (!HUEVOS_HEAD.test(norm)) return null;
  if (HUEVOS_OUT.test(norm)) return null;
  return 'huevos';
}

const PAN_VARIANT_REQUIRED = /\b(blanco|integral|cereales|espelta|avena|maiz|proteinas|centeno|espigas|multicereal)\b/;

function classifyPan(norm) {
  // Head noun check — "pan" no começo + requer "molde" explícito.
  if (!/^pan\b/.test(norm)) return null;
  if (!/\bmolde\b/.test(norm)) return null;
  // Tostadas/rallado/precocido FORA.
  if (/\b(tostadas|rallado|precocido|fresco|hamburguesa|hot\s+dog|perrito)\b/.test(norm)) return null;
  // Variante obrigatória — sem blanco/integral/especial, fora do piloto.
  if (!PAN_VARIANT_REQUIRED.test(norm)) return null;
  return 'pan-molde';
}

// ────────────────────────────────────────────────────────────
// Public API
// ────────────────────────────────────────────────────────────

/**
 * Mapeia produto → typeKey piloto, ou null se fora das 5 categorias.
 * Roda sobre nome original (post-brand-strip + accent-strip + lowercase),
 * preservando "sin", "con", "de", "en" — os classifiers dependem desses
 * tokens pra discriminar (ex: "con gas" fora, "en aceite" head-noun fail).
 */
export function classifyTypeKey(name, brand = null) {
  if (!name) return null;
  const effBrand = brand ?? extractBrand(name);
  const norm = stripBrandLight(lightNormalize(name), effBrand);
  return (
    classifyLeche(norm) ??
    classifyAgua(norm) ??
    classifyHuevos(norm) ??
    classifyAceite(norm) ??
    classifyPan(norm)
  );
}

/**
 * Size canonical — Sprint 245b (rule 6 Boss): usa `Product.packageSize` +
 * `packageUnit` como fonte autoritativa (sizeFromDb). Nome só fallback
 * quando DB vazio. Null → caller descarta produto do piloto.
 */
export function canonicalSize(name, packageSize, packageUnit) {
  const fromDb = sizeFromDb(packageSize, packageUnit);
  if (fromDb) return fromDb;
  return parseSize(name);
}

/**
 * Canonical string do tamanho pra agrupamento.
 */
export function sizeCanon(size) {
  if (!size) return '';
  const pack = size.pack > 1 ? `×${size.pack}` : '';
  return `${size.value}${size.unit}${pack}`;
}

/**
 * Variant key — Sprint 245c: patterns agora SCOPED por typeKey pra evitar
 * leaks (bug Boss 2: `huevo_l` matchava `1 L` em leche/agua/aceite via
 * regex `(?:^|\s)l(?:\s|,|$)`). Cada bloco só roda quando o typeKey casa
 * família correspondente.
 *
 * `enriq_proteinas` cobre ambos `proteínas` (com acento) e `protein`
 * (English; "dinamic protein" em leche Pascual) — bug Boss 5.
 */
const LECHE_VARIANT_PATTERNS = {
  enriq_calcio: /\bcalcio\b/i,
  enriq_omega: /\bomega(\s*-?\s*3)?\b/i,
  enriq_proteinas: /\bprote[ií]nas?\b|\bprotein\b/i,
  enriq_fibra: /\bfibra\b/i,
  enriq_vitaminas: /\bvitaminas?\b/i,
};

// Sprint 245d-b (Boss VETO 2026-11-28 dry-run d · 3/7 grupos ovos misturaram
// quantidade = 5.8% erro vs 5% limite). Mudanças:
//  (1) Qty OBRIGATÓRIA na chave de huevos — name OR packageSize/UNIT fallback.
//      Sem qty em nenhuma fonte = FORA. Exclui o grupo [huevo_l] misturando
//      Hacendado 12 / Dia 18 / EUSKALOVO 120, e similares em [huevo_m] / [huevo_camperos].
//  (2) Qty > 30 = caixa atacado (10 docenas / 120 un / 180 un) = FORA do piloto.
//  (3) Mixed-grade `M/L` e `L/XL` ganham CLASSE PRÓPRIA (huevo_ml, huevo_lxl)
//      e nunca mais caem em L ou M — regra criada do nit do Reviewer S245d.
//
// Cría/ecologicos continuam no loop Object.entries abaixo; grade + qty são
// resolvidos pelos helpers huevoGrade() + huevoQty() em variantCanon.
const HUEVO_VARIANT_PATTERNS = {
  huevo_camperos: /\bcamperos?\b/i,
  huevo_ecologicos: /\becologico/i,
  huevo_suelo: /\bsuelo\b/i,
  huevo_jaula: /\bjaula\b/i,
};

// Threshold atacado: retail Spain observed max = 30 (uma caixa standard).
// Qty > 30 → caixa wholesale ("10 docenas" / "120 un" / "180 un") — não
// comparável com retail por preço-unidade.
const HUEVO_QTY_WHOLESALE_THRESHOLD = 30;

// Sprint 245d-b: priority array com MIXED grades ANTES das pure grades.
// First match wins → "L/XL" vira huevo_lxl mesmo contendo XL+L substring;
// "M/L" vira huevo_ml. Pures só pegam se não há slash. Tolerância:
//   - "M/L", "L/XL", "M / L"
//   - "medianos/grandes" (DIA), "grandes/extragrandes" (DIA)
//   - Também cobre forma plural "medianos/grandes" com vírgula/espaço solto.
const HUEVO_GRADE_PRIORITY = [
  ['huevo_lxl', /\bl\s*\/\s*xl\b|\bgrandes?\s*\/\s*extragrandes?\b|\bextragrandes?\s*l\s*\/\s*xl\b/i],
  ['huevo_ml',  /\bm\s*\/\s*l\b|\bmedianos?\s*\/\s*grandes?\b/i],
  ['huevo_xl',  /\bxl\b|\bsuper\s+grandes?\b|\bextragrandes?\b/i],
  ['huevo_l',   /(?:^|[\s,])l(?=[\s,/]|$)|\bgrande(?!s)\b|\bgrandes\b/i],
  ['huevo_m',   /(?:^|[\s,])m(?=[\s,/]|$)|\bmedianos?\b/i],
  ['huevo_s',   /(?:^|[\s,])s(?=[\s,/]|$)|\bpequen[oa]s?\b/i],
];

function huevoGrade(name) {
  if (!name) return null;
  const norm = name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
  for (const [token, re] of HUEVO_GRADE_PRIORITY) {
    if (re.test(norm)) return token;
  }
  return null;
}

/**
 * Sprint 245d-b: resolve quantidade de ovos.
 *   1. Nome: `\d+\s*(?:un|uds?|unidades?)`; "docena" = 12; "media docena" = 6;
 *      "N docenas" plural = N*12 (box atacado — típicamente > 30).
 *   2. Fallback DB: `packageUnit === 'UNIT'` + `packageSize` numérico.
 *   3. Sem nome e sem DB → null (caller descarta produto do piloto).
 *
 * Retorno: inteiro ou null. `null` sinaliza qty ausente. Caller aplica
 * threshold wholesale (ver HUEVO_QTY_WHOLESALE_THRESHOLD).
 */
export function huevoQty(name, packageSize = null, packageUnit = null) {
  if (name && typeof name === 'string') {
    const norm = name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '');
    if (/\bmedia\s+docena\b/.test(norm)) return 6;
    const mPlural = norm.match(/\b(\d+)\s+docenas\b/);
    if (mPlural) {
      const n = parseInt(mPlural[1], 10);
      if (Number.isFinite(n) && n > 0) return n * 12;
    }
    const mSingle = norm.match(/\b(\d+)\s+docena\b/);
    if (mSingle) {
      const n = parseInt(mSingle[1], 10);
      if (Number.isFinite(n) && n > 0) return n * 12;
    }
    if (/\bdocena\b/.test(norm)) return 12;
    // "un" / "uds" / "unid" / "unidad" / "unidades" (Spain) + "ud." (abrev).
    const mUn = norm.match(/\b(\d+)\s*(?:un|uds?|unid|unidad|unidades?)\b/);
    if (mUn) {
      const n = parseInt(mUn[1], 10);
      if (Number.isFinite(n) && n > 0) return n;
    }
  }
  if (packageUnit && String(packageUnit).toUpperCase() === 'UNIT' && packageSize != null) {
    const v = typeof packageSize === 'string' ? parseFloat(packageSize) : Number(packageSize);
    if (Number.isFinite(v) && v >= 1) return Math.round(v);
  }
  return null;
}

/**
 * Sprint 245d-b: retorna `true` se o produto é wholesale (acima do
 * threshold de retail) OU se a qty não pôde ser resolvida de nenhuma fonte
 * — em ambos os casos o caller deve descartar.
 */
export function huevoQtyRetailOrNull(name, packageSize = null, packageUnit = null) {
  const q = huevoQty(name, packageSize, packageUnit);
  if (q == null) return null;
  if (q > HUEVO_QTY_WHOLESALE_THRESHOLD) return null;
  return q;
}

const PAN_VARIANT_PATTERNS = {
  pan_blanco: /\bblanco\b/i,
  pan_integral: /\bintegral\b/i,
  pan_cereales: /\b(?:cereales|multicereal|centeno|espelta|avena|maiz|espigas)\b/i,
  pan_proteinas: /\bprote[ií]nas?\b/i,
};

const ACEITE_VARIANT_PATTERNS = {
  aceite_suave: /\bsuave\b/i,
  aceite_intenso: /\bintenso\b/i,
};

function variantPatternsFor(typeKey) {
  if (!typeKey) return null;
  if (typeKey.startsWith('leche-')) return LECHE_VARIANT_PATTERNS;
  if (typeKey === 'huevos') return HUEVO_VARIANT_PATTERNS;
  if (typeKey === 'pan-molde') return PAN_VARIANT_PATTERNS;
  if (typeKey.startsWith('aceite-')) return ACEITE_VARIANT_PATTERNS;
  return null;
}

export function variantCanon(name, typeKey = null, packageSize = null, packageUnit = null) {
  const tokens = new Set();
  // Tokens genéricos S235 (zero/golden/horno/men/mujer/etc.) sempre aplicam.
  for (const t of extractVariants(name)) tokens.add(t);
  // Tokens S245c piloto-específicos — SÓ do typeKey correspondente.
  const patterns = variantPatternsFor(typeKey);
  if (name && patterns) {
    for (const [key, re] of Object.entries(patterns)) {
      if (re.test(name)) tokens.add(key);
    }
  }
  // Sprint 245d: huevos grade escolhe UM token por priority.
  // Sprint 245d-b: também insere huevo_qty_${N} (name OR DB fallback);
  // ausência de qty / wholesale é tratada no caller (match-equivalent) que
  // dropa o produto antes de bucketizar.
  if (name && typeKey === 'huevos') {
    const grade = huevoGrade(name);
    if (grade) tokens.add(grade);
    const qty = huevoQtyRetailOrNull(name, packageSize, packageUnit);
    if (qty != null) tokens.add(`huevo_qty_${qty}`);
  }
  return [...tokens].sort().join(',');
}

/**
 * Chave composta de agrupamento: typeKey + sizeCanon + variantCanon.
 * Sprint 245c: variantCanon agora recebe typeKey pra scoped patterns.
 * Sprint 245d-b: aceita packageSize/packageUnit opcionais pra huevos qty
 * (name OR DB fallback na chave).
 */
export function equivalentGroupKey(typeKey, size, name, packageSize = null, packageUnit = null) {
  return `${typeKey}|${sizeCanon(size)}|${variantCanon(name, typeKey, packageSize, packageUnit)}`;
}
