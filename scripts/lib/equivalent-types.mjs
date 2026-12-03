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
// Sprint 249 (ADR 0052) — expand piloto equivalente +5 cats:
// arroz / pasta / azucar / yogur_natural / tomate_frito.
// Padrão idêntico S245b/S245c: head-noun estrito · variante OBRIGATÓRIA
// (sem ela FORA) · guards OUT explícitos para o ruído observado no
// diagnose S249 (scripts/diagnose-s249-cats.mjs 2026-11-28 prod).
// ────────────────────────────────────────────────────────────

// Arroz — observed prod: basmati / bomba / integral / largo / redondo /
// vaporizado / risotto. Boss spec cobre basmati/integral/jasmine/bomba/
// largo; expandido pra redondo/vaporizado/risotto porque todos aparecem
// em 2+ supers e descartá-los sacrifica cross-super coverage sem ganho.
// FORA: pratos prontos, pré-cozido, ultracongelado, arroz con leche, ovos de
// arroz (dulce), "con verduras"/"marisco"/"pescado"/"microondas"/"negro"/etc.
const ARROZ_VARIANT_REQUIRED = /\b(basmati|bomba|integral|largo|redondo|vaporizado|risotto|jasmine|jazmin)\b/;
const ARROZ_OUT =
  /\b(cocido|con\s+leche|con\s+verduras|marisco|pescado|microondas|negro|marinera|tres\s+delicias|ultracongelad[oa]|setas|secreto|chili|infantil|salteado)\b/;

function classifyArroz(norm) {
  if (!/^arroz\b/.test(norm)) return null;
  if (ARROZ_OUT.test(norm)) return null;
  if (!ARROZ_VARIANT_REQUIRED.test(norm)) return null;
  return 'arroz';
}

// Pasta — "pasta" é namespace enorme em prod (109 produtos, 27 são
// dentifrício, +alguns pastas de almendra/sésamo/tahini e produtos de
// limpeza "piedra blanca"). Head-noun aceita tipos italianos + "pasta"
// prefixo. Guards OUT crucíais: "de dientes" (dentifrício), frutos secos
// (almendra/sésamo/tahini), limpeza, pratos prontos (carbonara/boloñesa/
// con pollo/al huevo/con setas/mac & cheese), fresco/ultracongelado.
// Boss variante OBRIGATÓRIA: integral / sin-gluten / tipo (espaguetis/
// macarrones/fideos/tallarines/penne/fusilli).
const PASTA_HEAD =
  /^(pasta|espagueti|espaguetis|spaghetti|macarron|macarrones|fideos?|tallarin|tallarines|penne|fusilli|rigatoni)\b/;
const PASTA_VARIANT_REQUIRED =
  /\b(integral(es)?|sin\s+gluten|espagueti|espaguetis|spaghetti|macarron|macarrones|fideos?|tallarin|tallarines|penne|fusilli|rigatoni)\b/;
const PASTA_OUT =
  /\b(dientes|dental|almendra|sesamo|tahini|piedra|multiusos|paste\s+scrub|scrub|limpiahogar|carbonara|bolo[nñ]esa|con\s+pollo|al\s+huevo|con\s+setas|mac\s*&\s*cheese|fresca|frescas|ultracongelad[oa]s?|infantil|yakisoba|yatekomo|ramen|sabor\s+pollo|sabor\s+picante|sabor\s+soja|instant[aá]ne[oa]s?|chocolate|estrellas|tiburones|bavette|oriental(?:es)?|vermicelli|fideos?\s+de\s+arroz)\b/;

function classifyPasta(norm) {
  if (!PASTA_HEAD.test(norm)) return null;
  if (PASTA_OUT.test(norm)) return null;
  if (!PASTA_VARIANT_REQUIRED.test(norm)) return null;
  return 'pasta';
}

// Azucar — Boss variante OBRIGATÓRIA: blanca / morena / glass / stevia.
// Observed prod: "blanco" (12 · 10 cross-super potential), "moreno" (7),
// "glacé"/"glas" (2+1), "amarillo" (1 Sidul · raro), "vainillado" (1 aromat).
// Head aceita com e sem acento. Guards OUT: amarillo (produto diferente),
// vainillado (aromatizado), "en sobres"/"en terrones" (formatos específicos
// não comparáveis por preço-unidade com refinado solto).
const AZUCAR_HEAD = /^az[uú]car\b/;
const AZUCAR_VARIANT_REQUIRED = /\b(blanco|blanca|moreno|morena|glas|glac[eé]|glass|stevia)\b/;
const AZUCAR_OUT = /\b(amarillo|vainillado|vainillada|en\s+sobres|en\s+terrones|infantil|aromatizad)\b/;

function classifyAzucar(norm) {
  if (!AZUCAR_HEAD.test(norm)) return null;
  if (AZUCAR_OUT.test(norm)) return null;
  if (!AZUCAR_VARIANT_REQUIRED.test(norm)) return null;
  return 'azucar';
}

// Yogur natural — Boss spec EXPLÍCITO: FORA sabores. Boss variante
// OBRIGATÓRIA entre: sin-azúcar / desnatado / griego. Observed prod tem
// massa gigante de sabores + "yogomix" + líquido-bebível + vegetal (soja/
// almendra/avena) + "con frutas"/"con stracciatella"/"con fresa". Pelo
// menos "natural" deve estar no nome, e qualquer sabor → FORA.
const YOGUR_HEAD = /^yogur(t)?\b/;
// Sprint 251 (nit #3 Reviewer S249): VARIANT_REQUIRED simplificada — remove
// `ligero|ligera|0% mg` porque sozinhos não qualificam como "natural plain"
// (são reduction marker). "Yogur ligero Hacendado" FORA; "Yogur natural
// ligero" dentro (natural match). Elimina 2ª validação redundante que
// repetia o subset.
const YOGUR_VARIANT_REQUIRED =
  /\b(natural|griego|griega|desnatado|desnatada|sin\s+az[uú]car|0%\s+az[uú]cares?)\b/;
