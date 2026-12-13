#!/usr/bin/env node
/* Prove every queued URL resolves before it ever costs a CI run.

   A dead link (removed, private, region-locked) fails the same way a 429 does
   from the runner's point of view, so the queue should never carry one. This
   simulates a download for each URL from a normal connection and splits the
   selection into `verified` (keep) and `dead` (prune), recording why.

   Usage
     node scripts/verify-urls.mjs --csv catalog-plan/approved.csv \
       --out catalog-plan/verified --jobs 6
*/

import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : true;
}
const CSV = String(arg('csv', 'catalog-plan/approved.csv'));
const OUT = String(arg('out', 'catalog-plan/verified'));
const JOBS = Number(arg('jobs', '6')) || 6;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { field += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else field += character;
      continue;
    }
    if (character === '"') { quoted = true; continue; }
    if (character === ',') { row.push(field); field = ''; continue; }
    if (character === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue; }
    if (character === '\r') continue;
    field += character;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  const [header, ...body] = rows.filter((entry) => entry.length > 1 || entry[0]);
  return body.map((entry) => Object.fromEntries(header.map((key, index) => [key.trim(), entry[index] ?? ''])));
}

function check(url) {
  return new Promise((resolve) => {
    const child = spawn('yt-dlp', [
      '--no-warnings', '--skip-download', '--simulate', '--no-playlist',
      '--sleep-requests', '1',
      url,
    ], { stdio: ['ignore', 'ignore', 'pipe'] });
    let reason = '';
    child.stderr.on('data', (chunk) => { reason += chunk; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); resolve({ ok: false, reason: 'timeout after 60s' }); }, 60000);
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve({ ok: true, reason: '' });
      else {
        const line = reason.split('\n').find((entry) => /(unavailable|private|removed|not available|Sign in|player|403|410|geo|age)/i.test(entry));
        resolve({ ok: false, reason: (line || reason.slice(-160)).trim().slice(0, 120) });
      }
    });
    child.on('error', () => resolve({ ok: false, reason: 'yt-dlp failed to start' }));
  });
}

async function main() {
  const rows = parseCsv(await readFile(CSV, 'utf8')).filter((row) => row.videoId);
  const queue = [...rows];
  const results = new Map();
  let done = 0;
  const started = Date.now();
  const log = (line) => process.stdout.write(line + '\n');

  log(`Verifying ${queue.length} URLs with ${JOBS} workers (residential connection) …`);
  async function worker() {
    for (;;) {
      const row = queue.shift();
      if (!row) return;
      const verdict = await check(row.url || 'https://www.youtube.com/watch?v=' + row.videoId);
      results.set(row.videoId, { row, ...verdict });
      done += 1;
      if (!verdict.ok) {
        log(`  DEAD  ${row.videoId}  ${row.seed} — ${row.title.slice(0, 36)} :: ${verdict.reason}`);
      } else if (done % 250 === 0) {
        const rate = done / ((Date.now() - started) / 1000);
        log(`  … ${done}/${queue.length + done} verified (${rate.toFixed(1)}/s)`);
      }
    }
  }
  await Promise.all(Array.from({ length: JOBS }, worker));

  const verified = [];
  const dead = [];
  for (const entry of results.values()) (entry.ok ? verified : dead).push({ ...entry.row, reason: entry.reason });

  await mkdir(path.dirname(OUT), { recursive: true });
  const columns = ['seed', 'artist', 'title', 'album', 'runtime', 'videoId', 'url', 'score'];
  const serialize = (list, extra) => {
    const header = extra ? [...columns, extra] : columns;
    return header.join(',') + '\n' + list.map((row) => header.map((column) => {
      const value = row[column] ?? '';
      const text = String(value);
      return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
    }).join(',')).join('\n') + '\n';
  };
  await writeFile(OUT + '.csv', serialize(verified), 'utf8');
  await writeFile(OUT + '-dead.csv', serialize(dead, 'reason'), 'utf8');
  await writeFile(OUT + '-urls.txt', verified.map((row) => row.url).join('\n') + '\n', 'utf8');

  const deadByReason = {};
  for (const row of dead) {
    const key = (row.reason || 'unknown').slice(0, 22);
    deadByReason[key] = (deadByReason[key] || 0) + 1;
  }
  log('');
  log(`verified ${verified.length}  ·  dead ${dead.length}  (${(100 * dead.length / rows.length).toFixed(1)}%)`);
  for (const [reason, count] of Object.entries(deadByReason).sort((a, b) => b[1] - a[1]).slice(0, 6)) {
    log(`  ${String(count).padStart(4)}  ${reason}`);
  }
  log('');
  log(`  ${OUT}.csv          the verified selection, ready to dispatch`);
  log(`  ${OUT}-dead.csv     prune these from any future list`);
}

main().catch((error) => {
  process.stderr.write('verify-urls failed: ' + (error?.stack || error) + '\n');
  process.exitCode = 1;
});