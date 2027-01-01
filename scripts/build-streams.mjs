#!/usr/bin/env node
/**
 * Publish streaming encodes for the whole library.
 *
 * For every track it writes new objects into the archive bucket:
 *
 *   stream/<key>.m4a                       AAC 128k, faststart, -14 LUFS
 *   stream-hls/<key>/<rev>/master.m3u8    segmented HLS ladder (160k + 96k)
 *   versions/<key>/bass.m4a               the same treatment for each rendition
 *   versions/<key>/bass-reverb.m4a
 *
 * and one index, `catalog/streams.json`, that tells the site where those bytes
 * are and what loudness they carry. The site treats that index as an overlay:
 * until an entry exists it keeps playing the Opus original and the 320 kbps MP3
 * renditions exactly as it does today.
 *
 * Why this shape:
 *  - AAC/MP4 plays everywhere, including Safari, which refuses Ogg Opus.
 *  - `+faststart` puts the moov atom first, so playback does not need the tail.
 *  - HLS serves only the segments a listener reaches, with a low rung for
 *    Save-Data and constrained links; the master path carries its revision so
 *    every playlist and segment under it is immutable and cacheable.
 *  - Renditions are gain-matched to their original at encode time, so the
 *    player never downloads the original just to measure it.
 *
 * Usage (the workflow does this for you):
 *   node scripts/build-streams.mjs --bucket Angelrider/sonora --batch 20 --concurrency 3
 *   node scripts/build-streams.mjs --dry-run --limit 3
 */
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

export const TARGET_LUFS = -14;
/** Ceiling for the limiter, -1 dBTP in linear gain. */
export const PEAK_CEILING = 0.891;
export const BITRATE = '128k';
export const RENDITIONS = ['bass', 'bass-reverb'];

/* Segmented delivery.
 *
 * The progressive AAC file is one request for the whole track, so a listener
 * pays for the tail whether or not they reach it. HLS splits the same audio
 * into short fMP4 segments behind a playlist: the player fetches the init
 * segment plus the next few seconds, and can drop the rungs it does not need.
 *
 * Two rungs, not five: audio has a small useful range, and every extra rung is
 * another full copy of the library in the bucket. 160k is transparent enough
 * for this catalogue's sources; 96k is the data-saver rung a constrained link
 * or Save-Data picks.
 *
 * Six-second segments: long enough that playlist overhead stays negligible,
 * short enough that a skip or a cold start only waits for one segment.
 */
export const HLS_SEGMENT_SECONDS = 6;
export const HLS_VARIANTS = [
  {name: 'v160', bitrate: '160k', bandwidth: 176_000},
  {name: 'v96', bitrate: '96k', bandwidth: 112_000},
];

/** The registry's key for a track: the video id, or a stable path hash. */
export function streamKey(ref, originalPath) {
  const video = /^video:([A-Za-z0-9_-]{11})$/.exec(ref || '');
  if (video) return video[1];
  return 'track-' + createHash('sha256').update(String(originalPath || '')).digest('hex').slice(0, 20);
}

/** Integrated loudness and true peak from one ebur128 summary. */
export function parseLoudness(text) {
  const lufs = [...String(text).matchAll(/I:\s*(-?\d+(?:\.\d+)?)\s*LUFS/g)].pop();
  const peak = [...String(text).matchAll(/Peak:\s*(-?\d+(?:\.\d+)?)\s*dBFS/g)].pop();
  if (!lufs) return null;
  return {lufs: Number(lufs[1]), peak: peak ? Number(peak[1]) : -Infinity};
}

/**
 * Gain that lands `measured` on the target, and whether the result needs a
 * limiter. Never boosts a file past the ceiling; never squashes one that is
 * already quiet enough.
 */
export function loudnessGain(measured, target = TARGET_LUFS) {
  if (!measured || !Number.isFinite(measured.lufs)) return {gainDb: 0, limit: false};
  const gainDb = Math.max(-15, Math.min(15, target - measured.lufs));
  const peakAfter = measured.peak + gainDb;
  return {gainDb: Math.round(gainDb * 100) / 100, limit: Number.isFinite(peakAfter) && peakAfter > -1};
}