// Sprint 251 (nit #1 Reviewer S249): dedup `coco` e `smarties` (apareciam 2x
// cada). Ordem preservada; comportamento regex idêntico (ambas as ocorrências
// casavam a mesma palavra).
const YOGUR_OUT =
  /\b(fresa|lim[oó]n|lima|mang[oa]|frutas?|fruto|frutas?\s+silvestres|melocot[oó]n|pi[nñ]a|coco|vainilla|chocolate|kit\s*kat|smarties|stracciatella|cereza|granola|galleta|pl[aá]tano|dulce\s+de\s+leche|carbonara|maracuya|sabor|yogomix|bolitas|disquitos|disco|smoothie|canela|manzana|yogurcito|l[ií]quid[oa]|bebible|bebida|soja|almendra|avena|arroz|infantil|trozos|dulce|crujiente|cereales|frutos\s+rojos|caramelo|ver[sá]ti[cl]e)\b/;

function classifyYogurNatural(norm) {
  if (!YOGUR_HEAD.test(norm)) return null;
  if (YOGUR_OUT.test(norm)) return null;
  if (!YOGUR_VARIANT_REQUIRED.test(norm)) return null;
  return 'yogur_natural';
}

// Tomate frito — Boss variante: clásico / con-cebolla / sin-azúcar / casero.
// Nome DEVE conter "frito" explícito (sem, FORA — "tomate pera" fruto fresco,
// "tomate doble concentrado" pasta concentrada, "tomate entero pelado"
// conserva, "tomate para untar" etc).
const TOMATE_HEAD = /^tomate\b/;
const TOMATE_FRITO_REQUIRED = /\bfrito\b/;
// Variante OBRIGATÓRIA: Boss listou 4. Clásico é default quando nenhum
// adjetivo adicional (nome="Tomate frito <brand>"). Pra garantir variante
// explícita, aceitamos a presença de "frito" como já suficiente pra classe
// (default clásico) + modifiers opcionais no variantKey.
// Sprint 251 (nit #2 Reviewer S249): tokens `tarrina | caja | bandeja`
// REMOVIDOS do guard. Eram sobre-amplos — dropariam "Tomate frito
// Hacendado bandeja 350g" (produto legítimo). Como `TOMATE_FRITO_REQUIRED`
// já exige "frito" no nome antes de aplicar o OUT, qualquer produto que
// chega aqui JÁ é frito; formato de embalagem não deve discriminar.
// Fruto fresco continua coberto via cherry/canario/pera/rama/ensalada/
// monterosa/chocmato/astazulo/país vasco/euskal/eusko/gaubea/bárbaro/
// maravilla/mini/granel/entero pelado + concentrado/triturado/rallado/
// untar (conservas distintas).
const TOMATE_OUT =
  /\b(cherry|canario|pera|rama|ensalada|monterosa|chocmato|astazulo|pa[ií]s\s+vasco|euskal|eusko|gaubea|barbaro|b[aá]rbaro|maravilla|mini|granel|concentrado|triturado|rallado|entero\s+pelado|untar|microondas|infantil|pelad[oa]s?|al\s+peso|malla|picoteo)\b/;

function classifyTomateFrito(norm) {
  if (!TOMATE_HEAD.test(norm)) return null;
  if (!TOMATE_FRITO_REQUIRED.test(norm)) return null;
  if (TOMATE_OUT.test(norm)) return null;
  return 'tomate_frito';
}

// ────────────────────────────────────────────────────────────
// Sprint 260 (ADR 0064) · atún em conserva piloto novo.
// Discriminantes typeKey: líquido (aceite oliva | aceite girasol |
// vegetal | natural | escabeche). Ventresca/anchoa/sardina FORA
// (categorias próprias). Pate/crema de atún FORA (format).
// ────────────────────────────────────────────────────────────
const ATUN_HEAD = /^at[uú]n\b/;
const ATUN_OUT =
  /\b(ventresca|anchoa|sardina|caballa|bonito\s+del\s+norte|pat[eé]|crema\s+de\s+at[uú]n|salm[oó]n|melva|ahumado|marinad[oa])\b/;
// Chave de líquido obrigatória.
const ATUN_ACEITE_OLIVA = /\b(aceite\s+de\s+oliva|aceite\s+oliva)\b/;
const ATUN_ACEITE_GIRASOL = /\baceite\s+(de\s+)?girasol\b/;
const ATUN_ACEITE_VEGETAL = /\baceite\s+vegetal\b/;
const ATUN_NATURAL = /\b(al\s+natural|natural)\b/;
const ATUN_ESCABECHE = /\bescabeche\b/;

function classifyAtun(norm) {
  if (!ATUN_HEAD.test(norm)) return null;
  if (ATUN_OUT.test(norm)) return null;
  // Sprint 260 Boss rule: líquido obrigatório. Sem descriminante →
  // ambíguo → FORA.
  if (ATUN_ACEITE_OLIVA.test(norm)) return 'atun_aceite_oliva';
  if (ATUN_ACEITE_GIRASOL.test(norm)) return 'atun_aceite_girasol';
  if (ATUN_ACEITE_VEGETAL.test(norm)) return 'atun_aceite_vegetal';
  if (ATUN_ESCABECHE.test(norm)) return 'atun_escabeche';
  if (ATUN_NATURAL.test(norm)) return 'atun_natural';
  return null;
}

// ────────────────────────────────────────────────────────────
// Sprint 260 (ADR 0064) · café piloto novo.
// typeKeys discriminam formato (molido/grano/capsulas/soluble)
// porque preparo é diferente. Descafeinado/torrefacto/natural/mezcla
// são variantes DENTRO do typeKey (axis separado).
// ────────────────────────────────────────────────────────────
const CAFE_HEAD = /^caf[eé]\b/;
const CAFE_OUT =
  /\b(aromatiz|saboriza|con\s+(leche|chocolate|vainilla|caramelo)|achicoria|cebada|ma[ií]z\s+tostado|cereales?)\b/;
const CAFE_CAPSULAS = /\b(c[aá]psul|monodosis|dolce\s+gusto|nespresso|tassimo|senseo|pads?)\b/;
const CAFE_GRANO = /\b(grano|granos|en\s+grano)\b/;
const CAFE_SOLUBLE = /\b(soluble|instantaneo|instant[aá]neo|liofilizado)\b/;
const CAFE_MOLIDO = /\b(molido|molienda|filtro|espresso)\b/;

