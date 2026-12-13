#!/usr/bin/env node
/* Ingest an approved selection from this machine instead of from CI.

   Why this exists: GitHub's runners share datacenter IPs, and YouTube answers
   them with HTTP 429. A measured 25-track batch through the workflow landed
   two files behind thirty rate-limit errors. The same URLs download instantly
   from a normal connection, so the download half belongs here and only the
   result is shipped to the bucket.

   This mirrors the workflow step for step — same yt-dlp arguments, same
   metadata fixer, same `hf buckets sync`, same manifest builder — so a track
   ingested here is indistinguishable from one ingested by CI.

   Usage
     HF_TOKEN=hf_… node scripts/ingest-local.mjs --limit 50
     node scripts/ingest-local.mjs --skip-upload --limit 2      # dry run

   Needs: yt-dlp, ffmpeg/ffprobe, python3 (+ huggingface_hub for the manifest),
   and HF_TOKEN with write access to the bucket when uploading.
*/

import { spawn } from 'node:child_process';
import { readFile, access, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';

const BUCKET = process.env.HF_BUCKET_ID || 'Angelrider/sonora';
const DOWNLOADS = 'downloads';

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : true;
}
const CSV = String(arg('csv', 'catalog-plan/approved.csv'));
const LIMIT = Number(arg('limit', '0')) || 0;
const START = Number(arg('start', '0')) || 0;
const JOBS = Number(arg('jobs', '4')) || 4;
const SKIP_UPLOAD = Boolean(arg('skip-upload', false));
const SKIP_MANIFEST = Boolean(arg('skip-manifest', false));
const RETRIES = Number(arg('retries', '3')) || 3;
/* build_manifest.py needs huggingface_hub, which a system python may not have.
   Pass --python .venv-ingest/bin/python when it lives in a virtualenv. */
const PYTHON = String(arg('python', process.env.PYTHON || 'python3'));

const log = (line) => process.stdout.write(line + '\n');

function run(command, args, { quiet = false, allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
    let stderr = '';
    if (quiet) child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 || allowFail) resolve({ code, stderr });
      else reject(new Error(`${command} exited ${code}${stderr ? ': ' + stderr.slice(-300) : ''}`));
    });
  });
}

async function exists(target) {
  try { await access(target); return true; } catch { return false; }
}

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

/* Same arguments as the workflow step, minus the CI-only ones. */
const YT_ARGS = [
  '--no-progress', '--newline',
  '--retries', '5', '--fragment-retries', '5',
  '--sleep-requests', '2', '--min-sleep-interval', '3', '--max-sleep-interval', '10',
  '--ignore-errors', '--no-playlist',
  '--js-runtimes', 'node',
  '-f', '251/bestaudio[ext=webm]/bestaudio',
  '--write-info-json', '--embed-metadata', '--remux-video', 'opus',
  '--embed-thumbnail', '--write-thumbnail',
  '--output', DOWNLOADS + '/%(uploader)s - %(title)s [%(id)s].%(ext)s',
];

const AUDIO_RE = /\.(opus|webm|m4a|mp3|ogg)$/i;

async function audioIds() {
  const found = new Set();
  for (const name of await readdir(DOWNLOADS).catch(() => [])) {
    const match = /\[([\w-]{11})\]/.exec(name);
    if (match && AUDIO_RE.test(name)) found.add(match[1]);
  }
  return found;
}

