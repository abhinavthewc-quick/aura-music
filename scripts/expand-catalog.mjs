#!/usr/bin/env node
/* Expand the existing catalogue into a reviewable list of real YouTube tracks.

   The site already knows how to sweep an artist's YouTube Music catalogue —
   `POST /api/admin {action:'artist'}` returns every upload, album track and
   credited compilation the channel publishes. What it has never had is a way to
   run that sweep across the whole library and look at the result as a list you
   can approve.

   This script does exactly that, in four moves:

     1. read the live catalogue to learn which artists you already curate
     2. sweep each artist, caching every raw response so a re-run resumes
     3. drop anything already in the bucket (by video ID) and anything twice
     4. write candidates.csv / urls.txt / meta.json for review, and optionally
        push approved batches to the download chain with --dispatch

   It never invents a video ID. Every row in the output came back from YouTube
   for an artist you already have, so the worst case is a row you delete in a
   spreadsheet — not a dead manifest key.

   Usage
     AURA_ADMIN_SESSION='v1.…' node scripts/expand-catalog.mjs --out catalog-plan
     node scripts/expand-catalog.mjs --out catalog-plan --limit 5      # smoke test
     node scripts/expand-catalog.mjs --out catalog-plan --refresh      # re-sweep
     node scripts/expand-catalog.mjs --out catalog-plan --dispatch --wait

   Auth: AURA_ADMIN_SESSION (a `v1.` session token) or AURA_BOT_SERVICE_TOKEN.
   Only the catalogue read works without one.
*/

import { mkdir, readFile, writeFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { sweepArtistLocal } from './yt-sweep.mjs';

const DEFAULT_BASE = 'https://aura-music-01g.pages.dev';
const BATCH_SIZE = 300; // CHAIN_MAX_URLS — the most one dispatch accepts
const FIXTURE_RE = /^zzz|chain tester/i;
/* Artists the catalogue deliberately prunes stay pruned; sweeping them would
   just put the same tracks back in front of you. */
const PRUNED_ARTISTS = new Set(['michael jackson', 'weeknd', 'the weeknd', 'jackson 5', 'the jacksons', 'jacksons']);
/* A song credit ("A, B & C") is not a channel and has nothing to sweep. The
   individual names it contains already exist as their own artists because that
   is how the credit got into the catalogue, so these are reported and skipped
   rather than swept into noise. `&` alone is left in place — it is how real
   bands are named ("Simon & Garfunkel"). */
const looksLikeCredit = (name) => /,/.test(name) || /\b(?:feat|ft|with)\.?\s/i.test(name);

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : true;
}
const flag = (name) => process.argv.includes('--' + name);

const BASE = String(arg('base', DEFAULT_BASE)).replace(/\/$/, '');
const OUT = path.resolve(String(arg('out', 'catalog-plan')));
const LIMIT = Number(arg('limit', '0')) || 0;
const ONLY = String(arg('only', '') || '')
  .split(',')
  .map((name) => name.trim())
  .filter(Boolean);
const MIN_GAP_MS = Number(arg('min-gap', '700'));
const REQUEST_TIMEOUT_MS = Number(arg('request-timeout', '90000'));
const REFRESH = flag('refresh');
const DISPATCH = flag('dispatch');
/* `local` walks YouTube from this machine (no Worker CPU budget, needs no admin
   session for discovery); `worker` asks the deployed Function, which is cached
   and fast but overruns the CPU limit on cold, large discographies. */
const ENGINE = String(arg('engine', 'local'));
const SHOULD_WAIT = flag('wait');
const MAX_BATCHES = Number(arg('max-batches', '0')) || 0;

const SESSION = String(arg('session', process.env.AURA_ADMIN_SESSION || ''));
const SERVICE_TOKEN = String(arg('service-token', process.env.AURA_BOT_SERVICE_TOKEN || ''));

const slug = (value) => value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'artist';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function auth() {
  if (SERVICE_TOKEN) return { service_token: SERVICE_TOKEN };
  if (SESSION) return { credential: SESSION };
  return null;
}

/* Cloudflare answers a Worker that overruns its CPU budget with an HTML 503
   carrying "error code: 1102"; a burst of requests looks the same but clears on
   its own. Telling the two apart matters: the first is deterministic for that
   artist, the second is worth a longer wait. */
const BACKOFF_MS = [5000, 20000, 60000];

