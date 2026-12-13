#!/usr/bin/env node
/* Report-only audit of the public Aura catalogue.
 *
 * "Well curated" needs a number, not an impression. This reads the same three
 * sources the app reads — the bucket tree, manifest.json, and the edge
 * catalogue — and reports the drift between them: manifest keys whose file no
 * longer exists, files no visitor can ever reach, tracks that reach the player
 * without metadata, and how much of the library's storage is unplayable.
 *
 * It never writes. Pruning is a separate, explicit decision.
 *
 *   node scripts/audit-catalog.mjs            human summary
 *   node scripts/audit-catalog.mjs --json     machine output
 *   node scripts/audit-catalog.mjs --target 5000   headroom against a goal
 */
import process from 'node:process';

const BUCKET = 'Angelrider/sonora';
const TREE_URL = `https://huggingface.co/api/buckets/${BUCKET}/tree?recursive=true&limit=1000`;
const MANIFEST_URL = `https://huggingface.co/buckets/${BUCKET}/resolve/manifest.json`;
const EDGE_URL = 'https://aura-music-01g.pages.dev/api/catalog';

/* Mirrors isPrunedArtist() in src/core/catalog.ts. Kept as a copy so this
   script cannot silently change what the site hides. */
const PRUNED = ['michael jackson', 'weeknd', 'jackson 5', 'the jacksons', 'jacksons'];
const isPruned = (text) => {
  const t = String(text || '').toLowerCase();
  return PRUNED.some((key) => t.includes(key));
};
const AUDIO_RE = /\.(mp3|opus|webm|m4a|flac|wav|aac|ogg)$/i;
const VIDEO_ID_RE = /\[([A-Za-z0-9_-]{11})\]$/;
const videoIdOf = (path) => VIDEO_ID_RE.exec(path.replace(/\.[^.]+$/, ''))?.[1] || '';
/* Upload-pipeline fixtures, not music: "Chain Tester" entries use zzz-prefixed
   placeholder ids when the batching workflow is exercised end to end. */
const isFixture = (videoId, entry) =>
  /^zzz/.test(videoId) || /^chain tester$/i.test(String(entry?.a || '').trim());

const args = new Set(process.argv.slice(2));
const asJson = args.has('--json');
const targetIndex = process.argv.indexOf('--target');
const target = targetIndex > 0 ? Number(process.argv[targetIndex + 1]) || 0 : 0;

async function listTree() {
  const items = [];
  const seen = new Set();
  let url = TREE_URL;
  for (let page = 0; url && page < 400; page++) {
    const response = await fetch(url);
    if (!response.ok) throw new Error(`bucket listing failed (HTTP ${response.status})`);
    const batch = await response.json();
    if (!Array.isArray(batch)) throw new Error('unexpected bucket listing format');
    for (const item of batch) {
      if (typeof item?.path === 'string' && !seen.has(item.path)) {
        seen.add(item.path);
        items.push(item);
      }
    }
    const next = /<([^>]+)>;\s*rel="next"/.exec(response.headers.get('link') || '');
    url = next ? next[1] : null;
  }
  return items;
}

const kb = (bytes) => `${Math.round(bytes / 1024)} KB`;
const gb = (bytes) => `${(bytes / 1e9).toFixed(2)} GB`;