function classifyCafe(norm) {
  if (!CAFE_HEAD.test(norm)) return null;
  if (CAFE_OUT.test(norm)) return null;
  // Order matters: cápsulas e grão discriminam antes (não
  // confundir com solúvel/molido textual).
  if (CAFE_CAPSULAS.test(norm)) return 'cafe_capsulas';
  if (CAFE_GRANO.test(norm)) return 'cafe_grano';
  if (CAFE_SOLUBLE.test(norm)) return 'cafe_soluble';
  if (CAFE_MOLIDO.test(norm)) return 'cafe_molido';
  // Café sem descrição explícita → ambíguo (pode ser molido
  // default). FORA pra não contaminar.
  return null;
}

// ────────────────────────────────────────────────────────────
// Sprint 260b (ADR 0065) · queso lonchas/fatiado piloto novo.
// typeKey discrimina queijo (tipo+formato). Lonchas / sándwich /
// loncheado dão fatias. FORA: queso rallado, queso de cabra fresco,
// queso crema (categoria diferente), parmesano em cunha.
// ────────────────────────────────────────────────────────────
const QUESO_HEAD = /^queso\b/;
const QUESO_OUT =
  /\b(rallad[oa]|crema|untar|azul|cabrales|fresco|burgos|cottage|fundido\s+para\s+cocinar|parmesano\s+cu[ñn]a|roquefort|cu[ñn]a|tarrina|bola|triang)\b/;
const QUESO_LONCHAS = /\b(lonchas?|loncheado|sandwich|san\s*wich|rebanadas?)\b/;

function classifyQuesoLonchas(norm) {
  if (!QUESO_HEAD.test(norm)) return null;
  if (QUESO_OUT.test(norm)) return null;
  if (!QUESO_LONCHAS.test(norm)) return null;
  return 'queso_lonchas';
}

// ────────────────────────────────────────────────────────────
// Sprint 260b (ADR 0065) · pollo piloto novo.
// typeKeys discriminam corte (pechuga/muslos/contra/entero/alitas).
// FORA: pollo preparado/empanado/relleno/marinado (ready-to-cook) ·
// pollo asado (prato pronto · deli).
// ────────────────────────────────────────────────────────────
const POLLO_HEAD = /^pollo\b/;
const POLLO_OUT =
  /\b(empanad[oa]|relleno|marinad[oa]|asad[oa]|frit[oa]|preparad[oa]|nugget|san\s?jacobo|san\s?\w+\b(?=.*queso)|hamburgues|flamenquin|r[oö]sti|crispy|strips|tempura)\b/;
const POLLO_PECHUGA = /\b(pechuga|pechugas|filetes?\s+de\s+pechuga)\b/;
const POLLO_MUSLOS = /\b(muslos?|contramuslos?)\b/;
const POLLO_ENTERO = /\b(entero|canal)\b/;
const POLLO_ALITAS = /\b(alitas?|alas)\b/;

function classifyPollo(norm) {
  if (!POLLO_HEAD.test(norm)) return null;
  if (POLLO_OUT.test(norm)) return null;
  if (POLLO_PECHUGA.test(norm)) return 'pollo_pechuga';
  if (POLLO_MUSLOS.test(norm)) return 'pollo_muslos';
  if (POLLO_ALITAS.test(norm)) return 'pollo_alitas';
  if (POLLO_ENTERO.test(norm)) return 'pollo_entero';
  return null;
}

// ────────────────────────────────────────────────────────────
// Sprint 260b (ADR 0065) · papel higiénico piloto novo.
// typeKey único · variants capas (2/3/4-capa).
// FORA: papel cocina, servilletas, pañuelos.
// ────────────────────────────────────────────────────────────
const PAPEL_HEAD = /^papel\b/;
const PAPEL_HIG_REQUIRED = /\bhigi[eé]nico\b/;
const PAPEL_OUT =
  /\b(cocina|servilletas?|pa[ñn]uelos?|absorbente|desenrollable)\b/;

function classifyPapelHigienico(norm) {
  if (!PAPEL_HEAD.test(norm)) return null;
  if (!PAPEL_HIG_REQUIRED.test(norm)) return null;
  if (PAPEL_OUT.test(norm)) return null;
  return 'papel_higienico';
}

// ────────────────────────────────────────────────────────────
// Sprint 260b (ADR 0065) · verduras congeladas piloto novo.
// typeKeys por verdura (guisante/judia/espinaca/menestra/brocoli).
// Head noun varia (guisantes/judías/etc.) + REQUIRED "congelad".
// ────────────────────────────────────────────────────────────
const VERDURA_CONGELADA = /\bcongelad[oa]s?\b/;
const VERDURA_PATTERNS = {
  verdura_guisantes: /\bguisantes?\b/,
  verdura_judias: /\bjud[ií]as?\b/,
  verdura_espinacas: /\bespinacas?\b/,
  verdura_menestra: /\bmenestra\b/,
  verdura_brocoli: /\bbr[oó]coli\b/,
  verdura_coliflor: /\bcoliflor\b/,
  verdura_pimiento: /\bpimientos?\b/,
};

function classifyVerdurasCongeladas(norm) {
  if (!VERDURA_CONGELADA.test(norm)) return null;
  for (const [key, re] of Object.entries(VERDURA_PATTERNS)) {
    if (re.test(norm)) return key;
  }
  return null;
}

// ────────────────────────────────────────────────────────────
// Sprint 260b (ADR 0065) · detergente piloto novo.
// typeKeys discriminam uso (ropa/lavavajillas/suelos).
// ────────────────────────────────────────────────────────────
const DETERGENTE_HEAD = /^detergente\b/;
const DETERGENTE_LAVAVAJILLAS = /\b(lavavajillas|vajilla)\b/;
const DETERGENTE_SUELOS = /\b(suelos?|limpiador\s+(de\s+)?suelos?)\b/;
const DETERGENTE_ROPA = /\b(ropa|lavadora|lavado|textil|prendas)\b/;