async function callAdmin(body, { retries = 2 } = {}) {
  const credentials = auth();
  if (!credentials) throw new Error('no admin credentials — set AURA_ADMIN_SESSION or AURA_BOT_SERVICE_TOKEN');
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt) await sleep(BACKOFF_MS[Math.min(attempt - 1, BACKOFF_MS.length - 1)]);
    let response;
    try {
      /* A sweep is 268 sequential requests; one connection that never
         answers would otherwise stall the whole run with no output. */
      response = await fetch(BASE + '/api/admin', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...body, ...credentials }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      lastError = error;
      continue;
    }
    const text = await response.text();
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      const code = /error code: (\d+)/.exec(text)?.[1];
      throw new Error(`HTTP ${response.status}${code ? ' (cloudflare ' + code + ')' : ''} — non-JSON reply`);
    }
    if (response.status === 429 || response.status >= 500) {
      const code = /error code: (\d+)/.exec(text)?.[1];
      const reason = code === '1102' ? 'worker CPU limit' : code ? `cloudflare ${code}` : `${response.status}`;
      lastError = new Error(`${reason}: ${data?.error || String(body.action) + ' failed'}`);
      /* 1102 is deterministic — retrying a runaway sweep just burns the clock. */
      if (code === '1102' && attempt >= 1) break;
      continue;
    }
    return { status: response.status, data };
  }
  throw lastError || new Error('request failed');
}

/* "artist • album • 6:10" is the shape of a music result's subtitle. Anything
   with a fourth segment is a different layout, so only the first two are used. */
function splitSub(sub) {
  const parts = String(sub || '').split('•').map((part) => part.trim());
  return { artist: parts[0] || '', album: parts[1] || '', runtime: parts[2] || '' };
}

function mmss(value) {
  const match = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(String(value || '').trim());
  if (!match) return 0;
  return match[3] ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : Number(match[1]) * 60 + Number(match[2]);
}

async function readCatalogue() {
  const response = await fetch(BASE + '/api/catalog');
  if (!response.ok) throw new Error(`catalogue read failed: HTTP ${response.status}`);
  const payload = await response.json();
  const tracks = Array.isArray(payload?.tracks) ? payload.tracks : [];
  return tracks;
}

async function readRawCache() {
  const dir = path.join(OUT, 'raw');
  if (!existsSync(dir)) return new Map();
  const files = await readdir(dir);
  const cache = new Map();
  for (const file of files) {
    if (!file.endsWith('.json')) continue;
    try {
      const parsed = JSON.parse(await readFile(path.join(dir, file), 'utf8'));
      if (parsed && Array.isArray(parsed.tracks)) cache.set(file.replace(/\.json$/, ''), parsed);
    } catch {
      /* a half-written cache entry just means this artist is swept again */
    }
  }
  return cache;
}

async function sweepArtist(artist) {
  const cacheFile = path.join(OUT, 'raw', slug(artist) + '.json');
  if (!REFRESH && existsSync(cacheFile)) {
    try {
      const cached = JSON.parse(await readFile(cacheFile, 'utf8'));
      if (cached && Array.isArray(cached.tracks)) return { ...cached, source: 'cache' };
    } catch { /* fall through to a live sweep */ }
  }
  let data;
  let source;
  if (ENGINE === 'worker') {
    const { status, data: reply } = await callAdmin({ action: 'artist', artist });
    if (status !== 200 || !Array.isArray(reply?.tracks)) {
      throw new Error(`artist sweep failed (HTTP ${status}): ${reply?.error || 'unexpected shape'}`);
    }
    data = reply;
    source = reply.cached === 'edge' || reply.cached === 'mem' ? 'server-cache' : 'live';
  } else {
    data = await sweepArtistLocal(artist);
    if (!Array.isArray(data?.tracks)) throw new Error('local sweep returned no track list');
    source = 'local';
  }
  await writeFile(cacheFile, JSON.stringify(data), 'utf8');
  return { ...data, source };
}

/* `seed` is the artist we swept; `artist` is the credit line YouTube gives the
   track. Allocation follows the seed, metadata follows the credit. */
const CSV_COLUMNS = ['seed', 'artist', 'title', 'album', 'runtime', 'videoId', 'url', 'flag'];
const escapeCsv = (value) => {
  const text = String(value ?? '');
  return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
};

/* A candidate is worth a look when it is a plausible song: not live, not a
   half-hour mix, not a shorts fragment. The flag column says why a row is
   probably not worth downloading — it never hides the row. */
function flagFor(track, seconds) {
  if (track.isLive) return 'live';
  if (!seconds) return 'unknown-length';
  if (seconds < 45) return 'too-short';
  if (seconds > 900) return 'too-long';
  return '';
}

function report(lines) {
  process.stdout.write(lines.join('\n') + '\n');
}

