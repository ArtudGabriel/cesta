#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 250 (ADR 0053 · Boss escolha D 2026-11-28 OCR nota fiscal real).
 *
 * Benchmark harness empírico: rodar Tesseract.js + sharp preprocessing
 * sobre test-fixtures/ocr/*.{jpg,png,...} comparando contra o gabarito
 * manual em test-fixtures/ocr/ground-truth.json. Imprime tabela markdown
 * com acerto por ticket · por combinação (preprocess × PSM). Serve pra
 * decidir o default do OcrService prod + populate PR body com métrica
 * ANTES / DEPOIS.
 *
 * Pipeline por ticket:
 *   for aggressive in [false, true]:
 *     for psm in [4, 6]:
 *       1. sharp rotate + grayscale + normalize + [aggressive: linear+threshold+median]
 *          + resize (downscale > 2000 · upscale < 1500 se aggressive).
 *       2. tesseract.js createWorker('spa') · setParameters PSM · recognize.
 *       3. parseReceipt(rawText) via scripts-local copia (ESM import de
 *          JS compilado seria ideal, mas receipt-parser.ts fica em TS no
 *          cesta-api — aqui a função é re-implementada minimal · se for
 *          divergir, reimplantar via compilação tsc OU ts-node).
 *       4. compara total/date/items_count com ground-truth.
 *
 * Uso offline por QA (tickets reais NÃO commitados):
 *   node scripts/ocr-benchmark.mjs
 *   node scripts/ocr-benchmark.mjs --filter=froiz
 *   node scripts/ocr-benchmark.mjs --psm=6 --aggressive
 *   node scripts/ocr-benchmark.mjs --out=benchmark.md
 *
 * Sprint 250c (ADR 0060) — spike crop top/bottom:
 *   --crop-header=10 --crop-footer=15      # % altura descartada antes OCR
 *   --rawtext=./tmp/ocr-raw                # dump rawText por combo em disco
 *
 * Tickets em `test-fixtures/ocr/*.jpg|png` (gitignored) + gabarito em
 * `test-fixtures/ocr/ground-truth.json`.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import process from 'node:process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const FIXTURES_DIR = resolve(ROOT, 'test-fixtures', 'ocr');
const GROUND_TRUTH = resolve(FIXTURES_DIR, 'ground-truth.json');

const require_ = createRequire(resolve(ROOT, 'cesta-api', 'package.json'));

function parseArgs() {
  const args = process.argv.slice(2);
  const getStr = (name) => {
    const prefix = `--${name}=`;
    const found = args.find((a) => a.startsWith(prefix));
    return found ? found.slice(prefix.length) : null;
  };
  const getInt = (name) => {
    const v = getStr(name);
    if (v == null) return null;
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : null;
  };
  return {
    filter: getStr('filter'),
    onlyPsm: getInt('psm'),
    onlyAggressive: args.includes('--aggressive')
      ? true
      : args.includes('--no-aggressive')
        ? false
        : null,
    out: getStr('out'),
    // Sprint 250c (ADR 0060): crop top/bottom spike.
    cropHeaderPct: getInt('crop-header'),
    cropFooterPct: getInt('crop-footer'),
    // Dump rawText por combo (diagnóstico ticket 55,40).
    rawtextDir: getStr('rawtext'),
  };
}

function loadGroundTruth() {
  if (!existsSync(GROUND_TRUTH)) {
    console.error(
      `ground-truth.json não encontrado em ${GROUND_TRUTH}. Veja test-fixtures/ocr/README.md.`,
    );
    process.exit(1);
  }
  const raw = readFileSync(GROUND_TRUTH, 'utf8');
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    console.error('ground-truth.json deve ser array de objetos.');
    process.exit(1);
  }
  return parsed;
}

// Mini parser inline — espelha cesta-api/src/modules/receipts/receipt-parser.ts
// sem dependência de TS compilation. Se o parser real divergir, atualizar aqui.
const PRICE_END_REGEX = /(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu)?\s*[.\-·]?\s*$/i;
const DATE_REGEX = /(\d{2})[\/\-.](\d{2})[\/\-.](\d{2,4})/;
const TOTAL_LINE =
  /(?<!sub)(?:t[o0g]tal|t[1i]tal|totai|importe\s+t[o0]tal)(?!idad)\b[^0-9]*?(\d{1,4}[.,]\d{2})/i;
// Sprint 250 (Boss probe 2026-11-30 PR #240 · decisão A expandida):
// fallback chain. Espelha cesta-api/src/modules/receipts/receipt-parser.ts.
const TOTAL_NOISY_LINE =
  /\b(?:sintal|cintal|sintai|cintai)\b[^0-9]*?(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
const TARJETA_LINE =
  /\b(?:tarjetas?|otarjetas?|otariet[aer]+)(?:\s+(?:bancaria|tef|ter))?\b[^0-9]{0,20}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
const IMPORTE_LINE =
  /\bimporte\b(?!\s+t[o0]tal)(?!idad)[^0-9]{0,15}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
const EFECTIVO_LINE =
  /\b(?:efectivo|efrectivo|efrecti|efrectos|efreos|efrees|efectos|efres)\b[^0-9]{0,20}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
const ENTREGA_LINE =
  /\bentrega(?:do)?\b[^0-9]{0,20}(\d{1,4}[.,]\d{2})\s*(?:€|eur|eu|e\b)?/i;
const PAYMENT_LINES = [TARJETA_LINE, IMPORTE_LINE, EFECTIVO_LINE, ENTREGA_LINE];
const PAYMENT_EXCLUDE_RE = /\b(?:subtotal|base|cuota)\b/i;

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
  // Sprint 250 Boss decisão A 2026-11-30: MAX across TOTAL + payment.
  const lines = text.split(/\r?\n/);
  const isValid = (n) => Number.isFinite(n) && n > 0 && n < 100000;
  const candidates = [];
  for (const line of lines) {
    if (PAYMENT_EXCLUDE_RE.test(line)) continue;
    for (const re of [TOTAL_LINE, TOTAL_NOISY_LINE, ...PAYMENT_LINES]) {
      const m = line.match(re);
      if (m) {
        const n = toNumber(m[1]);
        if (isValid(n)) candidates.push(n);
      }
    }
  }
  if (candidates.length === 0) return null;
  return Math.max(...candidates);
}
function countItems(text) {
  let n = 0;
  for (const line of text.split(/\r?\n/)) {
    const cleaned = line.trim();
    if (cleaned.length < 4) continue;
    if (/subtotal|total|iva\b|efectivo|tarjeta|cambio|cnif|c\.i\.f|cif:|^gracias/i.test(cleaned))
      continue;
    const pm = cleaned.match(PRICE_END_REGEX);
    if (!pm) continue;
    const total = toNumber(pm[1]);
    if (!Number.isFinite(total) || total <= 0 || total > 9999) continue;
    const nameRegion = cleaned.slice(0, cleaned.length - pm[0].length).trim();
    if (nameRegion.length < 3 || /^[\d\s.,]+$/.test(nameRegion)) continue;
    n += 1;
  }
  return n;
}

async function runCombo(
  sharp,
  tesseract,
  ticketPath,
  { aggressive, psm, cropHeaderPct = 0, cropFooterPct = 0 },
) {
  // Preprocess
  const base = sharp(ticketPath).rotate().grayscale().normalize();
  const meta = await base.metadata();
  const width = meta.width ?? 0;
  const height = meta.height ?? 0;
  // Sprint 250c: crop opt-in ANTES do resize pra não amplificar ruído.
  let cropApplied = false;
  if ((cropHeaderPct > 0 || cropFooterPct > 0) && height > 0) {
    let h = Math.max(0, Math.min(30, cropHeaderPct));
    let f = Math.max(0, Math.min(30, cropFooterPct));
    if (h + f > 50) {
      const scale = 50 / (h + f);
      h = Math.floor(h * scale);
      f = Math.floor(f * scale);
    }
    const top = Math.floor((h / 100) * height);
    const bottom = Math.floor((f / 100) * height);
    const newHeight = height - top - bottom;
    if (newHeight > 0) {
      base.extract({ left: 0, top, width, height: newHeight });
      cropApplied = true;
    }
  }
  if (width > 2000) base.resize({ width: 2000 });
  else if (aggressive && width && width < 1500)
    base.resize({ width: 1500, kernel: 'lanczos3' });
  if (aggressive) base.linear(1.3, -40).threshold(170).median(1);
  const buf = await base.toBuffer();

  // Tesseract
  const worker = await tesseract.createWorker('spa');
  await worker.setParameters({
    tessedit_pageseg_mode: psm === 4 ? '4' : '6',
  });
  const res = await worker.recognize(buf);
  await worker.terminate();
  const text = res.data.text ?? '';

  return {
    text,
    total: detectTotal(text),
    date: detectDate(text),
    itemsCount: countItems(text),
    widthBefore: width,
    heightBefore: height,
    cropApplied,
  };
}

function withinCents(actual, expected) {
  if (actual == null || expected == null) return actual === expected;
  return Math.abs(actual - expected) < 0.01;
}

function fmtTotal(v) {
  return v == null ? '∅' : v.toFixed(2);
}

async function main() {
  const {
    filter,
    onlyPsm,
    onlyAggressive,
    out,
    cropHeaderPct,
    cropFooterPct,
    rawtextDir,
  } = parseArgs();
  const tickets = loadGroundTruth();
  if (tickets.length === 0) {
    console.log(
      '⚠️  ground-truth.json vazio. QA preencha conforme test-fixtures/ocr/README.md.',
    );
    process.exit(0);
  }
  const subset = filter
    ? tickets.filter((t) => t.file.includes(filter))
    : tickets;
  if (subset.length === 0) {
    console.log(`Nenhum ticket matched --filter=${filter}`);
    process.exit(0);
  }

  const sharp = require_('sharp');
  const tesseract = require_('tesseract.js');

  const aggressiveSet =
    onlyAggressive === null ? [false, true] : [onlyAggressive];
  const psmSet = onlyPsm ? [onlyPsm] : [4, 6];

  const rows = [];
  for (const ticket of subset) {
    const ticketPath = resolve(FIXTURES_DIR, ticket.file);
    if (!existsSync(ticketPath)) {
      console.warn(`⚠️  Ticket ausente em disco: ${ticket.file} (skip)`);
      continue;
    }
    for (const aggressive of aggressiveSet) {
      for (const psm of psmSet) {
        process.stderr.write(
          `→ ${ticket.file} · aggressive=${aggressive} · psm=${psm}  `,
        );
        const start = Date.now();
        try {
          const r = await runCombo(sharp, tesseract, ticketPath, {
            aggressive,
            psm,
            cropHeaderPct: cropHeaderPct ?? 0,
            cropFooterPct: cropFooterPct ?? 0,
          });
          const ms = Date.now() - start;
          // Sprint 250c: dump rawText opt-in pra diagnóstico ticket longo.
          if (rawtextDir) {
            const slug = ticket.file
              .replace(/\s+/g, '_')
              .replace(/[()]/g, '')
              .replace(/\.(jpe?g|png)$/i, '');
            const tag = `agg${aggressive ? 1 : 0}_psm${psm}_ch${
              cropHeaderPct ?? 0
            }_cf${cropFooterPct ?? 0}`;
            const outPath = resolve(rawtextDir, `${slug}_${tag}.txt`);
            writeFileSync(outPath, r.text ?? '', 'utf8');
          }
          const totalOk = withinCents(r.total, ticket.total);
          const dateOk = r.date === ticket.purchaseDate;
          const itemsOk =
            typeof ticket.itemsCount === 'number' &&
            Math.abs(r.itemsCount - ticket.itemsCount) <= 1;
          rows.push({
            file: ticket.file,
            aggressive,
            psm,
            total: r.total,
            expectedTotal: ticket.total,
            totalOk,
            date: r.date,
            expectedDate: ticket.purchaseDate,
            dateOk,
            items: r.itemsCount,
            expectedItems: ticket.itemsCount ?? null,
            itemsOk,
            ms,
            widthBefore: r.widthBefore,
          });
          process.stderr.write(
            `total=${fmtTotal(r.total)}/${fmtTotal(ticket.total)} ${totalOk ? '✓' : '✗'} · date=${r.date ?? '∅'} ${dateOk ? '✓' : '✗'} · items=${r.itemsCount}/${ticket.itemsCount ?? '?'} · ${ms}ms\n`,
          );
        } catch (e) {
          rows.push({
            file: ticket.file,
            aggressive,
            psm,
            error: e.message,
            ms: Date.now() - start,
          });
          process.stderr.write(`ERROR ${e.message}\n`);
        }
      }
    }
  }

  // Report
  const lines = [];
  lines.push('# Sprint 250 — OCR benchmark\n');
  lines.push(`Tickets: ${subset.length} · combos por ticket: ${aggressiveSet.length * psmSet.length}\n`);
  lines.push('| ticket | aggressive | psm | total (got/exp) | date | items (got/exp) | ms |');
  lines.push('|--------|------------|-----|-----------------|------|-----------------|-----|');
  for (const r of rows) {
    if (r.error) {
      lines.push(
        `| ${r.file} | ${r.aggressive} | ${r.psm} | ERROR | — | — | ${r.ms} |`,
      );
      continue;
    }
    const totalCell = `${fmtTotal(r.total)}/${fmtTotal(r.expectedTotal)} ${r.totalOk ? '✓' : '✗'}`;
    const dateCell = `${r.date ?? '∅'}/${r.expectedDate ?? '∅'} ${r.dateOk ? '✓' : '✗'}`;
    const itemsCell = `${r.items}/${r.expectedItems ?? '?'} ${r.itemsOk ? '✓' : '✗'}`;
    lines.push(
      `| ${r.file} | ${r.aggressive} | ${r.psm} | ${totalCell} | ${dateCell} | ${itemsCell} | ${r.ms} |`,
    );
  }

  // Agregado por combo
  lines.push('\n## Agregado (acerto total)\n');
  lines.push('| aggressive | psm | total certo | date certa | items ±1 | n |');
  lines.push('|------------|-----|-------------|------------|----------|---|');
  for (const aggressive of aggressiveSet) {
    for (const psm of psmSet) {
      const bucket = rows.filter(
        (r) => !r.error && r.aggressive === aggressive && r.psm === psm,
      );
      if (bucket.length === 0) continue;
      const totalOk = bucket.filter((r) => r.totalOk).length;
      const dateOk = bucket.filter((r) => r.dateOk).length;
      const itemsOk = bucket.filter((r) => r.itemsOk).length;
      const n = bucket.length;
      const pct = (v) => `${v}/${n} (${((v / n) * 100).toFixed(0)}%)`;
      lines.push(
        `| ${aggressive} | ${psm} | ${pct(totalOk)} | ${pct(dateOk)} | ${pct(itemsOk)} | ${n} |`,
      );
    }
  }
  lines.push('');
  lines.push('DoD Boss: total certo em ≥80% test set.');

  const report = lines.join('\n');
  if (out) {
    writeFileSync(out, report, 'utf8');
    console.error(`\nRelatório gravado em ${out}`);
  } else {
    console.log('\n' + report);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