function classifyDetergente(norm) {
  if (!DETERGENTE_HEAD.test(norm)) return null;
  if (DETERGENTE_LAVAVAJILLAS.test(norm)) return 'detergente_lavavajillas';
  if (DETERGENTE_SUELOS.test(norm)) return 'detergente_suelos';
  if (DETERGENTE_ROPA.test(norm)) return 'detergente_ropa';
  // detergente sem contexto → provavelmente ropa default
  // mas ambíguo → FORA.
  return null;
}

// ────────────────────────────────────────────────────────────
// Sprint 264 (ADR 0074) — expand piloto equivalente +6 cats pra
// bater meta Boss ≥5% multi-mercado (2.8% → ≥5%).
// Cats: harina / salchichas / yogur_bebible / galletas / cerveza /
// vino_tinto. Head-noun strict + variant obrigatória (onde cat é
// fragmentada, como galletas) + guards OUT pro ruído observado.
// ────────────────────────────────────────────────────────────

// Harina — Boss variantes: trigo/integral/maiz/espelta/avena/centeno/
// garbanzo/arroz/almendra/reposteria/fuerza/sin_gluten. OUT: harina
// preparada/mezcla para rebozar (produtos compostos · não puros).
const HARINA_HEAD = /^harina\b/;
// Sprint 264c (Boss fix 3): "Fritos/frituras" singular ou especial.
// Froiz tem "Harina Fritos" sem "especial" — aceita bare OR com especial.
const HARINA_VARIANT_REQUIRED =
  /\b(trigo|integral|ma[ií]z|repost(er)?[ií]a|fuerza|sin\s+gluten|almendra|avena|centeno|espelta|garbanzo|arroz|semolosa|frituras?|fritos?)\b/;
const HARINA_OUT =
  /\b(preparad[oa]|mezcla\s+para|rebozar|tempura|bebida|lacteada|infantil|crujient[eo]|frita|frito|panificable|mix)\b/;

function classifyHarina(norm) {
  if (!HARINA_HEAD.test(norm)) return null;
  if (HARINA_OUT.test(norm)) return null;
  if (!HARINA_VARIANT_REQUIRED.test(norm)) return null;
  return 'harina';
}

// Salchichas — Sprint 264c (Boss fix 2): variante OBRIGATÓRIA
// (bockwurst/frankfurt/viena/bratwurst/vacuno/pavo/pollo/cerdo/ternera).
// Excluir "al peso" (deli granel não comparable unit-price), BIKAIN
// vacuno×bockwurst DIA mistura sem variant.
const SALCHICHA_HEAD = /^salchichas?\b/;
const SALCHICHA_VARIANT_REQUIRED =
  /\b(frankfurt|viena|bratwurst|bockwurst|vacuno|pavo|pollo|cerdo|ternera|queso|cocid[oa]s?|vegan[oa]|vegetal|veggie)\b/;
const SALCHICHA_OUT =
  /\b(en\s+salsa|guisad[oa]s?|guiso|pat[eé]|crema|infantil|al\s+ajillo|al\s+peso|granel|loncheado)\b/;

function classifySalchicha(norm) {
  if (!SALCHICHA_HEAD.test(norm)) return null;
  if (SALCHICHA_OUT.test(norm)) return null;
  if (!SALCHICHA_VARIANT_REQUIRED.test(norm)) return null;
  return 'salchichas';
}

// Yogur bebible — deve rodar ANTES de classifyYogurNatural (classifyYogurNatural
// aceita sabores no YOGUR_OUT); aqui `liquido|bebible|bebida` liberam sabor.
const YOGUR_BEBIBLE_HEAD = /^yogur(t)?\b/;
const YOGUR_BEBIBLE_REQUIRED = /\b(l[ií]quid[oa]|bebible|bebida)\b/;

function classifyYogurBebible(norm) {
  if (!YOGUR_BEBIBLE_HEAD.test(norm)) return null;
  if (!YOGUR_BEBIBLE_REQUIRED.test(norm)) return null;
  return 'yogur_bebible';
}

// Galletas — massively fragmented (438 prod). Variante OBRIGATÓRIA
// (maria/digestive/choco/avena/integral/sin_gluten/relleno/salado/
// mantequilla/caramelizadas/canela/principe/oreo/tostadas/tosta_rica).
// OUT: tartaleta/cheesecake/cono/cucurucho/pastel · produtos derivados.
const GALLETA_HEAD = /^galletas?\b/;
const GALLETA_VARIANT_REQUIRED =
  /\b(mar[ií]a|digestive|chocolate|avena|integral|sin\s+gluten|rellenas?|saladas?|mantequilla|caramelizadas?|canela|principe|pr[ií]ncipe|oreo|tostadas?|tosta\s+rica|belgas?|mini|infantil|cl[aá]sicas?)\b/;
const GALLETA_OUT =
  /\b(cheesecake|tarta|pastel|cono|cucurucho|cucharita|bomba|pan\s+de\s+galleta|cheese\s*cake)\b/;

function classifyGalleta(norm) {
  if (!GALLETA_HEAD.test(norm)) return null;
  if (GALLETA_OUT.test(norm)) return null;
  if (!GALLETA_VARIANT_REQUIRED.test(norm)) return null;
  return 'galletas';
}

// Cerveza — Sprint 264b (Boss VETO #265): strict lager/clásica/rubia mesmo
// formato exato. Excluir especial/radler/sin/tostada/trigo/reserva/sabor/
// IPA/negra. OUT massivamente expandido · OK se o produto não casa (meta
// precisão > recall em cerveza).
const CERVEZA_HEAD = /^cerveza\b/;
// Nota: lightNormalize strip `.`,`,` → "0,0%" vira "0 0" · match com e sem.
// Sprint 264c (Boss fix 4): expand OUT rosé/maestra/excepcional (edições
// especiais escapavam cerveza_rubia default).
const CERVEZA_OUT =
  /\b(sabor|aromatizad[oa]|michelada|con\s+lim[oó]n|kit|regalo|vaso|copa|accesorio|caja\s+regalo|artesan[oa]|sin\s+(alcohol|filtrar|gluten)|alcohol|0\s*0|0%|00%|tostada|trigo|negra|ipa|especial|reserva|radler|premium|roja|roja\s+amer|desperados|8\s*\.?\s*6|corona|voll\s+damm|cruzcampo|doble\s+malta|extra\s+1906|5\s+estrellas|shandy|ros[eé]|maestra|excepcional|edici[oó]n|limitada)\b/;