export function encodeArgs(input, output, gainDb, limit) {
  const filters = [`volume=${gainDb.toFixed(2)}dB`];
  if (limit) filters.push(`alimiter=limit=${PEAK_CEILING}:level=false:attack=5:release=50`);
  return [
    '-hide_banner', '-nostdin', '-y', '-i', input,
    '-map', '0:a:0', '-af', filters.join(','),
    '-c:a', 'aac', '-b:a', BITRATE, '-ar', '44100', '-ac', '2',
    '-movflags', '+faststart', '-f', 'mp4', output,
  ];
}

/** One rung of the segmented ladder: fMP4 segments plus their own playlist.
 *  Run with the variant directory as cwd so the playlist references its child
 *  files by name, never by a machine-local absolute path. */
export function hlsArgs(input, variant, gainDb, limit) {
  const filters = [`volume=${gainDb.toFixed(2)}dB`];
  if (limit) filters.push(`alimiter=limit=${PEAK_CEILING}:level=false:attack=5:release=50`);
  return [
    '-hide_banner', '-nostdin', '-y', '-i', input,
    '-map', '0:a:0', '-af', filters.join(','),
    '-c:a', 'aac', '-b:a', variant.bitrate, '-ar', '44100', '-ac', '2',
    '-f', 'hls',
    '-hls_time', String(HLS_SEGMENT_SECONDS),
    '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', 'seg%03d.m4s',
    '-hls_flags', 'independent_segments',
    'index.m3u8',
  ];
}

/** The master playlist: variant streams, best first.
 *
 * Written by hand rather than by ffmpeg so the rung order and the bandwidth
 * figures are exactly what the segmented index advertises.
 */
export function masterPlaylist(variants = HLS_VARIANTS) {
  const lines = ['#EXTM3U', '#EXT-X-VERSION:7', '#EXT-X-INDEPENDENT-SEGMENTS'];
  for (const variant of variants) {
    lines.push(`#EXT-X-STREAM-INF:BANDWIDTH=${variant.bandwidth},CODECS="mp4a.40.2"`);
    lines.push(`${variant.name}/index.m3u8`);
  }
  return lines.join('\n') + '\n';
}

/** Content-addressed directory for one encode.
 *
 * The directory name is the revision: the same source and the same settings
 * produce the same path, so every playlist and segment under it is immutable.
 * That is what lets the edge cache, and the listener's browser, keep them for
 * a year without ever serving stale audio after a re-encode.
 */
export function hlsRevision(sourceHash, variants = HLS_VARIANTS, targetLufs = TARGET_LUFS) {
  const settings = JSON.stringify([targetLufs, variants.map((variant) => [variant.name, variant.bitrate])]);
  return createHash('sha256').update(`${sourceHash}|${settings}`).digest('hex').slice(0, 16);
}

function run(command, args, {capture = false, cwd} = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {cwd, stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe']});
    let out = '';
    let err = '';
    child.stdout?.on('data', (chunk) => { out += chunk; });
    child.stderr?.on('data', (chunk) => {
      err += chunk;
      if (!capture) {
        const line = String(chunk).trimEnd();
        if (/error|failed/i.test(line)) process.stderr.write(`  ${line}\n`);
      }
    });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve({out, err}) : reject(new Error(`${command} exited ${code}: ${err.slice(-400)}`)));
  });
}

async function measureLoudness(file) {
  const {err} = await run('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, '-map', '0:a:0',
    '-af', 'ebur128=peak=true', '-f', 'null', '-'], {capture: true});
  const stats = parseLoudness(err);
  if (!stats) throw new Error('loudness measurement failed');
  return stats;
}

