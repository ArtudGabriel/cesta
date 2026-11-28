#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 250b SPIKE (ADR 0054 Caminho 2) — OCR.space API free tier.
 *
 * NÃO É CÓDIGO DE PRODUÇÃO. Boss precisa autorizar user cadastrar conta
 * OCR.space (email, sem billing) e gerar API key antes desse script rodar
 * com dados reais. Se Boss optar por research-only, este script fica como
 * documentação de como o experimento seria.
 *
 * Uso:
 *   OCRSPACE_API_KEY=xxx node scripts/ocr-spike-ocrspace.mjs
 *   OCRSPACE_API_KEY=xxx node scripts/ocr-spike-ocrspace.mjs --filter=froiz
 *   OCRSPACE_API_KEY=xxx node scripts/ocr-spike-ocrspace.mjs --out=spike-ocrspace.md
 *
 * API docs: https://ocr.space/ocrapi
 * Free tier: 25 000 req/mês · payload ≤ 1 MB · lang=spa · engine 2 recomendado
 * pra receipts.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const FIXTURES_DIR = resolve(ROOT, 'test-fixtures', 'ocr');
const GROUND_TRUTH = resolve(FIXTURES_DIR, 'ground-truth.json');

const API_URL = 'https://api.ocr.space/parse/image';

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
  return null;
}
function fmt(v) {
  return v == null ? '∅' : typeof v === 'number' ? v.toFixed(2) : String(v);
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

async function callOcrSpace(apiKey, path) {
  const buf = readFileSync(path);
  const form = new FormData();
  form.append('language', 'spa');
  form.append('OCREngine', '2');
  form.append('isTable', 'false');
  form.append('scale', 'true');
  form.append('detectOrientation', 'true');
  form.append('file', new Blob([buf]), basename(path));
  const res = await fetch(API_URL, {
    method: 'POST',
    headers: { apikey: apiKey },
    body: form,
  });
  const data = await res.json();
  if (!res.ok || data.IsErroredOnProcessing) {
    throw new Error(
      `OCR.space ${res.status}: ${data.ErrorMessage?.join?.('; ') ?? JSON.stringify(data).slice(0, 200)}`,
    );
  }
  const text = (data.ParsedResults ?? [])
    .map((r) => r.ParsedText ?? '')
    .join('\n');
  return { text, raw: data };
}

async function main() {
  const { filter, out } = parseArgs();
  const apiKey = process.env.OCRSPACE_API_KEY?.trim();
  if (!apiKey) {
    console.error('OCRSPACE_API_KEY não setado. Defina via env antes de rodar.');
    console.error('Signup grátis: https://ocr.space/ocrapi (25k req/mês · sem billing).');
    process.exit(1);
  }
  if (!existsSync(GROUND_TRUTH)) {
    console.error('ground-truth.json ausente em test-fixtures/ocr/.');
    process.exit(1);
  }
  const tickets = JSON.parse(readFileSync(GROUND_TRUTH, 'utf8'));
  const subset = filter ? tickets.filter((t) => t.file.includes(filter)) : tickets;
  if (subset.length === 0) {
    console.log('Nenhum ticket.');
    process.exit(0);
  }

  const rows = [];
  for (const t of subset) {
    const p = resolve(FIXTURES_DIR, t.file);
    if (!existsSync(p)) {
      console.warn(`skip ausente: ${t.file}`);
      continue;
    }
    const start = Date.now();
    try {
      const { text } = await callOcrSpace(apiKey, p);
      const totalGot = detectTotal(text);
      const dateGot = detectDate(text);
      const ms = Date.now() - start;
      const totalOk =
        t.total != null && totalGot != null && Math.abs(totalGot - t.total) < 0.01;
      const dateOk = dateGot === t.purchaseDate;
      rows.push({
        file: t.file,
        totalGot,
        totalExp: t.total,
        totalOk,
        dateGot,
        dateExp: t.purchaseDate,
        dateOk,
        ms,
      });
      process.stderr.write(
        `${t.file} total=${fmt(totalGot)}/${fmt(t.total)} ${totalOk ? '✓' : '✗'} · date=${dateGot ?? '∅'}/${t.purchaseDate ?? '∅'} ${dateOk ? '✓' : '✗'} · ${ms}ms\n`,
      );
    } catch (e) {
      rows.push({ file: t.file, error: e.message, ms: Date.now() - start });
      process.stderr.write(`${t.file} ERROR ${e.message}\n`);
    }
  }

  const lines = [];
  lines.push('# Spike S250b Caminho 2 — OCR.space API free\n');
  lines.push(`Tickets: ${subset.length}\n`);
  lines.push('| ticket | total got/exp | date got/exp | ms |');
  lines.push('|--------|---------------|--------------|-----|');
  for (const r of rows) {
    if (r.error) {
      lines.push(`| ${r.file} | ERROR | — | ${r.ms} |`);
      continue;
    }
    lines.push(
      `| ${r.file} | ${fmt(r.totalGot)}/${fmt(r.totalExp)} ${r.totalOk ? '✓' : '✗'} | ${r.dateGot ?? '∅'}/${r.dateExp ?? '∅'} ${r.dateOk ? '✓' : '✗'} | ${r.ms} |`,
    );
  }
  const okTotal = rows.filter((r) => !r.error && r.totalOk).length;
  const okDate = rows.filter((r) => !r.error && r.dateOk).length;
  const n = rows.filter((r) => !r.error).length;
  lines.push(
    `\n**Agregado:** total ${okTotal}/${n} (${n ? ((okTotal / n) * 100).toFixed(0) : 0}%) · date ${okDate}/${n} (${n ? ((okDate / n) * 100).toFixed(0) : 0}%)\n`,
  );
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
