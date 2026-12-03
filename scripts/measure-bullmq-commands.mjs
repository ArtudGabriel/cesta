#!/usr/bin/env node
/* eslint-disable no-console */
/**
 * Sprint 257 (ADR 0059) — medir cmds Redis por fila BullMQ.
 *
 * Tira snapshot `INFO commandstats` em ~10 min + conta chaves `bull:<queue>:*`
 * via SCAN. Exporta JSON com delta de cmds no período + size estimado por
 * fila (MEMORY USAGE sample).
 *
 * Boss direction 2026-12-03:
 * - Medir ANTES do deploy (baseline Upstash trajetória 500k cmds/dia).
 * - Medir DEPOIS do deploy (polling cuts: event ≥300s drainDelay,
 *   cron 3600s drainDelay).
 * - Target: <30k cmds/dia · US$2/mês PAYG (OU encaixe no free Render KV).
 *
 * Uso:
 *   REDIS_URL=redis://... node scripts/measure-bullmq-commands.mjs            # 10 min
 *   REDIS_URL=redis://... node scripts/measure-bullmq-commands.mjs --mins=5   # 5 min
 *   REDIS_URL=redis://... node scripts/measure-bullmq-commands.mjs --out=file.json
 *   REDIS_URL=redis://... node scripts/measure-bullmq-commands.mjs --dbsize   # só DBSIZE + size per queue
 *
 * Read-only. Zero writes (só INFO + SCAN + MEMORY USAGE).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const require_ = createRequire(resolve(ROOT, 'cesta-api', 'package.json'));
const IORedis = require_('ioredis');

const QUEUES = [
  'alert-price-check',
  'alert-rule-evaluator',
  'backfill-images',
  'basket-generation',
  'catalog-sync',
  'catalog-sync-manual',
  'grace-reminder',
  'imports',
  'price-alerts',
  'price-correction',
  'receipts',
  'user-cleanup',
];

function parseArgs() {
  const args = process.argv.slice(2);
  const getStr = (n) => {
    const p = `--${n}=`;
    const f = args.find((a) => a.startsWith(p));
    return f ? f.slice(p.length) : null;
  };
  const mins = parseInt(getStr('mins') ?? '10', 10);
  return {
    mins: Number.isFinite(mins) && mins > 0 ? mins : 10,
    out: getStr('out'),
    dbsizeOnly: args.includes('--dbsize'),
  };
}

function loadRedisUrl() {
  if (process.env.REDIS_URL) return process.env.REDIS_URL.trim();
  const envPath = resolve(ROOT, 'cesta-api', '.env');
  const raw = readFileSync(envPath, 'utf8');
  const m = raw.match(/^REDIS_URL=(.+)$/m);
  if (!m) throw new Error('REDIS_URL not found');
  return m[1].replace(/^"|"$/g, '').trim();
}

function parseInfoCommandstats(raw) {
  // Format: cmdstat_set:calls=123,usec=456,usec_per_call=3.7
  const out = {};
  const re = /^cmdstat_([a-z_|]+):calls=(\d+)/i;
  for (const line of raw.split(/\r?\n/)) {
    const m = line.match(re);
    if (m) out[m[1]] = Number(m[2]);
  }
  return out;
}

function sumCalls(stats) {
  return Object.values(stats).reduce((a, b) => a + b, 0);
}

async function dbSizeReport(redis) {
  const dbsize = await redis.dbsize();
  console.error(`[dbsize] total keys: ${dbsize}`);
  const perQueue = {};
  for (const q of QUEUES) {
    const stream = redis.scanStream({ match: `bull:${q}:*`, count: 500 });
    let count = 0;
    let bytes = 0;
    for await (const batch of stream) {
      count += batch.length;
      // Sample first key MEMORY USAGE pra ter noção de size
      if (batch.length > 0 && bytes === 0) {
        try {
          const bytesForFirst = await redis.memory('USAGE', batch[0]);
          if (Number.isFinite(bytesForFirst)) bytes = bytesForFirst;
        } catch (e) {
          // Upstash free tier may not expose MEMORY USAGE
        }
      }
    }
    perQueue[q] = { keys: count, firstKeyBytes: bytes };
    console.error(`  ${q}: ${count} keys · ~${bytes}B first key`);
  }
  return { dbsize, perQueue };
}

async function main() {
  const { mins, out, dbsizeOnly } = parseArgs();
  process.env.REDIS_URL = loadRedisUrl();
  const redis = new IORedis(process.env.REDIS_URL, {
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
  });

  try {
    console.error(
      `[measure] Redis connected · dbsizeOnly=${dbsizeOnly} · mins=${mins}`,
    );

    const dbReport = await dbSizeReport(redis);

    if (dbsizeOnly) {
      const result = { mode: 'dbsize', timestamp: new Date().toISOString(), ...dbReport };
      if (out) writeFileSync(out, JSON.stringify(result, null, 2));
      else console.log(JSON.stringify(result, null, 2));
      return;
    }

    console.error(`[measure] INFO commandstats baseline…`);
    const infoStart = await redis.info('commandstats');
    const statsStart = parseInfoCommandstats(infoStart);
    const callsStart = sumCalls(statsStart);
    console.error(`  total calls at t0: ${callsStart}`);

    console.error(`[measure] sleeping ${mins} min…`);
    await new Promise((r) => setTimeout(r, mins * 60 * 1000));

    const infoEnd = await redis.info('commandstats');
    const statsEnd = parseInfoCommandstats(infoEnd);
    const callsEnd = sumCalls(statsEnd);
    const delta = callsEnd - callsStart;
    const perDay = Math.round((delta / mins) * 60 * 24);
    const monthlyUsd = +((perDay * 30) / 100_000 * 0.2).toFixed(2);
    console.error(
      `  delta ${mins}min: ${delta} cmds · extrapolado/dia: ${perDay} · US$/mês: ${monthlyUsd}`,
    );

    const perCommand = {};
    for (const k of Object.keys(statsEnd)) {
      const diff = (statsEnd[k] ?? 0) - (statsStart[k] ?? 0);
      if (diff > 0) perCommand[k] = diff;
    }
    const sortedCmds = Object.entries(perCommand).sort(([, a], [, b]) => b - a);

    const result = {
      timestamp: new Date().toISOString(),
      durationMins: mins,
      cmdsDelta: delta,
      extrapolatedPerDay: perDay,
      estimatedMonthlyUsd: monthlyUsd,
      targetPerDay: 30000,
      underTarget: perDay < 30000,
      topCommands: sortedCmds.slice(0, 20),
      dbReport,
    };

    if (out) {
      writeFileSync(out, JSON.stringify(result, null, 2));
      console.error(`[measure] saved ${out}`);
    } else {
      console.log(JSON.stringify(result, null, 2));
    }
  } finally {
    redis.disconnect();
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