function classifyCerveza(norm) {
  if (!CERVEZA_HEAD.test(norm)) return null;
  if (CERVEZA_OUT.test(norm)) return null;
  return 'cerveza';
}

// Sprint 264b: vino_tinto REMOVIDO do piloto (Boss VETO).
// Marca/D.O. define produto, não commodity equivalente.
// Expansão vino_* mantida no VINO_TINTO_VARIANT_PATTERNS como dead code
// não referenciado — removida junto com pattern map dispatch.

// Zumo (juice) — Sprint 264b (Boss fix 5): sabor fruta OBRIGATÓRIO.
// Sem detecção de fruta no nome, não agrupa (grupos mistos tropical/
// mandarina/vitaminados detectados no dry-run Boss).
const ZUMO_HEAD = /^zumo\b/;
const ZUMO_OUT =
  /\b(n[eé]ctar|gazpacho|salmorejo|smoothie|concentrad[oa]|vegetal\s+con|sin\s+az[uú]car\s+añadid[oa]|hierro|electrolitos|vitamin|funcional|energ[eé]tico)\b/;
const ZUMO_FRUTA_REQUIRED =
  /\b(naranja|manzana|melocot[oó]n|pi[nñ]a|tomate|uva|clementina|mango|limon|lim[oó]n|pomelo|fresa|maracuy[aá]|tropical|multifrutas?|mezcla\s+de\s+frutas)\b/;

