#!/usr/bin/env node
/* Keep pressing the queue through a rate-limited window.

   YouTube throttles GitHub's runners by IP, and how hard varies by the hour: the
   same 25-track batch lands two files at one moment and twenty an hour later.
   Fighting that per-run is hopeless, but the queue is self-healing — every run
   that lands anything writes it to the bucket, and `libraryIds` says what is
   already there — so the same approved list can be re-sent indefinitely and each
   pass keeps whatever got through.

   So this does the patient thing: send a batch, wait for the run, count what
   landed, rest, send the next one. When a pass yields nothing it backs off hard
   instead of hammering, because the block is about request rate, not luck.

   Usage
     AURA_ADMIN_SESSION='v1.…' node scripts/drip-dispatch.mjs \
       --urls catalog-plan/approved-urls.txt --meta catalog-plan/approved-meta.json \
       --target 4400 --max-hours 12

   Stops when the target is reached, the queue is exhausted, or the deadline
   passes. Safe to re-run: it always works out what is still missing.
*/

import { readFile, appendFile, writeFile } from 'node:fs/promises';

const BASE = process.env.AURA_BASE || 'https://aura-music-01g.pages.dev';
const SESSION = process.env.AURA_ADMIN_SESSION || '';
const SERVICE = process.env.AURA_BOT_SERVICE_TOKEN || '';

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : true;
}
const URLS_FILE = String(arg('urls', 'catalog-plan/approved-urls.txt'));
const META_FILE = String(arg('meta', 'catalog-plan/approved-meta.json'));
const TARGET = Number(arg('target', '4400')) || 4400;
const BATCH = Number(arg('batch', '25')) || 25;      // matches the deployed dispatch cap
const MAX_HOURS = Number(arg('max-hours', '12')) || 12;
const GAP_MS = Number(arg('gap', '180000')) || 180000;        // rest between passes: 3 min
const COOLDOWN_MS = Number(arg('cooldown', '1200000')) || 1200000; // 20 min after a dry pass
const LOG = String(arg('log', 'catalog-plan/drip.log'));
const DRY = Boolean(arg('dry', false));

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const stamp = () => new Date().toISOString().slice(11, 19);
let logLines = [];
async function say(line) {
  const text = `${stamp()}  ${line}`;
  process.stdout.write(text + '\n');
  logLines.push(text);
  if (logLines.length >= 5) { await appendFile(LOG, logLines.join('\n') + '\n'); logLines = []; }
}

async function admin(body) {
  const response = await fetch(BASE + '/api/admin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ ...body, ...(SESSION ? { credential: SESSION } : { service_token: SERVICE }) }),
    signal: AbortSignal.timeout(120000),
  });
  const text = await response.text();
  let data = null;
  try { data = JSON.parse(text); } catch { /* HTML error page */ }
  return { status: response.status, data, text };
}

/* What the bucket already holds — the ground truth for "how far along are we". */
async function libraryIds() {
  const { status, data } = await admin({ action: 'libraryIds' });
  if (status !== 200 || !Array.isArray(data?.videoIds)) throw new Error(`libraryIds failed (HTTP ${status})`);
  return new Set(data.videoIds);
}

async function runState(runId) {
  const response = await fetch(`https://api.github.com/repos/abhinavthewc-quick/aura-music/actions/runs/${runId}`, {
    headers: { accept: 'application/vnd.github+json' },
  });
  if (!response.ok) return null;
  const data = await response.json();
  return { status: data.status, conclusion: data.conclusion };
}

