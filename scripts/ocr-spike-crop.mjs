#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 250b SPIKE (ADR 0054 Caminho 3) — Tesseract crop região de interesse
 * por layout de mercado.
 *
 * NÃO É CÓDIGO DE PRODUÇÃO. Script de spike comparativo, rodado offline por
 * Dev/QA pra popular a tabela ADR 0054. Não é importado por cesta-api nem
 * muda o fluxo prod em nenhum ponto.
 *
 * Pipeline:
 *   1. Primeira passada Tesseract full-image → detecta supermarketSlug pelo
 *      header (usa heurística do receipt-parser produção).
 *   2. Lookup REGION_LAYOUTS[slug] → (x, y, w, h) relativos (0-1) pra região
 *      TOTAL e região DATA.
 *   3. sharp crop(região) + aggressive preprocess + upscale 2x pra texto maior.
 *   4. Tesseract run em cada região isolada → extrai só total e date.
 *   5. Compara com ground-truth em test-fixtures/ocr/ground-truth.json.
 *
 * Uso:
 *   node scripts/ocr-spike-crop.mjs
 *   node scripts/ocr-spike-crop.mjs --filter=froiz
 *   node scripts/ocr-spike-crop.mjs --out=spike-crop.md
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import process from 'node:process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const FIXTURES_DIR = resolve(ROOT, 'test-fixtures', 'ocr');
const GROUND_TRUTH = resolve(FIXTURES_DIR, 'ground-truth.json');
const require_ = createRequire(resolve(ROOT, 'cesta-api', 'package.json'));

// Heurística layout por mercado — observado em tickets reais.
// Coords relativos (0-1) ao bounding box full image.
// { x, y, w, h } — top-left origin.
const REGION_LAYOUTS = {
  froiz: {
    total: { x: 0.4, y: 0.75, w: 0.6, h: 0.2 },
    date: { x: 0.0, y: 0.05, w: 1.0, h: 0.15 },
  },
  mercadona: {
    total: { x: 0.0, y: 0.78, w: 1.0, h: 0.15 },
    date: { x: 0.0, y: 0.1, w: 1.0, h: 0.15 },
  },
  dia: {
    total: { x: 0.35, y: 0.77, w: 0.65, h: 0.18 },
    date: { x: 0.0, y: 0.0, w: 1.0, h: 0.1 },
  },
  default: {
    total: { x: 0.0, y: 0.72, w: 1.0, h: 0.25 },
    date: { x: 0.0, y: 0.0, w: 1.0, h: 0.2 },
  },
};

const SUPERMARKET_KEYWORDS = [
  { slug: 'mercadona', patterns: [/mercadona/i, /hacendado/i] },
  { slug: 'carrefour', patterns: [/carrefour/i] },
  { slug: 'alcampo', patterns: [/alcampo/i, /auchan/i] },
  { slug: 'lidl', patterns: [/\blidl\b/i] },
  { slug: 'froiz', patterns: [/froiz/i] },
  { slug: 'dia', patterns: [/^\s*dia\b/im, /super\s*dia/i] },
  { slug: 'aldi', patterns: [/\baldi\b/i] },
];

function detectSupermarket(text) {
  const head = text.slice(0, 500);
  for (const e of SUPERMARKET_KEYWORDS)
    if (e.patterns.some((p) => p.test(head))) return e.slug;
  return null;
}

const DATE_REGEX = /(\d{2})[\/\-.](\d{2})[\/\-.](\d{2,4})/;
const TOTAL_LINE =
  /(?<!sub)(?:t[o0g]tal|t[1i]tal|totai|importe\s+t[o0]tal)(?!idad)\b[^0-9]*?(\d{1,4}[.,]\d{2})/i;

function toNumber(raw) {
  return parseFloat(raw.replace(/\./g, '').replace(',', '.'));
}
function detectDate(text) {
  const m = text.match(DATE_REGEX);
  if (!m) return null;
  const d = parseInt(m[1], 10);
  const mo = parseInt(m[2], 10);
  let y = parseInt(m[3], 10);
  if (y < 100) y += 2000;
  if (d < 1 || d > 31 || mo < 1 || mo > 12 || y < 2015 || y > 2100) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return Number.isNaN(dt.getTime()) ? null : dt.toISOString().slice(0, 10);
}
function detectTotal(text) {
  const lines = text.split(/\r?\n/);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const m = lines[i].match(TOTAL_LINE);
    if (m) return toNumber(m[1]);
  }
  // Fallback: região total contém só um número no formato preço — pega último.
  const prices = [...text.matchAll(/(\d{1,4}[.,]\d{2})/g)];
  if (prices.length > 0) return toNumber(prices[prices.length - 1][1]);
  return null;
}

async function tesseractRecognize(tesseract, buffer, psm = '6') {
  const worker = await tesseract.createWorker('spa');
  await worker.setParameters({ tessedit_pageseg_mode: psm });
  const res = await worker.recognize(buffer);
  await worker.terminate();
  return res.data.text ?? '';
}