async function main() {
  const [items, manifestResponse] = await Promise.all([listTree(), fetch(MANIFEST_URL)]);
  const manifest = manifestResponse.ok ? await manifestResponse.json() : {};
  const entries = manifest?.tracks && typeof manifest.tracks === 'object' ? manifest.tracks : {};

  const files = items.map((item) => item.path);
  /* Originals are the playable library. Renditions and the AAC streaming
     encodes are audio files too, so both folders have to be excluded or the
     track count silently triples. */
  const isRenditionDir = (path) => path.startsWith('versions/') || path.startsWith('stream/');
  const originals = items.filter((item) => AUDIO_RE.test(item.path) && !isRenditionDir(item.path));
  const versions = items.filter((item) => item.path.startsWith('versions/'));
  const byVideo = new Map();
  for (const item of originals) {
    const id = videoIdOf(item.path);
    if (id) byVideo.set(id, item.path);
  }

  const prunedFiles = originals.filter((item) => isPruned(item.path));
  const reachable = originals.filter((item) => !isPruned(item.path));

  const deadManifest = [];
  const fixtures = [];
  const missingMeta = [];
  for (const [videoId, entry] of Object.entries(entries)) {
    if (isFixture(videoId, entry)) { fixtures.push(videoId); continue; }
    if (!byVideo.has(videoId)) deadManifest.push({ videoId, ...entry });
    else if (typeof entry?.d !== 'number' || !entry?.y) missingMeta.push({ videoId, ...entry });
  }
  const seenMissing = new Set(missingMeta.map((entry) => entry.videoId));
  for (const item of reachable) {
    const id = videoIdOf(item.path);
    if (id && !entries[id] && !seenMissing.has(id)) {
      seenMissing.add(id);
      missingMeta.push({ videoId: id, path: item.path });
    }
  }

  const versionVideos = new Set(versions.map((item) => item.path.split('/')[1]).filter(Boolean));
  const orphanRenditions = [...versionVideos].filter((id) => !byVideo.has(id));
  const storedBytes = items.reduce((sum, item) => sum + (Number(item.size) || 0), 0);
  const unplayableBytes = prunedFiles.reduce((sum, item) => sum + (Number(item.size) || 0), 0);

  let edge = null;
  try {
    const response = await fetch(EDGE_URL);
    if (response.ok) {
      const payload = await response.json();
      const tracks = Array.isArray(payload?.tracks) ? payload.tracks : [];
      edge = {
        tracks: tracks.length,
        bytes: JSON.stringify(tracks).length,
        artists: new Set(tracks.map((t) => t.artist).filter(Boolean)).size,
        runtimeSec: tracks.reduce((sum, t) => sum + (Number(t.duration) || 0), 0),
      };
    }
  } catch { /* the edge catalogue is diagnostic, not required */ }

  const report = {
    bucket: BUCKET,
    files: { total: items.length, audio: originals.length, renditions: versions.length, stored: storedBytes },
    library: {
      playable: reachable.length,
      prunedFiles: prunedFiles.length,
      prunedBytes: unplayableBytes,
      manifestEntries: Object.keys(entries).length,
      manifestDead: deadManifest.length,
      manifestFixtures: fixtures.length,
      missingMetadata: missingMeta.length,
      orphanRenditions: orphanRenditions.length,
    },
    edge,
    target: target || undefined,
  };

  if (asJson) {
    process.stdout.write(JSON.stringify({ ...report, details: { deadManifest, fixtures, missingMeta, prunedFiles: prunedFiles.map((i) => i.path) } }, null, 2) + '\n');
    return;
  }

  const pad = (label, value) => console.log(`  ${String(label).padEnd(28)} ${value}`);
  console.log(`\nAura catalogue audit — ${BUCKET}\n`);
  console.log('Storage');
  pad('files in bucket', report.files.total);
  pad('  playable originals', report.files.audio);
  pad('  rendition files', report.files.renditions);
  pad('total stored', gb(report.files.stored));
  console.log('\nLibrary');
  pad('playable tracks', report.library.playable);
  if (report.library.prunedFiles) pad('pruned files stored (dead)', `${report.library.prunedFiles} (${kb(report.library.prunedBytes)})`);
  if (target) {
    const headroom = target - report.library.playable;
    pad(`target ${target}`, headroom > 0 ? `${headroom} to go` : `${-headroom} past target`);
  }
  console.log('\nDrift');
  pad('manifest entries', report.library.manifestEntries);
  pad('  dead keys', report.library.manifestDead);
  pad('  pipeline fixtures', report.library.manifestFixtures);
  pad('tracks missing metadata', report.library.missingMetadata);
  pad('orphan rendition sets', report.library.orphanRenditions);
  if (edge) {
    console.log('\nEdge catalogue');
    pad('tracks served', edge.tracks);
    pad('artists', edge.artists);
    pad('runtime', `${Math.floor(edge.runtimeSec / 3600)}h ${Math.round((edge.runtimeSec % 3600) / 60)}m`);
    pad('payload (uncompressed)', kb(edge.bytes));
  }
  const issues = report.library.manifestDead + report.library.manifestFixtures + report.library.orphanRenditions + report.library.prunedFiles;
  console.log(issues ? `\n${issues} hygiene issue(s). Report only — nothing was changed.\n` : '\nNo hygiene issues found.\n');
}

main().catch((error) => {
  console.error(`audit failed: ${error.message}`);
  process.exitCode = 1;
});