async function main() {
  if (!SESSION && !SERVICE) throw new Error('set AURA_ADMIN_SESSION or AURA_BOT_SERVICE_TOKEN');
  const urls = (await readFile(URLS_FILE, 'utf8')).split('\n').map((line) => line.trim()).filter(Boolean);
  const meta = JSON.parse(await readFile(META_FILE, 'utf8'));
  const metaById = new Map(meta.map((row) => [row.id, row]));
  const idOf = (url) => (/[?&]v=([A-Za-z0-9_-]{11})/.exec(url) || [])[1];
  const wanted = new Set(urls.map(idOf).filter(Boolean));

  const deadline = Date.now() + MAX_HOURS * 3600_000;
  await say(`drip start — ${wanted.size} approved, target ${TARGET}, batch ${BATCH}, horizon ${MAX_HOURS}h`);

  let round = 0;
  let dryStreak = 0;
  /* A track that keeps failing must not hold the front of the queue: order by
     how many times we have tried it, so coverage keeps advancing even while the
     block is up. */
  const attempts = new Map();
  while (Date.now() < deadline) {
    round += 1;
    let have;
    try { have = await libraryIds(); } catch (error) { await say(`library check failed (${error.message}); resting`); await sleep(COOLDOWN_MS); continue; }
    /* Only tracks that were never in the library count toward the target, so a
       pass can never "succeed" by re-counting yesterday's uploads. */
    const missing = urls.filter((url) => !have.has(idOf(url)));
    const landedOfOurs = Math.min(TARGET, urls.length - missing.length);
    await say(`round ${round}: library has ${have.size} tracks; ${landedOfOurs}/${TARGET} of the plan is in, ${missing.length} still missing`);
    if (landedOfOurs >= TARGET || !missing.length) { await say('plan complete'); break; }

    const ordered = [...missing].sort((left, right) => (attempts.get(idOf(left)) || 0) - (attempts.get(idOf(right)) || 0));
    const batch = ordered.slice(0, BATCH);
    for (const url of batch) attempts.set(idOf(url), (attempts.get(idOf(url)) || 0) + 1);
    if (DRY) { await say(`dry run — would dispatch ${batch.length}`); break; }
    const payloadMeta = batch.map((url) => metaById.get(idOf(url))).filter(Boolean);
    const { status, data } = await admin({ action: 'dispatch', urls: batch, meta: payloadMeta });
    if (status === 409) { await say('a run is already in flight; resting'); await sleep(GAP_MS); continue; }
    if (status !== 200 || !data?.ok) {
      await say(`dispatch failed (HTTP ${status}: ${data?.error || 'unknown'}); cooling down`);
      await sleep(COOLDOWN_MS);
      continue;
    }
    await say(`  dispatched ${data.dispatched} (${data.skippedUploaded || 0} already uploaded) — run ${data.runId}`);

    /* Wait for this run to finish so the next round measures real progress
       rather than racing the previous batch. */
    let state = null;
    for (let poll = 0; poll < 240; poll += 1) {
      await sleep(30000);
      state = await runState(data.runId).catch(() => null);
      if (!state || state.status === 'completed') break;
    }
    const before = landedOfOurs;
    let after = before;
    try { after = Math.min(TARGET, urls.length - (await libraryIds().then((ids) => urls.filter((url) => !ids.has(idOf(url))).length))); } catch { /* keep estimate */ }
    const gained = after - before;
    await say(`  run ${data.runId} ${state?.conclusion || 'unknown'} — plan now ${after}/${TARGET} (+${gained})`);
    if (gained <= 0) {
      /* Nothing from this batch made it: leave the counters raised (done above)
         so the next pass starts further down the list. */
      await say('  batch landed nothing; rotating to untried tracks');
    }

    if (gained <= 0) {
      dryStreak += 1;
      const wait = Math.min(COOLDOWN_MS * dryStreak, 3600_000);
      await say(`  nothing landed (streak ${dryStreak}); resting ${Math.round(wait / 60000)} min before the next attempt`);
      await sleep(wait);
    } else {
      dryStreak = 0;
      await sleep(GAP_MS);
    }
  }
  if (logLines.length) await appendFile(LOG, logLines.join('\n') + '\n');
  await say('drip finished');
}

main().catch(async (error) => {
  process.stderr.write('drip-dispatch failed: ' + (error?.message || error) + '\n');
  process.exitCode = 1;
});