async function main() {
  log(`Ingest — ${CSV} → bucket ${BUCKET}${SKIP_UPLOAD ? ' (download only)' : ''}`);

  /* Preflight: say what is missing before doing any work. */
  const problems = [];
  for (const [command, args] of [['yt-dlp', ['--version']], ['ffmpeg', ['-version']], ['ffprobe', ['-version']], ['python3', ['--version']]]) {
    try { await run(command, args, { quiet: true }); } catch { problems.push(`${command} not found`); }
  }
  if (!SKIP_UPLOAD && !process.env.HF_TOKEN) problems.push('HF_TOKEN is not set (needed to upload)');
  if (!SKIP_MANIFEST) {
    try { await run(PYTHON, ['-c', 'import huggingface_hub'], { quiet: true }); }
    catch { problems.push('python3 -m pip install huggingface_hub (needed by scripts/build_manifest.py)'); }
  }
  if (problems.length) {
    log('\nCannot start:');
    for (const problem of problems) log('  - ' + problem);
    log('\nNothing was changed.');
    process.exitCode = 2;
    return;
  }

  await mkdir(DOWNLOADS, { recursive: true });
  const rows = parseCsv(await readFile(CSV, 'utf8')).filter((row) => row.videoId);
  const batch = (LIMIT ? rows.slice(START, START + LIMIT) : rows.slice(START));
  const have = await audioIds();
  const queue = batch.filter((row) => !have.has(row.videoId));
  log(`  ${batch.length} selected, ${batch.length - queue.length} already on disk, ${queue.length} to fetch`);
  if (!queue.length) { log('  nothing to download'); }

  /* Download with a small number of workers: enough to hide network latency,
     few enough that YouTube does not start metering. */
  const failures = [];
  const total = queue.length;
  let done = 0;
  const started = Date.now();
  async function worker() {
    for (;;) {
      const row = queue.shift();
      if (!row) return;
      const url = row.url || 'https://www.youtube.com/watch?v=' + row.videoId;
      let ok = false;
      for (let attempt = 0; attempt <= RETRIES && !ok; attempt += 1) {
        if (attempt) await new Promise((resolve) => setTimeout(resolve, 15000 * attempt));
        const result = await run('yt-dlp', [...YT_ARGS, url], { quiet: true, allowFail: true });
        ok = result.code === 0;
      }
      done += 1;
      if (!ok) failures.push(row);
      const rate = done / ((Date.now() - started) / 1000);
      log(`  [${String(done).padStart(4)}/${total}] ${ok ? 'ok  ' : 'MISS'} ${row.seed} — ${row.title.slice(0, 44)}${rate > 0 && done % 10 === 0 ? ` (${rate.toFixed(1)}/s)` : ''}`);
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(JOBS, queue.length || 1)) }, worker));

  const files = (await readdir(DOWNLOADS)).filter((name) => AUDIO_RE.test(name));
  log(`\n  ${files.length} audio file(s) on disk, ${failures.length} missed`);

  if (failures.length) {
    log('  missed (re-run the same command later — it skips what already landed):');
    for (const row of failures.slice(0, 20)) log(`    ${row.videoId}  ${row.seed} — ${row.title.slice(0, 50)}`);
    if (failures.length > 20) log(`    … ${failures.length - 20} more`);
  }
  if (!files.length) { process.exitCode = 1; return; }

  if (!SKIP_UPLOAD) {
    log('\n  fixing metadata …');
    await run('python3', ['scripts/fix_metadata.py', DOWNLOADS], { allowFail: true });

    log(`  uploading audio to hf://buckets/${BUCKET} …`);
    await run('hf', ['buckets', 'sync', DOWNLOADS + '/', `hf://buckets/${BUCKET}`,
      '--exclude', '*.info.json', '--exclude', '*.part', '--exclude', '*.temp.*']);

    if (!SKIP_MANIFEST) {
      log('  rebuilding manifest …');
      const meta = JSON.stringify(files.map((name) => {
        const row = batch.find((entry) => name.includes('[' + entry.videoId + ']'));
        return row ? { id: row.videoId, title: row.title, artist: row.artist, album: row.album } : null;
      }).filter(Boolean));
      await run(PYTHON, ['scripts/build_manifest.py', DOWNLOADS, '--bucket', BUCKET],
        { quiet: !process.env.VERBOSE });
      if (meta === '[]') log('  (no metadata rows matched the files on disk)');
    }
    log(`\n  done — ${files.length} file(s) uploaded, manifest rebuilt.`);
  } else {
    log('\n  download-only run: nothing was uploaded.');
  }
}

main().catch((error) => {
  process.stderr.write('ingest-local failed: ' + (error?.message || error) + '\n');
  process.exitCode = 1;
});