async function probeDuration(file) {
  const {out} = await run('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file], {capture: true});
  const duration = Number(out.trim());
  return Number.isFinite(duration) ? Math.round(duration * 100) / 100 : undefined;
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

export function parseArgs(argv) {
  const out = {bucket: 'Angelrider/sonora', site: 'https://aura-music-01g.pages.dev', batch: 20,
    concurrency: 3, limit: 0, only: [], force: false, dryRun: false, keep: false, shard: 0, shards: 1};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = () => argv[++i];
    if (arg === '--bucket') out.bucket = next();
    else if (arg === '--site') out.site = next();
    else if (arg === '--batch') out.batch = Number(next());
    else if (arg === '--concurrency') out.concurrency = Math.max(1, Number(next()));
    else if (arg === '--limit') out.limit = Number(next());
    else if (arg === '--only') out.only = next().split(',').map((value) => value.trim()).filter(Boolean);
    else if (arg === '--force') out.force = true;
    else if (arg === '--dry-run') out.dryRun = true;
    else if (arg === '--keep') out.keep = true;
    else if (arg === '--shard') out.shard = Number(next());
    else if (arg === '--shards') out.shards = Math.max(1, Number(next()));
    else if (arg === '--help' || arg === '-h') out.help = true;
    else throw new Error(`Unknown argument ${arg}`);
  }
  return out;
}

const BUCKET_URL = (bucket, path) => `https://huggingface.co/buckets/${bucket}/resolve/${encodeURIComponent(path).replace(/%2F/g, '/')}`;

/** The published index is readable without a token; only uploads need one. */
async function readPublished(bucket) {
  try {
    const response = await fetch(BUCKET_URL(bucket, 'catalog/streams.json'), {signal: AbortSignal.timeout(20_000)});
    if (!response.ok) return null;
    const parsed = await response.json();
    return parsed?.v === 1 && parsed.tracks ? parsed : null;
  } catch { return null; }
}

async function download(url, target) {
  const response = await fetch(url, {signal: AbortSignal.timeout(180_000)});
  if (!response.ok) throw new Error(`download failed (${response.status}) ${url}`);
  const total = Number(response.headers.get('content-length')) || 0;
  let seen = 0;
  const file = createWriteStream(target);
  const reader = response.body.getReader();
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    seen += value.byteLength;
    if (!file.write(Buffer.from(value))) await new Promise((resolve) => file.once('drain', resolve));
  }
  await new Promise((resolve, reject) => file.end((error) => error ? reject(error) : resolve()));
  if (total && seen !== total) throw new Error(`short download ${seen}/${total}`);
}

function hf(args, options) {
  return run('hf', args, options);
}

/**
 * Drop index entries whose bytes are not actually in the bucket.
 *
 * The index is what the site trusts, so it must never promise a file the
 * upload did not deliver — a broken URL there is a track that will not play.
 */
async function verifyRemote(bucket, entries) {
  const verified = {};
  let dropped = 0;
  for (const [ref, files] of Object.entries(entries)) {
    const kept = {};
    for (const [mode, file] of Object.entries(files)) {
      const head = await fetch(BUCKET_URL(bucket, file.path), {method: 'HEAD', signal: AbortSignal.timeout(30_000)})
        .catch(() => null);
      const length = Number(head?.headers.get('content-length')) || 0;
      if (head?.ok && length) kept[mode] = file;
      else { dropped++; console.warn(`  dropping ${mode} for ${ref}: not in bucket`); }
    }
    // A stream is the point of the entry; renditions alone are not enough.
    if (kept.stream) verified[ref] = kept;
    else dropped += Object.keys(kept).length;
  }
  return {verified, dropped};
}

/** Merge local entries into whatever index is already published. */
async function publishIndex(bucket, workDir, entries, {dryRun} = {}) {
  const local = join(workDir, 'catalog/streams.json');
  const existing = await readPublished(bucket) || {v: 1, tracks: {}};
  const tracks = {...existing.tracks};
  for (const [ref, files] of Object.entries(entries)) tracks[ref] = {...(tracks[ref] || {}), ...files};
  const merged = {v: 1, updatedAt: Math.floor(Date.now() / 1000), tracks};
  await mkdir(dirname(local), {recursive: true});
  await writeFile(local, JSON.stringify(merged));
  if (dryRun) return merged;
  await hf(['buckets', 'cp', local, `hf://buckets/${bucket}/catalog/streams.json`]);
  return merged;
}