async function main() {
  await mkdir(path.join(OUT, 'raw'), { recursive: true });

  report([`Aura catalogue expansion — engine: ${ENGINE}${ENGINE === 'worker' ? ' (' + BASE + ')' : ''}`, `  output  ${OUT}`, '']);

  /* 1. Who do we already curate? */
  const catalogue = await readCatalogue();
  const owned = new Set();
  const artistCounts = new Map();
  for (const track of catalogue) {
    if (track?.videoId) owned.add(String(track.videoId));
    const artist = String(track?.artist || '').trim();
    if (!artist || FIXTURE_RE.test(artist)) continue;
    artistCounts.set(artist, (artistCounts.get(artist) || 0) + 1);
  }

  const credits = [...artistCounts.keys()].filter((name) => looksLikeCredit(name) && !PRUNED_ARTISTS.has(name.toLowerCase()));
  let artists = [...artistCounts.keys()].filter(
    (name) => !PRUNED_ARTISTS.has(name.toLowerCase()) && !looksLikeCredit(name),
  );
  if (ONLY.length) {
    const wanted = new Set(ONLY.map((name) => name.toLowerCase()));
    artists = artists.filter((name) => wanted.has(name.toLowerCase()));
  }
  /* Rarest artists first: a name with one track in the library is the most
     likely to hide an unlibraried discography, and it spreads the sweep across
     the long tail instead of re-walking the biggest catalogue first. */
  artists.sort((left, right) => artistCounts.get(left) - artistCounts.get(right) || left.localeCompare(right));
  const total = LIMIT ? Math.min(LIMIT, artists.length) : artists.length;
  artists = artists.slice(0, total);

  report([
    `Catalogue: ${catalogue.length} tracks, ${artistCounts.size} artists, ${owned.size} known video IDs`,
    `Sweeping ${artists.length} artist(s)` + (credits.length ? `, skipping ${credits.length} song credit(s) that are not channels` : ''),
    '',
  ]);

  const rawCache = await readRawCache();
  if (rawCache.size) report([`  ${rawCache.size} artist(s) already cached in ${path.join(OUT, 'raw')}`]);

  /* 2. Sweep. One artist at a time on purpose: the Function fans out into a
     dozen YouTube subrequests per artist, and parallelism here is how you get
     throttled mid-run. */
  const sweeps = [];
  const failedArtists = [];
  let failures = 0;
  for (const [index, artist] of artists.entries()) {
    const label = `  [${String(index + 1).padStart(String(artists.length).length)}/${artists.length}] ${artist}`;
    const started = Date.now();
    try {
      const sweep = await sweepArtist(artist);
      sweeps.push({ artist, tracks: sweep.tracks || [], source: sweep.source, truncated: Boolean(sweep.truncated) });
      process.stdout.write(`${label} — ${sweep.tracks.length} tracks (${sweep.source}) ${Math.round((Date.now() - started) / 100) / 10}s\n`);
    } catch (error) {
      failures += 1;
      process.stdout.write(`${label} — FAILED: ${error.message}\n`);
      sweeps.push({ artist, tracks: [], source: 'failed', truncated: false });
      failedArtists.push(artist);
    }
    if (MIN_GAP_MS) await sleep(MIN_GAP_MS);
  }

  /* 3. Dedupe: against the bucket, and against everything else we just found. */
  const seen = new Set();
  const candidates = [];
  const stats = { already: 0, duplicate: 0, kept: 0 };
  for (const sweep of sweeps) {
    for (const track of sweep.tracks) {
      const videoId = String(track?.videoId || '');
      if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) continue;
      if (owned.has(videoId)) {
        stats.already += 1;
        continue;
      }
      if (seen.has(videoId)) {
        stats.duplicate += 1;
        continue;
      }
      seen.add(videoId);
      const parsed = splitSub(track.sub);
      const seconds = mmss(track.duration || parsed.runtime);
      candidates.push({
        seed: sweep.artist,
        artist: parsed.artist || sweep.artist,
        title: String(track.title || '').trim(),
        album: parsed.album,
        runtime: track.duration || parsed.runtime || '',
        seconds,
        videoId,
        url: 'https://www.youtube.com/watch?v=' + videoId,
        flag: flagFor(track, seconds),
        foundVia: sweep.artist,
      });
      stats.kept += 1;
    }
  }

  /* 4. Write the review surface. */
  const csv = [CSV_COLUMNS.join(',')]
    .concat(candidates.map((row) => CSV_COLUMNS.map((column) => escapeCsv(row[column])).join(',')))
    .join('\n');
  await writeFile(path.join(OUT, 'candidates.csv'), csv + '\n', 'utf8');

  const clean = candidates.filter((row) => !row.flag);
  await writeFile(path.join(OUT, 'urls.txt'), clean.map((row) => row.url).join('\n') + '\n', 'utf8');
  await writeFile(
    path.join(OUT, 'meta.json'),
    JSON.stringify(clean.map((row) => ({ id: row.videoId, title: row.title, artist: row.artist, album: row.album })), null, 2),
    'utf8',
  );
  await writeFile(path.join(OUT, 'failed.txt'), failedArtists.join('\n') + (failedArtists.length ? '\n' : ''), 'utf8');
  await writeFile(path.join(OUT, 'plan.json'), JSON.stringify({
    base: BASE,
    generatedAt: new Date().toISOString(),
    artists: sweeps.map((sweep) => ({ name: sweep.artist, found: sweep.tracks.length, source: sweep.source, truncated: sweep.truncated })),
  }, null, 2), 'utf8');

  const flags = new Map();
  for (const row of candidates) if (row.flag) flags.set(row.flag, (flags.get(row.flag) || 0) + 1);
  const perArtist = new Map();
  for (const row of clean) perArtist.set(row.foundVia, (perArtist.get(row.foundVia) || 0) + 1);
  const richest = [...perArtist.entries()].sort((left, right) => right[1] - left[1]).slice(0, 12);

  report([
    '',
    'Found',
    `  already in the bucket   ${stats.already}`,
    `  duplicate across artists ${stats.duplicate}`,
    `  new candidates          ${candidates.length}`,
    `    ready to download     ${clean.length}`,
    ...(flags.size ? [...flags.entries()].map(([name, count]) => `    flagged ${name.padEnd(13)} ${count}`) : []),
    failures ? `  artists that failed      ${failures}` : '',
    '',
    'Largest gaps (new / already owned)',
    ...richest.map(([name, count]) => `  ${String(count).padStart(4)} / ${String(artistCounts.get(name) || 0).padEnd(4)} ${name}`),
    '',
    `  ${path.join(OUT, 'candidates.csv')}  all rows, review and delete`,
    `  ${path.join(OUT, 'urls.txt')}        unflagged links, workflow format`,
    `  ${path.join(OUT, 'meta.json')}       clean titles for manifest.json`,
    `  ${path.join(OUT, 'raw')}/            cached sweeps, re-runs resume here`,
  ].filter(Boolean));

  /* 5. Optional: hand approved links to the download chain, largest first, one
     batch at a time. GitHub cancels queued runs inside a concurrency group, so
     dispatch refuses while a run is active — waiting is not optional. */
  if (!DISPATCH) return;
  if (!clean.length) return report(['', 'Nothing to dispatch.']);

  const queueFile = path.join(OUT, 'dispatch-queue.json');
  let queue = clean;
  if (existsSync(queueFile)) {
    try {
      const saved = JSON.parse(await readFile(queueFile, 'utf8'));
      if (Array.isArray(saved?.pending) && saved.pending.length) {
        queue = saved.pending;
        report(['', `Resuming dispatch queue — ${queue.length} tracks still pending`]);
      }
    } catch { /* a broken queue file just rebuilds from candidates */ }
  }

  let dispatched = 0;
  let batches = 0;
  for (let offset = 0; offset < queue.length; offset += BATCH_SIZE) {
    if (MAX_BATCHES && batches >= MAX_BATCHES) break;
    const batch = queue.slice(offset, offset + BATCH_SIZE);
    const meta = batch.map((row) => ({ id: row.videoId, title: row.title, artist: row.artist, album: row.album }));
    let result;
    try {
      result = await callAdmin({ action: 'dispatch', urls: batch.map((row) => row.url), meta }, { retries: 0 });
    } catch (error) {
      report(['', `dispatch failed: ${error.message}`]);
      break;
    }
    if (result.status === 409) {
      report(['', `chain busy: ${result.data?.error || 'a download run is active'}`]);
      if (!SHOULD_WAIT) {
        report(['  stopping with the remainder queued — re-run the same command later']);
        break;
      }
      const waitMs = Number(arg('wait-ms', '600000'));
      report([`  waiting ${Math.round(waitMs / 60000)} min before retrying`]);
      await sleep(waitMs);
      offset -= BATCH_SIZE; // retry this batch
      continue;
    }
    if (result.status !== 200) {
      report(['', `dispatch rejected (HTTP ${result.status}): ${result.data?.error || ''}`]);
      break;
    }
    dispatched += Number(result.data?.dispatched || 0);
    batches += 1;
    report([
      '',
      `batch ${batches}: dispatched ${result.data?.dispatched ?? 0}, skipped ${result.data?.skipped ?? 0}` +
        (result.data?.skippedUploaded ? ` (${result.data.skippedUploaded} already uploaded)` : ''),
    ]);
    const pending = queue.slice(offset + BATCH_SIZE);
    await writeFile(queueFile, JSON.stringify({ pending }, null, 2), 'utf8');
    /* The chain owns the queue now; give the next batch room to breathe. */
    if (pending.length) await sleep(Number(arg('dispatch-gap', '60000')));
  }
  report(['', `Dispatched ${dispatched} track(s) in ${batches} batch(es). The chain continues on its own.`]);
}

main().catch((error) => {
  process.stderr.write('expand-catalog failed: ' + (error?.stack || error) + '\n');
  process.exitCode = 1;
});