async function preprocess(sharp, path, crop = null, upscaleTo = null) {
  let img = sharp(path).rotate().grayscale().normalize();
  const meta = await img.metadata();
  if (crop && meta.width && meta.height) {
    const x = Math.floor(crop.x * meta.width);
    const y = Math.floor(crop.y * meta.height);
    const w = Math.floor(crop.w * meta.width);
    const h = Math.floor(crop.h * meta.height);
    img = img.extract({ left: x, top: y, width: w, height: h });
  }
  if (upscaleTo) img = img.resize({ width: upscaleTo, kernel: 'lanczos3' });
  // aggressive preprocess (Sprint 250 default ON pra regions com pouco texto)
  img = img.linear(1.3, -40).threshold(170).median(1);
  return img.toBuffer();
}

function parseArgs() {
  const args = process.argv.slice(2);
  const getStr = (n) => {
    const p = `--${n}=`;
    const f = args.find((a) => a.startsWith(p));
    return f ? f.slice(p.length) : null;
  };
  return { filter: getStr('filter'), out: getStr('out') };
}

function fmt(v) {
  return v == null ? '∅' : typeof v === 'number' ? v.toFixed(2) : String(v);
}

async function main() {
  const { filter, out } = parseArgs();
  if (!existsSync(GROUND_TRUTH)) {
    console.error('ground-truth.json ausente.');
    process.exit(1);
  }
  const tickets = JSON.parse(readFileSync(GROUND_TRUTH, 'utf8'));
  const subset = filter ? tickets.filter((t) => t.file.includes(filter)) : tickets;
  if (subset.length === 0) {
    console.log('Sem tickets.');
    process.exit(0);
  }

  const sharp = require_('sharp');
  const tesseract = require_('tesseract.js');

  const rows = [];
  for (const t of subset) {
    const p = resolve(FIXTURES_DIR, t.file);
    if (!existsSync(p)) {
      console.warn(`skip ausente: ${t.file}`);
      continue;
    }
    const start = Date.now();
    try {
      // Passo 1: full image slug detect
      const fullBuf = await preprocess(sharp, p, null, null);
      const fullText = await tesseractRecognize(tesseract, fullBuf, '6');
      const slug = detectSupermarket(fullText);
      const layout = REGION_LAYOUTS[slug] || REGION_LAYOUTS.default;

      // Passo 2: crop total region · upscale 1200 pra forçar glifo maior
      const totalBuf = await preprocess(sharp, p, layout.total, 1200);
      const totalText = await tesseractRecognize(tesseract, totalBuf, '6');
      const totalGot = detectTotal(totalText);

      // Passo 3: crop date region · upscale 1200
      const dateBuf = await preprocess(sharp, p, layout.date, 1200);
      const dateText = await tesseractRecognize(tesseract, dateBuf, '6');
      const dateGot = detectDate(dateText);

      const ms = Date.now() - start;
      const totalOk =
        t.total != null && totalGot != null && Math.abs(totalGot - t.total) < 0.01;
      const dateOk = dateGot === t.purchaseDate;
      rows.push({
        file: t.file,
        slug,
        totalGot,
        totalExp: t.total,
        totalOk,
        dateGot,
        dateExp: t.purchaseDate,
        dateOk,
        ms,
      });
      process.stderr.write(
        `${t.file} [${slug || '∅'}] total=${fmt(totalGot)}/${fmt(t.total)} ${totalOk ? '✓' : '✗'} · date=${dateGot ?? '∅'}/${t.purchaseDate ?? '∅'} ${dateOk ? '✓' : '✗'} · ${ms}ms\n`,
      );
    } catch (e) {
      rows.push({ file: t.file, error: e.message, ms: Date.now() - start });
      process.stderr.write(`${t.file} ERROR ${e.message}\n`);
    }
  }

  const lines = [];
  lines.push('# Spike S250b Caminho 3 — Tesseract crop\n');
  lines.push(`Tickets: ${subset.length}\n`);
  lines.push('| ticket | slug | total got/exp | date got/exp | ms |');
  lines.push('|--------|------|---------------|--------------|-----|');
  for (const r of rows) {
    if (r.error) {
      lines.push(`| ${r.file} | ∅ | ERROR | — | ${r.ms} |`);
      continue;
    }
    lines.push(
      `| ${r.file} | ${r.slug ?? '∅'} | ${fmt(r.totalGot)}/${fmt(r.totalExp)} ${r.totalOk ? '✓' : '✗'} | ${r.dateGot ?? '∅'}/${r.dateExp ?? '∅'} ${r.dateOk ? '✓' : '✗'} | ${r.ms} |`,
    );
  }
  const okTotal = rows.filter((r) => !r.error && r.totalOk).length;
  const okDate = rows.filter((r) => !r.error && r.dateOk).length;
  const n = rows.filter((r) => !r.error).length;
  lines.push(`\n**Agregado:** total ${okTotal}/${n} (${n ? ((okTotal / n) * 100).toFixed(0) : 0}%) · date ${okDate}/${n} (${n ? ((okDate / n) * 100).toFixed(0) : 0}%)\n`);
  lines.push('DoD Boss ≥80 % total certo.');

  const report = lines.join('\n');
  if (out) {
    writeFileSync(out, report, 'utf8');
    console.error(`Relatório gravado em ${out}`);
  } else {
    console.log('\n' + report);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