async function encodeOne(track, workDir, outDir, {bucket, keep}) {
  const original = join(workDir, 'tmp-' + createHash('sha256').update(track.id).digest('hex').slice(0, 12));
  await mkdir(original, {recursive: true});
  const ref = track.ref;
  const key = streamKey(ref, track.hfPath);
  const entry = {};
  const files = {};
  try {
    const source = join(original, 'source' + (track.hfPath.match(/\.[a-z0-9]+$/i)?.[0] || '.bin'));
    await download(track.downloadUrl, source);
    const measured = await measureLoudness(source);
    const {gainDb, limit} = loudnessGain(measured);
    const streamPath = `stream/${key}.m4a`;
    const streamFile = join(original, 'stream.m4a');
    await run('ffmpeg', encodeArgs(source, streamFile, gainDb, limit));
    const stream = {
      path: streamPath,
      duration: await probeDuration(streamFile),
      loudness: TARGET_LUFS,
      // Report the ceiling when the limiter is holding the peak down.
      peak: Math.min(limit ? -1 : 0, Math.round((measured.peak + gainDb) * 10) / 10),
    };
    const streamHash = await sha256(streamFile);
    stream.revision = `${streamHash}-${Math.floor(Date.now() / 1000)}`;
    entry.stream = stream;
    files[streamPath] = streamFile;

    const sourceHash = await sha256(source);
    const hlsRev = hlsRevision(sourceHash);
    const hlsPath = `stream-hls/${key}/${hlsRev}`;
    const hlsRoot = join(original, 'hls');
    await mkdir(hlsRoot, {recursive: true});
    const hlsFiles = [];
    for (const variant of HLS_VARIANTS) {
      const variantDir = join(hlsRoot, variant.name);
      await mkdir(variantDir, {recursive: true});
      await run('ffmpeg', hlsArgs(source, variant, gainDb, limit), {cwd: variantDir});
      hlsFiles.push({path: `${hlsPath}/${variant.name}/init.mp4`, file: join(variantDir, 'init.mp4')});
      const {out} = await run('find', [variantDir, '-type', 'f', '-name', 'seg*.m4s', '-print'], {capture: true});
      for (const localPath of out.trim().split('\n').filter(Boolean)) {
        hlsFiles.push({path: `${hlsPath}/${variant.name}/${localPath.split('/').pop()}`, file: localPath});
      }
      hlsFiles.push({path: `${hlsPath}/${variant.name}/index.m3u8`, file: join(variantDir, 'index.m3u8')});
    }
    const masterPath = `${hlsPath}/master.m3u8`;
    const masterFile = join(hlsRoot, 'master.m3u8');
    await writeFile(masterFile, masterPlaylist());
    hlsFiles.push({path: masterPath, file: masterFile});
    entry.hls = {path: masterPath, revision: hlsRev};
    for (const asset of hlsFiles) files[asset.path] = asset.file;

    for (const mode of RENDITIONS) {
      const file = track.audioVersions?.[mode];
      if (!file?.path) continue;
      const renditionSource = join(original, `${mode}${file.path.match(/\.[a-z0-9]+$/i)?.[0] || '.mp3'}`);
      try {
        await download(BUCKET_URL(bucket, file.path), renditionSource);
      } catch (error) {
        console.warn(`  ${key}: ${mode} source missing (${error.message})`);
        continue;
      }
      const renditionMeasured = await measureLoudness(renditionSource);
      // Match the original's *normalised* loudness, so a switch is seamless and
      // the player needs no reference download to work it out.
      const renditionGain = Math.max(-20, Math.min(20, TARGET_LUFS - renditionMeasured.lufs));
      const renditionLimit = renditionMeasured.peak + renditionGain > -1;
      const out = join(original, `${mode}.m4a`);
      await run('ffmpeg', encodeArgs(renditionSource, out, renditionGain, renditionLimit));
      const path = `versions/${key}/${mode}.m4a`;
      const renditionEntry = {
        path,
        duration: await probeDuration(out),
        loudness: TARGET_LUFS,
        peak: Math.min(renditionLimit ? -1 : 0, Math.round((renditionMeasured.peak + renditionGain) * 10) / 10),
      };
      renditionEntry.revision = `${await sha256(out)}-${Math.floor(Date.now() / 1000)}`;
      entry[mode] = renditionEntry;
      files[path] = out;
      await rm(renditionSource, {force: true});
    }
    // Move everything into the upload tree before the temp files disappear.
    for (const [path, file] of Object.entries(files)) {
      const target = join(outDir, path);
      await mkdir(dirname(target), {recursive: true});
      await run('cp', [file, target]);
    }
    return {entry};
  } finally {
    if (!keep) await rm(original, {recursive: true, force: true});
  }
}

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({length: Math.min(limit, items.length)}, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('build-streams: --bucket --site --batch --concurrency --limit --only refs --force --dry-run');
    return;
  }
  const workDir = await mkdtemp(join(tmpdir(), 'streams-'));
  console.log(`work dir ${workDir}`);

  const index = await readPublished(args.bucket);
  const done = index?.tracks || {};
  console.log(`index already has ${Object.keys(done).length} track(s)`);

  const catalogResponse = await fetch(`${args.site}/api/catalog`, {signal: AbortSignal.timeout(60_000)});
  if (!catalogResponse.ok) throw new Error(`catalogue unavailable (${catalogResponse.status})`);
  const catalog = await catalogResponse.json();
  const all = (catalog.tracks || []).map((track) => ({
    id: track.id,
    ref: track.videoId ? `video:${track.videoId}` : `id:${track.id}`,
    hfPath: track.hfPath,
    size: Number(track.size) || 0,
    audioVersions: track.audioVersions || {},
    downloadUrl: BUCKET_URL(args.bucket, track.hfPath),
  })).filter((track) => track.id && track.hfPath);

  let queue = all.filter((track) => args.only.length ? args.only.some((needle) => track.ref.includes(needle) || track.id.includes(needle)) : true);
  if (!args.force) queue = queue.filter((track) => !done[track.ref]?.stream);
  if (args.shards > 1) queue = queue.filter((_, position) => position % args.shards === args.shard);
  if (args.limit) queue = queue.slice(0, args.limit);
  console.log(`${queue.length} track(s) to encode (${all.length} in catalogue)`);

  const stamp = Math.floor(Date.now() / 1000);
  let encoded = 0;
  let failed = 0;
  let before = 0;
  let after = 0;
  for (let start = 0; start < queue.length; start += args.batch) {
    const batch = queue.slice(start, start + args.batch);
    const batchDir = join(workDir, `batch-${stamp}-${start}`);
    const entries = {};
    const outDir = join(batchDir, 'out');
    await mapLimit(batch, args.concurrency, async (track) => {
      try {
        const result = await encodeOne(track, batchDir, outDir, {bucket: args.bucket, keep: args.keep});
        if (!result) return;
        entries[track.ref] = result.entry;
        const size = await stat(join(outDir, result.entry.stream.path)).then((value) => value.size).catch(() => 0);
        const sourceSize = track.size || 0;
        if (size && sourceSize) { before += sourceSize; after += size; }
        encoded++;
        console.log(`  ok ${track.ref} ${(size / 1048576).toFixed(2)}MB`);
      } catch (error) {
        failed++;
        console.warn(`  !! ${track.ref} ${error.message}`);
      }
    });
    if (Object.keys(entries).length) {
      let publishable = entries;
      if (!args.dryRun) {
        await hf(['buckets', 'sync', outDir, `hf://buckets/${args.bucket}`]);
        const {verified, dropped} = await verifyRemote(args.bucket, entries);
        publishable = verified;
        if (dropped) console.warn(`  ${dropped} object(s) failed to upload`);
      }
      if (Object.keys(publishable).length) {
        await publishIndex(args.bucket, workDir, publishable, {dryRun: args.dryRun});
      }
      console.log(`batch ${start / args.batch + 1}: ${Object.keys(publishable).length} published`);
    }
    if (!args.keep) await rm(batchDir, {recursive: true, force: true});
    console.log(`progress ${encoded} encoded, ${failed} failed`);
  }
  if (before && after) {
    console.log(`original bytes ${(before / 1048576).toFixed(1)}MB -> stream ${(after / 1048576).toFixed(1)}MB (${Math.round((1 - after / before) * 100)}% smaller)`);
  }
  if (!args.keep) await rm(workDir, {recursive: true, force: true});
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => { console.error(error); process.exit(1); });
}
