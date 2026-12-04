#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 232 G3 cluster-based (ADR 0040) · S234 recall fix (ADR 0041).
 *
 * Matching cross-mercado SEM pré-requisito EAN. Full pipeline:
 *   1. SQL base: para cada Product (limit N), lista supermarkets via
 *      array_agg. Cross-mercado = super_ids DISJUNTOS (sem overlap).
 *   2. SQL candidate join: pares (a,b) com word_similarity(a.normalized_name,
 *      b.normalized_name) >= LOW_SIM (SQL pré-filter via pg_trgm GIN).
 *   3. JS brand filter: brand_eff = row.brand ?? extractBrand(row.name) via
 *      dicionário S234. Ambos lados devem ter brand_eff igual.
 *   4. JS size filter: parseSize/sizeMatch S234 expanded (multi-pack, 1,25L).
 *   5. JS token Jaccard: normalizeNameForMatch remove brand+size+genéricas +
 *      acentos; Jaccard sobre tokens >= TOKEN_MIN. Boost final que preserva
 *      recall em casos onde pg_trgm sofre com nomes longos.
 *   6. Union-find cluster + eleição canonical (has_ean DESC, createdAt ASC,
 *      id ASC).
 *   7. Apply idempotente UPDATE canonicalProductId.
 *
 * Sprint 259 (ADR 0061) — matching marca nacional 6 supers:
 *   - Fase [0/6] baseline por super (produtos ativos · % com canonical ·
 *     % multi-mercado via canonical+equivalent) impressa ANTES do pipeline.
 *   - Output nomes COMPLETOS (sem truncar) — Boss kickoff pede nomes
 *     inteiros no laudo.
 *   - Section dedicada "Clusters N>2" (atenção extra pra Boss review).
 *   - Métrica final: links novos projetados + % multi-mercado pós-apply.
 *
 * Boss guards (herdadas G2+G3+S231+S234+S259): migration aditiva (nenhuma
 * neste script), LIGA não apaga (UPDATE apenas), PITR reminder, dry-run
 * default, amostra 30 QA, strict marca+size, G0 archive separado no PR.
 *
 * Uso:
 *   node scripts/match-cluster.mjs                       # dry-run
 *   node scripts/match-cluster.mjs --apply               # grava
 *   node scripts/match-cluster.mjs --low-sim=0.4 --token-min=0.6
 *   node scripts/match-cluster.mjs --sample=60           # ampliar amostra
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';
import {
  extractBrand,
  parseSize,
  sizeMatchEff,
  effectiveSize,
  normalizeBrandForMatch,
  normalizeNameForMatch,
  extractVariants,
  variantMatch,
} from './lib/brand-normalize.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require_ = createRequire(
  resolve(__dirname, '..', 'cesta-api', 'package.json'),
);
const { PrismaClient } = require_('@prisma/client');

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const raw = readFileSync(resolve(__dirname, '..', 'cesta-api', '.env'), 'utf8');
  const m = raw.match(/^DATABASE_URL=(.+)$/m);
  if (m) return m[1].replace(/^"|"$/g, '').trim();
  throw new Error('DATABASE_URL not found');
}

function parseArgs() {
  const args = process.argv.slice(2);
  const getFlag = (name, def) => {
    const prefix = `--${name}=`;
    const found = args.find((a) => a.startsWith(prefix));
    if (!found) return def;
    const parsed = parseFloat(found.slice(prefix.length));
    return Number.isFinite(parsed) ? parsed : def;
  };
  return {
    apply: args.includes('--apply'),
    lowSim: getFlag('low-sim', 0.4),
    tokenMin: getFlag('token-min', 0.6),
    limit: Math.round(getFlag('limit', 500)),
    sample: Math.round(getFlag('sample', 30)),
    // Sprint 259b: debug funil: dump brand/size/variant/Jaccard rejeições
    // (10 amostras cada) + tokens normalizados dos dois lados em cada par.
    debugFunnel: args.includes('--debug-funnel'),
  };
}

// ────────────────────────────────────────────────────────────
// Union-Find (DSU)
// ────────────────────────────────────────────────────────────