function classifyZumo(norm) {
  if (!ZUMO_HEAD.test(norm)) return null;
  if (ZUMO_OUT.test(norm)) return null;
  // Sprint 264b: sabor fruta obrigatória · sem isso, bucket vira ambíguo
  // (ex: "Zumo Dia Tropical" · "Zumo con hierro ActivNutri").
  if (!ZUMO_FRUTA_REQUIRED.test(norm)) return null;
  return 'zumo';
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
// Sprint 264b (Boss fix 4): cerveza premium brands (escapam CERVEZA_OUT
// porque stripBrandLight remove brand antes do OUT check). Lista
// pre-strip: nome lightNorm contém marca premium → cerveza FORA.
// Note: lightNormalize strips `.` → "8.6" vira "8 6". Match both com e sem.
const CERVEZA_PREMIUM_BRANDS =
  /\b(voll\s+damm|8\s*\.?\s*6|corona|desperados|cruzcampo|budweiser|pilsner|franz|alhambra)\b/i;

export function classifyTypeKey(name, brand = null) {
  if (!name) return null;
  const effBrand = brand ?? extractBrand(name);
  const lightNorm = lightNormalize(name);
  // S264b: cerveza + premium brand → FORA (antes de stripBrand).
  if (/^cerveza\b/.test(lightNorm) && CERVEZA_PREMIUM_BRANDS.test(lightNorm)) {
    return null;
  }
  const norm = stripBrandLight(lightNorm, effBrand);
  return (
    classifyLeche(norm) ??
    classifyAgua(norm) ??
    classifyHuevos(norm) ??
    classifyAceite(norm) ??
    classifyPan(norm) ??
    // Sprint 249 (ADR 0052) — expand +5 cats piloto.
    classifyArroz(norm) ??
    classifyPasta(norm) ??
    classifyAzucar(norm) ??
    // Sprint 264: yogur_bebible ANTES yogur_natural (YOGUR_OUT dropa sabores).
    classifyYogurBebible(norm) ??
    classifyYogurNatural(norm) ??
    classifyTomateFrito(norm) ??
    // Sprint 260 (ADR 0064) — expand +2 cats.
    classifyAtun(norm) ??
    classifyCafe(norm) ??
    // Sprint 260b (ADR 0065) — expand +5 cats (queso, pollo, papel
    // higiénico, verduras congeladas, detergente).
    classifyQuesoLonchas(norm) ??
    classifyPollo(norm) ??
    classifyPapelHigienico(norm) ??
    classifyVerdurasCongeladas(norm) ??
    classifyDetergente(norm) ??
    // Sprint 264 (ADR 0074) — expand pilot. Sprint 264b VETO vino_tinto.
    classifyHarina(norm) ??
    classifySalchicha(norm) ??
    classifyGalleta(norm) ??
    classifyCerveza(norm) ??
    classifyZumo(norm)
  );
}

/**
 * Size canonical — Sprint 260c + Sprint 264b.
 *
 * S260c: `parseSize(name)` prioritário pra multipack ("N x M g/L"), senão
 * `sizeFromDb` padrão S245b rule 6.
 *
 * Sprint 264b (Boss fix 1): pra typeKeys das cats novas, `parseSize(name)`
 * é prioridade SEMPRE (single OR multipack), não só multipack. Motivo:
 * DIA guarda package_size = 1L referência pra TODOS produtos cerveza
 * (data: "Mahou 33 cl" + "1 L" ambos têm packageSize=1000 ml no DB).
 * sizeFromDb então mistura "Mahou 33 cl" com "Dia Ramblers 50 cl" com
 * "1 L" tudo em [cerveza · 1000ml] bucket. Name sempre tem o tamanho
 * real → preferir name.
 *
 * Scope: cats onde DB é observado unreliable no probe prod 2026-12-03.
 * Cats legacy (leche, aceite, pan, etc.) seguem DB-first (S245b rule 6).
 */
const NAME_FIRST_SIZE_TYPES = new Set([
  'cerveza',
  'zumo',
  'galletas',
  'harina',
  'salchichas',
  'yogur_bebible',
]);

// S264b: cats onde DB é inflado/referência arbitrária (DIA packageSize=1L
// pra toda cerveza, Mercadona 3.96L = total pack sem pack). Pra esses,
// name-only — se não parseia do nome, FORA (não cair em DB fallback).
const NAME_ONLY_SIZE_TYPES = new Set(['cerveza']);

export function canonicalSize(name, packageSize, packageUnit, typeKey = null) {
  const fromName = parseSize(name);
  const nameOnly = typeKey && NAME_ONLY_SIZE_TYPES.has(typeKey);
  const nameFirstAlways = typeKey && NAME_FIRST_SIZE_TYPES.has(typeKey);
  // S264b fix 1: cerveza drop se nome não tem size (DB não é confiável).
  if (nameOnly) return fromName; // null → caller droppedBySize
  // S264b: name-first pra cats novas. S260c: name-first pra multipack sempre.
  if (fromName && (nameFirstAlways || fromName.pack > 1)) return fromName;
  // S245b (ADR 0047 rule 6): legacy cats → DB authoritative.
  const fromDb = sizeFromDb(packageSize, packageUnit);
  if (fromDb) return fromDb;
  return fromName;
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

// Sprint 249 (ADR 0052) — variant patterns das 5 cats novas.
// Discriminam DENTRO do mesmo typeKey (ex: "arroz basmati Hacendado"
// vs "arroz integral Hacendado" formam buckets distintos). Padrão do
// S245 Fieldname = `<cat>_<variant>` pra distinguir visual no dump.
const ARROZ_VARIANT_PATTERNS = {
  arroz_basmati: /\bbasmati\b/i,
  arroz_bomba: /\bbomba\b/i,
  arroz_integral: /\bintegral\b/i,
  arroz_largo: /\blargo\b/i,
  arroz_redondo: /\bredondo\b/i,
  arroz_vaporizado: /\bvaporizado\b/i,
  arroz_risotto: /\brisotto\b/i,
  arroz_jasmine: /\bjasmine\b|\bjazm[ií]n\b/i,
};

// Pasta — formato DOMINA (espaguetis ≠ macarrones ≠ fideos). Diet mod
// (integral / sin-gluten) é axis independente. First match wins pro
// formato porque nomes misturam (ex: "pasta espagueti"). Loop all pra
// diet pra permitir pasta_integral + pasta_espaguetis combinados.
const PASTA_VARIANT_PATTERNS = {
  pasta_espaguetis: /\b(espagueti|espaguetis|spaghetti)\b/i,
  pasta_macarrones: /\b(macarron|macarrones)\b/i,
  pasta_fideos: /\bfideos?\b/i,
  pasta_tallarines: /\btallarin|tallarines\b/i,
  pasta_penne: /\bpenne\b/i,
  pasta_fusilli: /\bfusilli\b/i,
  pasta_rigatoni: /\brigatoni\b/i,
  pasta_integral: /\bintegral(es)?\b/i,
  pasta_sin_gluten: /\bsin\s+gluten\b/i,
  // Sprint 249 Boss follow-up 2026-11-28 pós dry-run: fideos têm grossuras
  // distintas (cabello de ángel · cabellín · fino · entrefino · mediano ·
  // grueso) com uso culinário diferente; não misturar no mesmo bucket.
  // Boss OK se aplicar também a spaghetti fino (vira separado de espagueti
  // bare — nit aceitável).
  pasta_grossura_cabello: /\bcabello(\s+de\s+[aá]ngel)?\b/i,
  pasta_grossura_cabellin: /\bcabell[ií]n\b/i,
  pasta_grossura_fino: /\bfino\b/i,
  pasta_grossura_entrefino: /\bentrefino\b/i,
  pasta_grossura_mediano: /\bmediano\b/i,
  pasta_grossura_grueso: /\bgrueso\b/i,
};

const AZUCAR_VARIANT_PATTERNS = {
  azucar_blanco: /\b(blanco|blanca)\b/i,
  azucar_moreno: /\b(moreno|morena)\b/i,
  azucar_glas: /\b(glas|glac[eé]|glass)\b/i,
  azucar_stevia: /\bstevia\b/i,
};

// Yogur natural — griego ≠ natural simples ≠ desnatado. "sin-azúcar" pode
// combinar com griego ("yogur griego natural sin azúcar"). "Ligero" é um
// axis separado (reduced fat).
const YOGUR_VARIANT_PATTERNS = {
  yogur_griego: /\b(griego|griega|al\s+estilo\s+griego|estilo\s+griego)\b/i,
  yogur_desnatado: /\b(desnatado|desnatada)\b/i,
  yogur_sin_azucar: /\b(sin\s+az[uú]car|0%\s+az[uú]cares?)\b/i,
  yogur_ligero: /\b(ligero|ligera)\b/i,
  yogur_mg_cero: /\b0%\s+mg\b/i,
};

// Tomate frito — clásico default; casero/sin-azúcar/con-aceite são axes
// independentes. Boss listou 4, mas "con aceite" é observed muitas vezes
// e discrimina bem.
const TOMATE_VARIANT_PATTERNS = {
  tomate_casero: /\b(casero|casera|receta\s+casera|estilo\s+casero|receta\s+artesana|receta\s+tradicional)\b/i,
  tomate_sin_azucar: /\b(sin\s+az[uú]car|0%\s+az[uú]cares?)\b/i,
  tomate_con_aceite: /\bcon\s+aceite(\s+de)?\s+oliva\b|\bcon\s+aceite\s+oliva\b/i,
  tomate_con_cebolla: /\bcon\s+cebolla\b/i,
  tomate_bio: /\bbio\b/i,
};

// Sprint 260 (ADR 0064) — atún variants: pack-size axis independente
// (lata individual vs pack-3 vs pack-8). Tamanho da lata já vai no
// sizeCanon. Descafeinado/naval/baja-sal axes extras.
const ATUN_VARIANT_PATTERNS = {
  atun_baja_sal: /\b(baja\s+en\s+sal|bajo\s+en\s+sal)\b/i,
  atun_sin_sal: /\bsin\s+sal\b/i,
  atun_claro: /\b(claro|claros)\b/i,
  atun_blanco: /\b(blanco|blancos)\b/i,
  atun_rojo: /\brojo\b/i,
  atun_rallado: /\brallado\b/i,
};

// Sprint 260 (ADR 0064) — café variants: descafeinado (axis separado),
// natural/torrefacto/mezcla (perfil tostado), intensidad só quando
// explícito.
const CAFE_VARIANT_PATTERNS = {
  cafe_descafeinado: /\b(descafeinad[oa]|sin\s+cafe[ií]na|descaf)\b/i,
  cafe_natural: /\b(natural)\b/i,
  cafe_torrefacto: /\btorrefact[oa]\b/i,
  cafe_mezcla: /\bmezcla\b/i,
  cafe_colombia: /\bcolombia\b/i,
  cafe_etiopia: /\betiop[ií]a\b/i,
  cafe_arabica: /\bar[aá]biga\b|\barabica\b/i,
  cafe_robusta: /\brobusta\b/i,
};

// Sprint 260b (ADR 0065) — queso lonchas variants.
const QUESO_VARIANT_PATTERNS = {
  queso_tierno: /\btierno\b/i,
  queso_curado: /\bcurado\b/i,
  queso_semicurado: /\bsemicurado\b/i,
  queso_edam: /\bedam\b/i,
  queso_gouda: /\bgouda\b/i,
  queso_havarti: /\bhavarti\b/i,
  queso_cheddar: /\bcheddar\b/i,
  queso_emmental: /\bemmental\b/i,
  queso_light: /\b(light|0%\s+mg|bajo\s+en\s+grasa)\b/i,
  queso_sin_lactosa: /\bsin\s+lactosa\b/i,
};

// Sprint 260b (ADR 0065) — pollo variants (bio · fresco vs congelado).
const POLLO_VARIANT_PATTERNS = {
  pollo_corral: /\b(corral|campero)\b/i,
  pollo_bio: /\b(bio|ecol[oó]gico|eco)\b/i,
  pollo_fileteado: /\bfileteado\b/i,
  pollo_entero_canal: /\bcanal\b/i,
  pollo_sin_piel: /\bsin\s+piel\b/i,
};

// Sprint 260b (ADR 0065) — papel higiénico variants: # capas é o
// discriminante principal + # rollos (quantidade). Boss rule:
// comparar 3-capa com 3-capa, 4-capa com 4-capa separado.
const PAPEL_VARIANT_PATTERNS = {
  papel_2_capas: /\b(2\s*capas|doble\s+capa)\b/i,
  papel_3_capas: /\b(3\s*capas|triple\s+capa)\b/i,
  papel_4_capas: /\b(4\s*capas|cuatro\s+capas)\b/i,
  papel_5_capas: /\b5\s*capas\b/i,
  papel_perfumado: /\bperfumado\b/i,
  papel_humedo: /\bh[úu]medo\b/i,
  papel_reciclado: /\b(reciclado|ecol[oó]gico|eco)\b/i,
};

// Sprint 260b (ADR 0065) — verduras congeladas variants: formato
// (natural/en-cubos/salteado).
const VERDURAS_VARIANT_PATTERNS = {
  verdura_natural: /\bnatural\b/i,
  verdura_salteada: /\bsalteada?\b/i,
  verdura_para_microondas: /\b(microondas|para\s+microondas)\b/i,
  verdura_baby: /\bbaby\b/i,
  verdura_fina: /\b(extra\s+fina|fina)\b/i,
};

// Sprint 260b (ADR 0065) — detergente variants: tipo + intensidad.
const DETERGENTE_VARIANT_PATTERNS = {
  detergente_liquido: /\bl[ií]quido\b/i,
  detergente_polvo: /\b(polvo|detergente\s+en\s+polvo)\b/i,
  detergente_capsulas: /\b(c[aá]psulas|pastillas|tabs?)\b/i,
  detergente_concentrado: /\bconcentrado\b/i,
  detergente_sensible: /\b(pieles?\s+sensibles?|hipoalerg[eé]nico)\b/i,
};

// Sprint 264 (ADR 0074) + S264b fix 7 — harina variants: cereal +
// funcionalidade. "especial frituras" / "especial fritos" vira variante
// separada de trigo genérico (uso culinário distinto).
const HARINA_VARIANT_PATTERNS = {
  harina_trigo: /\btrigo\b/i,
  harina_integral: /\bintegral\b/i,
  harina_maiz: /\bma[ií]z\b/i,
  harina_reposteria: /\brepost(er)?[ií]a\b/i,
  harina_fuerza: /\bfuerza\b/i,
  harina_sin_gluten: /\bsin\s+gluten\b/i,
  harina_almendra: /\balmendra\b/i,
  harina_avena: /\bavena\b/i,
  harina_centeno: /\bcenteno\b/i,
  harina_espelta: /\bespelta\b/i,
  harina_garbanzo: /\bgarbanzo\b/i,
  harina_arroz: /\barroz\b/i,
  harina_semolosa: /\bsemolosa\b/i,
  // S264b+S264c (Boss fix 7+3): "frituras/fritos" bare ou "especial X"
  // vira variante própria. Froiz usa "Harina Fritos" sem "especial".
  harina_frituras: /\b(especial\s+)?(frituras?|fritos?)\b/i,
};

// Sprint 264 (ADR 0074) — salchichas variants: tipo + carne.
const SALCHICHA_VARIANT_PATTERNS = {
  salchicha_frankfurt: /\bfrankfurt\b/i,
  salchicha_viena: /\bviena\b/i,
  salchicha_bratwurst: /\bbratwurst\b/i,
  salchicha_bocata: /\bbocata\b/i,
  salchicha_pavo: /\bpavo\b/i,
  salchicha_pollo: /\bpollo\b/i,
  salchicha_cerdo: /\bcerdo\b/i,
  salchicha_ternera: /\bternera\b/i,
  salchicha_ahumada: /\bahumad[oa]\b/i,
  salchicha_queso: /\bqueso\b/i,
  salchicha_cocida: /\bcocid[oa]s?\b/i,
  salchicha_vegana: /\b(vegan[oa]|vegetal|veggie)\b/i,
};

// Sprint 264 (ADR 0074) — yogur_bebible: sabor + light axes.
const YOGUR_BEBIBLE_VARIANT_PATTERNS = {
  yogur_bebible_natural: /\bnatural\b/i,
  yogur_bebible_fresa: /\bfresa\b/i,
  yogur_bebible_mango: /\bmango\b/i,
  yogur_bebible_pina: /\bpi[nñ]a\b/i,
  yogur_bebible_coco: /\bcoco\b/i,
  yogur_bebible_platano: /\bpl[aá]tano\b/i,
  yogur_bebible_frutos: /\bfrutos\s+(silvestres|rojos|bosque)\b/i,
  yogur_bebible_chocolate: /\bchocolate\b/i,
  yogur_bebible_vainilla: /\bvainilla\b/i,
  yogur_bebible_sin_azucar: /\b(sin\s+az[uú]car|0%\s+az[uú]cares?)\b/i,
  yogur_bebible_mg_cero: /\b0%\s+mg\b/i,
};

// Sprint 264 (ADR 0074) — galletas variants: tipo discrimina bucket.
const GALLETA_VARIANT_PATTERNS = {
  galleta_maria: /\bmar[ií]a\b/i,
  galleta_digestive: /\bdigestive\b/i,
  galleta_chocolate: /\bchocolate\b/i,
  galleta_avena: /\bavena\b/i,
  galleta_integral: /\bintegral\b/i,
  galleta_sin_gluten: /\bsin\s+gluten\b/i,
  galleta_rellenas: /\brellenas?\b/i,
  galleta_saladas: /\bsaladas?\b/i,
  galleta_mantequilla: /\bmantequilla\b/i,
  galleta_caramelizadas: /\bcaramelizadas?\b/i,
  galleta_canela: /\bcanela\b/i,
  galleta_principe: /\bpr[ií]ncipe\b/i,
  galleta_oreo: /\boreo\b/i,
  galleta_tostadas: /\btostadas?\b/i,
  galleta_tosta_rica: /\btosta\s+rica\b/i,
  galleta_belgas: /\bbelgas?\b/i,
};

// Sprint 264 (ADR 0074) — cerveza variants: alcool + estilo.
const CERVEZA_VARIANT_PATTERNS = {
  cerveza_sin_alcohol: /\b(sin\s+alcohol|0\s*,\s*0\s*%?|0%)\b/i,
  cerveza_sin_gluten: /\bsin\s+gluten\b/i,
  cerveza_tostada: /\btostada\b/i,
  cerveza_rubia: /\brubia\b/i,
  cerveza_negra: /\bnegra\b/i,
  cerveza_ipa: /\bipa\b/i,
  cerveza_trigo: /\btrigo\b/i,
  cerveza_lager: /\blager\b/i,
  cerveza_especial: /\bespecial\b/i,
  cerveza_premium: /\bpremium\b/i,
  cerveza_reserva: /\breserva\b/i,
  cerveza_radler: /\bradler\b/i,
};

// Sprint 264 (ADR 0074) — zumo variants: fruta + exprimido vs UHT.
const ZUMO_VARIANT_PATTERNS = {
  zumo_naranja: /\bnaranja\b/i,
  zumo_manzana: /\bmanzana\b/i,
  zumo_melocoton: /\bmelocot[oó]n\b/i,
  zumo_pina: /\bpi[nñ]a\b/i,
  zumo_tomate: /\btomate\b/i,
  zumo_uva: /\buva\b/i,
  zumo_clementina: /\bclementina\b/i,
  zumo_mango: /\bmango\b/i,
  zumo_exprimido: /\b(reci[eé]n\s+)?exprimid[oa]\b/i,
  zumo_eco: /\b(eco|ecol[oó]gico|bio)\b/i,
};

// Sprint 264b: VINO_TINTO_VARIANT_PATTERNS REMOVIDO (Boss VETO vino_tinto
// do piloto · marca/D.O. define produto não commodity).

function variantPatternsFor(typeKey) {
  if (!typeKey) return null;
  if (typeKey.startsWith('leche-')) return LECHE_VARIANT_PATTERNS;
  if (typeKey === 'huevos') return HUEVO_VARIANT_PATTERNS;
  if (typeKey === 'pan-molde') return PAN_VARIANT_PATTERNS;
  if (typeKey.startsWith('aceite-')) return ACEITE_VARIANT_PATTERNS;
  // Sprint 249 (ADR 0052)
  if (typeKey === 'arroz') return ARROZ_VARIANT_PATTERNS;
  if (typeKey === 'pasta') return PASTA_VARIANT_PATTERNS;
  if (typeKey === 'azucar') return AZUCAR_VARIANT_PATTERNS;
  if (typeKey === 'yogur_natural') return YOGUR_VARIANT_PATTERNS;
  if (typeKey === 'tomate_frito') return TOMATE_VARIANT_PATTERNS;
  // Sprint 260 (ADR 0064) — atún · café.
  if (typeKey.startsWith('atun_')) return ATUN_VARIANT_PATTERNS;
  if (typeKey.startsWith('cafe_')) return CAFE_VARIANT_PATTERNS;
  // Sprint 260b (ADR 0065) — +5 cats.
  if (typeKey === 'queso_lonchas') return QUESO_VARIANT_PATTERNS;
  if (typeKey.startsWith('pollo_')) return POLLO_VARIANT_PATTERNS;
  if (typeKey === 'papel_higienico') return PAPEL_VARIANT_PATTERNS;
  if (typeKey.startsWith('verdura_')) return VERDURAS_VARIANT_PATTERNS;
  if (typeKey.startsWith('detergente_')) return DETERGENTE_VARIANT_PATTERNS;
  // Sprint 264 (ADR 0074) — expand +6 cats.
  if (typeKey === 'harina') return HARINA_VARIANT_PATTERNS;
  if (typeKey === 'salchichas') return SALCHICHA_VARIANT_PATTERNS;
  if (typeKey === 'yogur_bebible') return YOGUR_BEBIBLE_VARIANT_PATTERNS;
  if (typeKey === 'galletas') return GALLETA_VARIANT_PATTERNS;
  if (typeKey === 'cerveza') return CERVEZA_VARIANT_PATTERNS;
  if (typeKey === 'zumo') return ZUMO_VARIANT_PATTERNS;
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