class UnionFind {
  constructor() {
    this.parent = new Map();
    this.rank = new Map();
  }
  add(x) {
    if (!this.parent.has(x)) {
      this.parent.set(x, x);
      this.rank.set(x, 0);
    }
  }
  find(x) {
    this.add(x);
    let root = x;
    while (this.parent.get(root) !== root) root = this.parent.get(root);
    let cur = x;
    while (this.parent.get(cur) !== root) {
      const next = this.parent.get(cur);
      this.parent.set(cur, root);
      cur = next;
    }
    return root;
  }
  union(a, b) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    const raRank = this.rank.get(ra);
    const rbRank = this.rank.get(rb);
    if (raRank < rbRank) this.parent.set(ra, rb);
    else if (raRank > rbRank) this.parent.set(rb, ra);
    else {
      this.parent.set(rb, ra);
      this.rank.set(ra, raRank + 1);
    }
  }
  components() {
    const groups = new Map();
    for (const node of this.parent.keys()) {
      const root = this.find(node);
      if (!groups.has(root)) groups.set(root, []);
      groups.get(root).push(node);
    }
    return groups;
  }
}

// ────────────────────────────────────────────────────────────
// Jaccard token sim
// ────────────────────────────────────────────────────────────

function tokenJaccard(a, b) {
  const ta = new Set((a ?? '').split(/\s+/).filter(Boolean));
  const tb = new Set((b ?? '').split(/\s+/).filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter += 1;
  const union = ta.size + tb.size - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Sprint 259b (ADR 0062): containment pra pares assimétricos. Quando o
 * lado menor tem só 1 token discriminante E esse token está contido no
 * lado maior, considera match. Protege contra nomes como:
 *   A "Aperitivo de patata sabor original Pringles" → norm "patata original"
 *   B "Pringles original 165 g"                     → norm "original"
 * onde Jaccard 1/2=0.5 < 0.6 mas é claramente o mesmo SKU. VARIANT_TOKENS
 * extras (tableta, wafer, stick, rollon, champu, mascarilla) já rejeitam
 * pares diferentes ANTES do Jaccard, então containment fica seguro aqui.
 */
// Sprint 266b (Boss VETO dry-run full): revert containment pra ≤1 token.
// S266 abriu ≤3 pra ganhar recall, mas Boss encontrou falsos positivos:
// "Papilla arroz pollo Hero" (2 tokens) ⊆ "Papilla zanahorias arroz
// caldito pollo Hero" (4) · ingrediente/sabor extras fazem SKU diferente.
// Tokens "zanahorias"/"caldito" não estão em VARIANT_TOKENS (lista
// discreta · infactível adicionar todos ingredientes). Reverter pra
// smaller.size === 1 (padrão S259b) e discriminantes ganham via
// VARIANT_TOKENS expand (Rexona ice/fresh/antitranspirante).
function tokenContainment(a, b) {
  const ta = new Set((a ?? '').split(/\s+/).filter(Boolean));
  const tb = new Set((b ?? '').split(/\s+/).filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return false;
  const smaller = ta.size <= tb.size ? ta : tb;
  const bigger = ta.size <= tb.size ? tb : ta;
  if (smaller.size !== 1) return false;
  for (const t of smaller) if (!bigger.has(t)) return false;
  return true;
}

// ────────────────────────────────────────────────────────────
// SQL
// ────────────────────────────────────────────────────────────

/**
 * Detecta se migration S234 (ProductPrice.deleted_at) foi aplicada no DB.
 * Pré-migration: filtro `pp.deleted_at IS NULL` quebra; usa variant sem.
 */
async function hasProductPriceDeletedAt(prisma) {
  const rows = await prisma.$queryRawUnsafe(`
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'product_prices' AND column_name = 'deleted_at'
    LIMIT 1
  `);
  return rows.length > 0;
}

/**
 * Busca pares cross-mercado via pg_trgm pré-filtro + DISJOINT super arrays.
 * Nota: respeita ProductPrice.deleted_at IS NULL (S234 soft-delete seed)
 * quando a coluna existe (pós-migration).
 */
async function findCrossMarketPairs(prisma, { lowSim, limit, hasSoftDelete }) {
  const softDeleteFilter = hasSoftDelete ? 'AND pp.deleted_at IS NULL' : '';
  // S266 (ADR 0077): carrega super_slugs além de super_ids. Usado pra
  // inferPrivateLabel scoped quando brand==null (Mercadona/Dia/etc
  // private label fallback · pattern S245d match-equivalent).
  // S266b (Boss VETO fix 4): carrega min current_price (cheapest) pra
  // sanity ±40% unit-price + print no sample dry-run.
  return prisma.$queryRawUnsafe(
    `
    WITH product_supers AS (
      SELECT p.id, p.name, p.brand, p.normalized_name, p.ean, p.created_at,
             p.package_size, p.package_unit,
             array_agg(DISTINCT pp.supermarket_id) AS super_ids,
             array_agg(DISTINCT s.slug) AS super_slugs,
             MIN(pp.current_price)::float8 AS min_price
      FROM products p
      JOIN product_prices pp ON pp.product_id = p.id ${softDeleteFilter}
        AND pp.is_available = true
      JOIN supermarkets s ON s.id = pp.supermarket_id
      WHERE p.deleted_at IS NULL
        AND p.canonical_product_id IS NULL
      GROUP BY p.id, p.name, p.brand, p.normalized_name, p.ean, p.created_at,
               p.package_size, p.package_unit
    ),
    base AS (
      SELECT * FROM product_supers
      ORDER BY created_at ASC, id ASC
      LIMIT $1
    )
    SELECT
      d.id AS a_id, d.name AS a_name, d.brand AS a_brand, d.ean AS a_ean,
        d.created_at AS a_created_at, d.normalized_name AS a_normalized,
        d.package_size AS a_package_size, d.package_unit AS a_package_unit,
        d.super_slugs AS a_super_slugs, d.min_price AS a_min_price,
      c.id AS b_id, c.name AS b_name, c.brand AS b_brand, c.ean AS b_ean,
        c.created_at AS b_created_at, c.normalized_name AS b_normalized,
        c.package_size AS b_package_size, c.package_unit AS b_package_unit,
        c.super_slugs AS b_super_slugs, c.min_price AS b_min_price,
      word_similarity(d.normalized_name, c.normalized_name) AS sql_sim
    FROM base d
    JOIN product_supers c ON c.id > d.id
      AND NOT (d.super_ids && c.super_ids)
      AND word_similarity(d.normalized_name, c.normalized_name) >= $2::real
    ORDER BY d.id, c.id
    `,
    limit,
    lowSim,
  );
}

function electCanonical(members) {
  const sorted = [...members].sort((a, b) => {
    const eanA = a.ean ? 1 : 0;
    const eanB = b.ean ? 1 : 0;
    if (eanA !== eanB) return eanB - eanA;
    const ta = new Date(a.created_at).getTime();
    const tb = new Date(b.created_at).getTime();
    if (ta !== tb) return ta - tb;
    return a.id.localeCompare(b.id);
  });
  return sorted[0];
}

// ────────────────────────────────────────────────────────────
// Main
// ────────────────────────────────────────────────────────────

async function printBaselineBySuper(prisma, hasSoftDelete) {
  // Sprint 259 — baseline por super: # produtos ativos · # com canonical ·
  // # com equivalentGroup · % multi-mercado projetado (canonical+equivalent).
  const softDeleteFilter = hasSoftDelete ? 'AND pp.deleted_at IS NULL' : '';
  const rows = await prisma.$queryRawUnsafe(`
    WITH super_product AS (
      SELECT DISTINCT s.id AS super_id, s.slug, s.name, p.id AS product_id,
             p.canonical_product_id, p.equivalent_group_id
      FROM products p
      JOIN product_prices pp ON pp.product_id = p.id ${softDeleteFilter}
      JOIN supermarkets s ON s.id = pp.supermarket_id
      WHERE p.deleted_at IS NULL
    )
    SELECT slug, name,
           COUNT(*)::int AS products_active,
           COUNT(canonical_product_id)::int AS with_canonical,
           COUNT(equivalent_group_id)::int AS with_equivalent,
           COUNT(*) FILTER (
             WHERE canonical_product_id IS NOT NULL
                OR equivalent_group_id IS NOT NULL
           )::int AS multi_mercado
    FROM super_product
    GROUP BY slug, name
    ORDER BY products_active DESC
  `);
  console.log('\nBaseline por super (pre-match):');
  console.log('-'.repeat(72));
  console.log(
    `  ${'slug'.padEnd(12)} ${'total'.padStart(7)} ${'canon'.padStart(7)} ${'equiv'.padStart(7)} ${'multi'.padStart(7)}  %multi`,
  );
  let totalActive = 0;
  let totalMulti = 0;
  for (const r of rows) {
    totalActive += r.products_active;
    totalMulti += r.multi_mercado;
    const pct =
      r.products_active > 0
        ? ((r.multi_mercado / r.products_active) * 100).toFixed(1)
        : '0.0';
    console.log(
      `  ${r.slug.padEnd(12)} ${String(r.products_active).padStart(7)} ${String(r.with_canonical).padStart(7)} ${String(r.with_equivalent).padStart(7)} ${String(r.multi_mercado).padStart(7)}  ${pct}%`,
    );
  }
  const totalPct =
    totalActive > 0 ? ((totalMulti / totalActive) * 100).toFixed(1) : '0.0';
  console.log(
    `  ${'TOTAL'.padEnd(12)} ${String(totalActive).padStart(7)} ${'-'.padStart(7)} ${'-'.padStart(7)} ${String(totalMulti).padStart(7)}  ${totalPct}%`,
  );
  return { totalActive, totalMulti };
}

async function main() {
  const { apply, lowSim, tokenMin, limit, sample, debugFunnel } = parseArgs();
  process.env.DATABASE_URL = loadDatabaseUrl();
  const prisma = new PrismaClient();

  try {
    console.log('='.repeat(72));
    console.log('Sprint 232 G3 cluster · S234 recall fix · S259 6 supers — match-cluster');
    console.log('='.repeat(72));
    console.log(`Mode: ${apply ? 'APPLY' : 'DRY-RUN'}`);
    console.log(`Thresholds: low_sim=${lowSim} token_min=${tokenMin}`);
    console.log(`Limit base produtos: ${limit}  ·  Sample clusters: ${sample}`);
    if (apply) {
      const nowUtc = new Date().toISOString();
      console.log('\n⚠️  Boss guard: snapshot Neon ANTES de continuar.');
      console.log(`   PITR timestamp (cole no PR): ${nowUtc}`);
      console.log(`   Rollback SQL: UPDATE products SET canonical_product_id = NULL`);
      console.log(`     WHERE canonical_product_id IS NOT NULL AND updated_at > '${nowUtc}';`);
    }

    const hasSoftDelete = await hasProductPriceDeletedAt(prisma);
    console.log(`\n[0/6] Schema probe: ProductPrice.deleted_at ${hasSoftDelete ? '✓ presente' : '✗ ausente (pre-migration)'}`);

    const baseline = await printBaselineBySuper(prisma, hasSoftDelete);

    console.log('\n[1/6] SQL fetch pares cross-mercado (DISJOINT supers · sim >= lowSim)...');
    const rawPairs = await findCrossMarketPairs(prisma, { lowSim, limit, hasSoftDelete });
    console.log(`SQL pairs: ${rawPairs.length}`);

    // Fase 2: brand match com extração dicionário + inferPrivateLabel.
    //
    // Sprint 248c (Boss bug #11 RC2 2026-11-28): comparação antiga via
    // `toLowerCase()` deixava passar diferenças de hifen/espaço entre
    // adapters ("COCA COLA" LIDL vs "Coca-Cola" DIA). `normalizeBrandForMatch`
    // colapsa separadores + remove diacríticos antes do compare.
    //
    // Sprint 266 (ADR 0077): inferPrivateLabel fallback NULL-brand +
    // single-super, igual pattern match-equivalent S245d/S260. Mercadona
    // Hacendado é DB.brand=NULL massivamente · extractBrand(name) não acha
    // se nome não cita marca (ex: "Leche entera brik 1L"). Boss diag S266:
    // brand filter mata 156724 → 3096 (98%) · maior gargalo. Private-label
    // fallback escopo restrito (único super no array_agg) evita contaminar
    // pares genuínos de outras marcas.
    console.log('[2/6] JS brand filter (extractBrand(name) prio · inferPrivateLabel S266 · normalize separador)...');
    const brandPairs = [];
    const brandRejected = [];
    // S266 (ADR 0077): private-label por super quando brand remain NULL
    // + single super. Alinha S245d/S260 inferPrivateLabel pattern.
    const STORE_PRIVATE_LABEL = {
      mercadona: 'Hacendado',
      dia: 'Dia',
      carrefour: 'Carrefour',
      alcampo: 'Alcampo',
      eroski: 'Eroski',
      froiz: 'Froiz',
      lidl: 'Milbona',
      aldi: 'Milsani',
    };
    function inferBrand(initial, supers) {
      if (initial) return initial;
      if (!Array.isArray(supers) || supers.length !== 1) return null;
      return STORE_PRIVATE_LABEL[supers[0]] ?? null;
    }
    for (const p of rawPairs) {
      // S266: extractBrand(name) prioritário · r.brand fallback ·
      // inferPrivateLabel último recurso (single super scope).
      let ba = extractBrand(p.a_name) ?? p.a_brand;
      let bb = extractBrand(p.b_name) ?? p.b_brand;
      ba = inferBrand(ba, p.a_super_slugs);
      bb = inferBrand(bb, p.b_super_slugs);
      if (!ba || !bb) {
        if (debugFunnel && brandRejected.length < 10) {
          brandRejected.push({ reason: !ba && !bb ? 'both-null' : !ba ? 'a-null' : 'b-null', p, ba, bb });
        }
        continue;
      }
      const na = normalizeBrandForMatch(ba);
      const nb = normalizeBrandForMatch(bb);
      if (!na || !nb || na !== nb) {
        if (debugFunnel && brandRejected.length < 10) {
          brandRejected.push({ reason: 'norm-diff', p, ba, bb, na, nb });
        }
        continue;
      }
      brandPairs.push({ ...p, a_brand_eff: ba, b_brand_eff: bb });
    }
    console.log(`Brand match: ${brandPairs.length}`);
    if (debugFunnel) {
      console.log('\n[DEBUG] Brand rejections (10 amostras):');
      for (const r of brandRejected) {
        console.log(
          `  ${r.reason} · "${r.p.a_name}" [brand=${r.ba ?? '∅'}|norm=${r.na ?? '∅'}]`,
        );
        console.log(
          `     → "${r.p.b_name}" [brand=${r.bb ?? '∅'}|norm=${r.nb ?? '∅'}]`,
        );
      }
    }

    // Fase 3: size strict (parseSize S234 expanded + packageSize fallback).
    console.log('[3/6] JS size strict (parseSize/sizeMatchEff S234)...');
    const sizePairs = [];
    const sizeRejected = [];
    for (const p of brandPairs) {
      const ok = sizeMatchEff(
        { name: p.a_name, packageSize: p.a_package_size, packageUnit: p.a_package_unit },
        { name: p.b_name, packageSize: p.b_package_size, packageUnit: p.b_package_unit },
      );
      if (ok) sizePairs.push(p);
      else if (debugFunnel && sizeRejected.length < 10) {
        const sa = effectiveSize(p.a_name, p.a_package_size, p.a_package_unit);
        const sb = effectiveSize(p.b_name, p.b_package_size, p.b_package_unit);
        sizeRejected.push({ p, sa, sb });
      }
    }
    console.log(`Size match: ${sizePairs.length}`);
    if (debugFunnel) {
      console.log('\n[DEBUG] Size rejections (10 amostras):');
      for (const r of sizeRejected) {
        console.log(
          `  "${r.p.a_name}" pkg=${r.p.a_package_size}/${r.p.a_package_unit} [${JSON.stringify(r.sa)}]`,
        );
        console.log(
          `     → "${r.p.b_name}" pkg=${r.p.b_package_size}/${r.p.b_package_unit} [${JSON.stringify(r.sb)}]`,
        );
      }
    }

    // Sprint 235 Fase 3.5: variant tokens strict (Zero vs Original · Horno
    // vs regular · Golden vs classic).
    console.log('[3.5/6] JS variant tokens strict (extractVariants/variantMatch S235)...');
    const variantPairs = [];
    const variantRejected = [];
    for (const p of sizePairs) {
      const va = extractVariants(p.a_name);
      const vb = extractVariants(p.b_name);
      if (variantMatch(va, vb)) variantPairs.push(p);
      else if (debugFunnel && variantRejected.length < 10) {
        variantRejected.push({ p, va, vb });
      }
    }
    console.log(`Variant match: ${variantPairs.length}`);
    if (debugFunnel) {
      console.log('\n[DEBUG] Variant rejections (10 amostras):');
      for (const r of variantRejected) {
        console.log(`  "${r.p.a_name}" variants=${JSON.stringify(r.va)}`);
        console.log(`     → "${r.p.b_name}" variants=${JSON.stringify(r.vb)}`);
      }
    }

    if (process.env.DEBUG_SIZE && brandPairs.length > 0 && sizePairs.length < 20) {
      console.log('\nDEBUG_SIZE sample brandPairs rejected por size:');
      for (const p of brandPairs.slice(0, 15)) {
        const sa = effectiveSize(p.a_name, p.a_package_size, p.a_package_unit);
        const sb = effectiveSize(p.b_name, p.b_package_size, p.b_package_unit);
        const ok =
          sa && sb && sa.unit === sb.unit && sa.value === sb.value && sa.pack === sb.pack
            ? '✓'
            : '×';
        console.log(
          `  ${ok} "${p.a_name.slice(0, 40)}" pkg=${p.a_package_size}/${p.a_package_unit} [${JSON.stringify(sa)}]`,
        );
        console.log(
          `    → "${p.b_name.slice(0, 40)}" pkg=${p.b_package_size}/${p.b_package_unit} [${JSON.stringify(sb)}]`,
        );
      }
    }

    // Fase 4: token Jaccard sobre nome normalizado.
    //
    // Sprint 248c (Boss bug #11 RC3 2026-11-28): `normalizeNameForMatch`
    // strip brand+size+generic deixa "Coca-Cola 2 L" com norm = "" vazio.
    // Comparar "" vs "" via `tokenJaccard` retornava 0 (Set.size=0 early
    // return) — pair com brand+size+variant OK morria no gate token.
    //
    // Fix: quando AMBOS os lados normalizam pra string vazia, o nome
    // completo era só brand+size+variante — todos já checados nas fases
    // anteriores. Trata como match idêntico (Jaccard = 1.0) em vez de
    // 0.0. Scope: AMBOS vazios — um lado vazio (ex.: outro tem palavras
    // discriminantes) continua falhando como antes (comportamento
    // conservador).
    console.log('[4/6] JS token Jaccard (normalizeNameForMatch · Jaccard >= tokenMin · S248c: ambos vazios = 1.0)...');
    const allTokenScored = variantPairs.map((p) => {
      const na = normalizeNameForMatch(p.a_name, p.a_brand_eff);
      const nb = normalizeNameForMatch(p.b_name, p.b_brand_eff);
      // S248c: ambos vazios == mesmo produto só com brand+size+variant.
      // S259b: containment 1-token assimétrico quando lado pequeno ⊆ grande.
      const jacc = na === '' && nb === '' ? 1.0 : tokenJaccard(na, nb);
      const contained = tokenContainment(na, nb);
      return { ...p, a_norm: na, b_norm: nb, token_jacc: jacc, contained };
    });
    const tokenPairs = allTokenScored.filter(
      (p) => p.token_jacc >= tokenMin || p.contained,
    );
    console.log(`Token Jaccard >= ${tokenMin}: ${tokenPairs.length}`);
    if (debugFunnel) {
      // Sprint 259b: dumpa TODOS que caíram no Jaccard (não só 10) — foi
      // esta fase que zerou S259 dry-run prod (brand 368 → size 34 →
      // variant 27 → jacc 0).
      const rejected = allTokenScored.filter((p) => p.token_jacc < tokenMin);
      console.log(`\n[DEBUG] Jaccard rejections (todos ${rejected.length}):`);
      for (const r of rejected) {
        console.log(
          `  jacc=${r.token_jacc.toFixed(2)} · "${r.a_name}" [${r.a_brand_eff}] → norm="${r.a_norm}"`,
        );
        console.log(
          `              "${r.b_name}" [${r.b_brand_eff}] → norm="${r.b_norm}"`,
        );
      }
    }

    // Fase 5: union-find cluster.
    console.log('[5/6] Union-find cluster + eleição canonical...');
    const uf = new UnionFind();
    const products = new Map();
    for (const p of tokenPairs) {
      const recA = {
        id: p.a_id,
        name: p.a_name,
        brand: p.a_brand_eff,
        ean: p.a_ean,
        created_at: p.a_created_at,
        packageSize: p.a_package_size,
        packageUnit: p.a_package_unit,
        superSlugs: p.a_super_slugs ?? [],
        minPrice: p.a_min_price,
      };
      const recB = {
        id: p.b_id,
        name: p.b_name,
        brand: p.b_brand_eff,
        ean: p.b_ean,
        created_at: p.b_created_at,
        packageSize: p.b_package_size,
        packageUnit: p.b_package_unit,
        superSlugs: p.b_super_slugs ?? [],
        minPrice: p.b_min_price,
      };
      products.set(p.a_id, recA);
      products.set(p.b_id, recB);
      uf.union(p.a_id, p.b_id);
    }

    const components = uf.components();
    const rawClusters = [];
    for (const [, nodeIds] of components) {
      if (nodeIds.length < 2) continue;
      const members = nodeIds.map((id) => products.get(id)).filter(Boolean);
      const canonical = electCanonical(members);
      const duplicates = members.filter((m) => m.id !== canonical.id);
      rawClusters.push({ canonical, duplicates, size: members.length });
    }

    // Sprint 266b (Boss VETO fix 1): cluster canonical cross-super
    // invariant · cada super vota 1x. Sync cria duplicatas intra-super
    // (mesmo SKU, diferente id) · union-find junta via cadeia Jaccard.
    // Fix: SPLIT via dedupe member-por-super (pattern "partir union-
    // find" Boss) — manter 1 member por super dentro do cluster (prefere
    // canonical se ainda vive). Clusters pós-split com <2 supers são
    // rejected (zero cross-super gain).
    function splitClusterOneMemberPerSuper(cluster) {
      const perSuper = new Map();
      for (const m of [cluster.canonical, ...cluster.duplicates]) {
        const slug = (m.superSlugs ?? [])[0];
        if (!slug) continue;
        if (!perSuper.has(slug)) perSuper.set(slug, m);
      }
      const members = [...perSuper.values()];
      if (members.length < 2) return null; // só 1 super pós-split
      const canonical = members.includes(cluster.canonical)
        ? cluster.canonical
        : electCanonical(members);
      const duplicates = members.filter((m) => m.id !== canonical.id);
      return { canonical, duplicates, size: members.length };
    }

    // Sprint 266b (Boss VETO fix 4): sanity ±40% unit-price. Pares com
    // nome idêntico mas packageSize diferente (ex: Mercadona Hacendado
    // "Leche entera" 1L vs pack 6×1L) teriam preço total muito
    // diferente (~1.20€ vs ~6.80€). Reject se ratio(max/min) > 1.4.
    // size já checado strict fase 3 · esse ±40% é defesa extra pros
    // casos packSize absorveu no name match mas edge DB inconsistency.
    function clusterUnitPricePlausible(cluster) {
      const prices = [cluster.canonical, ...cluster.duplicates]
        .map((m) => m.minPrice)
        .filter((p) => typeof p === 'number' && p > 0);
      if (prices.length < 2) return true; // insuficiente pra julgar
      const min = Math.min(...prices);
      const max = Math.max(...prices);
      return max / min <= 1.4;
    }

    const clusters = [];
    let splitSameSuper = 0;
    let rejectedSingleSuper = 0;
    let rejectedPriceImplausible = 0;
    for (const raw of rawClusters) {
      // Fix 1: dedupe member-por-super (partir union-find). Se cluster
      // original tinha duplicatas intra-super, split preserva só 1 por
      // super pra manter invariant cross-super.
      const originalSupers = new Set(
        [raw.canonical, ...raw.duplicates].flatMap((m) => m.superSlugs ?? []),
      );
      const hadDup =
        [raw.canonical, ...raw.duplicates].length > originalSupers.size;
      const split = splitClusterOneMemberPerSuper(raw);
      if (!split) {
        rejectedSingleSuper += 1;
        continue;
      }
      if (hadDup) splitSameSuper += 1;
      if (!clusterUnitPricePlausible(split)) {
        rejectedPriceImplausible += 1;
        continue;
      }
      clusters.push(split);
    }
    clusters.sort((a, b) => b.size - a.size);

    console.log(
      `\n[S266b fixes] Split same-super duplicatas: ${splitSameSuper} · Rejected single-super pós-split: ${rejectedSingleSuper} · Rejected unit-price >40%: ${rejectedPriceImplausible}`,
    );

    const totalDuplicates = clusters.reduce((s, c) => s + c.duplicates.length, 0);
    console.log(`\nClusters N>=2: ${clusters.length}`);
    console.log(`Duplicates a linkar: ${totalDuplicates}`);
    if (clusters.length > 0) {
      const avg = totalDuplicates / clusters.length + 1;
      console.log(`Avg cluster size: ${avg.toFixed(2)}`);
    }

    // Histogram
    const histo = new Map();
    for (const c of clusters) histo.set(c.size, (histo.get(c.size) ?? 0) + 1);
    if (histo.size > 0) {
      console.log('\nHistogram size → #clusters:');
      for (const size of [...histo.keys()].sort((a, b) => a - b)) {
        console.log(`  size=${size}: ${histo.get(size)}`);
      }
    }

    // Sprint 266 (ADR 0077): dedupe visual pra output. DB tem produtos
    // mesmo nome+brand+size diferente id (sync criou SKU duplicado) —
    // cluster inclui 2 vezes. No apply isso é benigno (updateMany
    // idempotente), mas visualmente infla sample. Filtrar por
    // (name|brand|size) show-once pra Boss revisar.
    function dedupeMembersForSample(members) {
      const seen = new Set();
      const out = [];
      for (const m of members) {
        const sz = effectiveSize(m.name, m.packageSize, m.packageUnit);
        const szKey = sz ? `${sz.value}${sz.unit}×${sz.pack}` : '∅';
        const key = `${(m.name ?? '').toLowerCase().trim()}|${(m.brand ?? '').toLowerCase()}|${szKey}`;
        if (seen.has(key)) continue;
        seen.add(key);
        out.push(m);
      }
      return out;
    }

    // Sprint 266b (Boss VETO fix 4): print product_id + price por
    // member sample pra Boss auditar cross-super vs same-super + pack
    // consistency. formato: id prefix[:8] · superSlugs · €price.
    function memberLine(m) {
      const sz = effectiveSize(m.name, m.packageSize, m.packageUnit);
      const szStr = sz ? `${sz.value}${sz.unit}${sz.pack > 1 ? `×${sz.pack}` : ''}` : '∅';
      const priceStr =
        typeof m.minPrice === 'number' && m.minPrice > 0
          ? `€${m.minPrice.toFixed(2)}`
          : '€?';
      const superStr = (m.superSlugs ?? []).join(',') || '∅';
      return `${m.id.slice(0, 10)} @${superStr} ${priceStr} · "${m.name}" [${m.brand ?? '∅'}|${szStr}]`;
    }

    // Sample QA — Sprint 259: nomes COMPLETOS (sem slice).
    const SAMPLE = parseInt(process.env.SAMPLE_CLUSTERS ?? String(sample), 10);
    console.log(`\nSample clusters (${Math.min(SAMPLE, clusters.length)}/${clusters.length}):`);
    console.log('-'.repeat(72));
    for (const c of clusters.slice(0, SAMPLE)) {
      console.log(`  cluster=${c.size} canonical: ${memberLine(c.canonical)}`);
      for (const d of dedupeMembersForSample(c.duplicates)) {
        console.log(`     → ${memberLine(d)}`);
      }
    }

    // Sprint 259 — section dedicada "Clusters N>2" (atenção extra pra Boss).
    const bigClusters = clusters.filter((c) => c.size > 2);
    if (bigClusters.length > 0) {
      console.log(`\n⚠️  Clusters N>2 (revisar manualmente · ${bigClusters.length}):`);
      console.log('-'.repeat(72));
      for (const c of bigClusters) {
        console.log(`  cluster=${c.size} canonical: ${memberLine(c.canonical)}`);
        for (const d of dedupeMembersForSample(c.duplicates)) {
          console.log(`     → ${memberLine(d)}`);
        }
      }
    }

    // S266b: clusters array já foi filtrado (same-super + price). As
    // métricas finais usam `clusters.length` e `totalDuplicates` declarados
    // acima (linha ~630), já computados pós-filter.

    // Sprint 259 — métrica final: links novos projetados + % multi-mercado
    // pós-apply hipotético.
    console.log('\nMétrica S259 (projeção dry-run):');
    console.log('-'.repeat(72));
    console.log(`  Links novos projetados: ${totalDuplicates}`);
    if (baseline.totalActive > 0) {
      const projectedMulti = baseline.totalMulti + totalDuplicates;
      const projectedPct = (projectedMulti / baseline.totalActive) * 100;
      const basePct = (baseline.totalMulti / baseline.totalActive) * 100;
      const delta = projectedPct - basePct;
      console.log(
        `  % multi-mercado: ${basePct.toFixed(1)}% → ${projectedPct.toFixed(1)}% (+${delta.toFixed(1)} pts)`,
      );
    }

    if (!apply) {
      console.log('\n--dry-run: Nenhuma mudança gravada. Para aplicar: --apply');
      return;
    }

    // APPLY
    let linked = 0;
    for (const cluster of clusters) {
      const duplicateIds = cluster.duplicates.map((d) => d.id);
      if (duplicateIds.length === 0) continue;
      const r = await prisma.product.updateMany({
        where: {
          id: { in: duplicateIds },
          canonicalProductId: null,
          deletedAt: null,
        },
        data: { canonicalProductId: cluster.canonical.id },
      });
      linked += r.count;
    }
    console.log(`\n✅ Apply concluído. ${linked} duplicates linkados em ${clusters.length} clusters.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
