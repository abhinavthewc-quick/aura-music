#!/usr/bin/env node
/* Choose which discovered tracks deserve a place in the library.

   expand-catalog.mjs answers "what exists that we don't have". This answers the
   harder question — "which of it belongs here" — with rules you can read,
   argue with and change, instead of a black box.

   The allocation is breadth first, then depth: every artist you already curate
   gets a share before any single artist gets a deep cut, so a 163-track a-ha
   sweep cannot crowd out 200 other artists. Within an artist, rows are ranked
   by how much they look like studio album tracks rather than live takes,
   karaoke, remixes or "slowed + reverb" edits.

   Usage
     node scripts/curate-candidates.mjs --in catalog-plan/candidates.csv \
       --out catalog-plan/approved --target 4400 --per-artist-max 40

   Writes approved.csv (with the score and the reasons), urls.txt and
   meta.json in the workflow's dispatch format.
*/

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';

function arg(name, fallback = undefined) {
  const index = process.argv.indexOf('--' + name);
  if (index === -1) return fallback;
  const next = process.argv[index + 1];
  return next && !next.startsWith('--') ? next : true;
}
const INPUT = String(arg('in', 'catalog-plan/candidates.csv'));
const OUT = String(arg('out', 'catalog-plan/approved'));
const TARGET = Number(arg('target', '4400'));
const CEILING = Number(arg('per-artist-max', '40'));
const KEEP_FLAGGED = Boolean(arg('keep-flagged', false));

/* Hard rejects: these are not the recording anyone means when they ask for the
   song. Everything else is a scoring penalty, so a rare track never disappears
   just because its title mentions "live". */
const REJECT = [
  /\bkaraoke\b/i, /\binstrumental\b/i, /\bnightcore\b/i, /\bslowed\b/i, /\breverb\b/i,
  /\bsped\s*up\b/i, /\b8d\b/i, /\bbass\s*boost/i, /\bmashup\b/i, /\bmedley\b/i,
  /\breaction\b/i, /\btutorial\b/i, /\blesson\b/i, /\bhow to play\b/i,
  /\bcover(ed)? by\b/i, /\bremake\b/i, /\bai\s*(cover|version)\b/i, /\bchipmunk\b/i,
];
/* Penalties: plausible audio, but rarely what a library wants first. */
const PENALTY = [
  { re: /\(live\b|\blive (at|in|from)\b|\blive version\b/i, points: 45, note: 'live' },
  { re: /\bremix\b|\bmix\b\s*\)|\bclub mix\b|\bdub mix\b/i, points: 35, note: 'remix' },
  { re: /\bdemo\b/i, points: 30, note: 'demo' },
  { re: /\bextended\b|\bradio edit\b|\b12" version\b/i, points: 20, note: 'edit' },
  { re: /\bacoustic\b|\bunplugged\b/i, points: 15, note: 'acoustic' },
  { re: /\bcover\b/i, points: 15, note: 'cover' },
  { re: /\bfrom ["“]|\bfrom the (movie|film)\b/i, points: 5, note: 'soundtrack-credit' },
];
/* Bonus: a real studio album beats a hits package, because the album is the
   context the track belongs to. */
const COMPILATION = /\bgreatest hits\b|\bbest of\b|\bvery best\b|\bcollection\b|\banthology\b|\bessential\b|\bhits\b|\bplaylist\b|\bcompilation\b|\bsingles\b|\bthe singles\b/i;

const norm = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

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

const mmss = (value) => {
  const match = /^(\d+):(\d{2})(?::(\d{2}))?$/.exec(String(value || '').trim());
  if (!match) return 0;
  return match[3] ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : Number(match[1]) * 60 + Number(match[2]);
};

function score(row) {
  const title = row.title || '';
  const album = row.album || '';
  const seconds = mmss(row.runtime);
  const notes = [];
  let points = 100;

  if (REJECT.some((re) => re.test(title))) return { points: -1, notes: ['rejected'] };
  for (const rule of PENALTY) {
    if (rule.re.test(title)) { points -= rule.points; notes.push(rule.note); }
  }
  if (album) {
    points += 20;
    if (COMPILATION.test(album)) { points -= 15; notes.push('hits-package'); }
  } else {
    points -= 10;
    notes.push('no-album');
  }
  if (seconds) {
    if (seconds >= 100 && seconds <= 420) points += 15;
    else if (seconds > 600) points -= 20;
  }
  if (!title.trim()) points -= 40;
  return { points, notes };
}

async function main() {
  const rows = parseCsv(await readFile(INPUT, 'utf8'));
  const candidates = [];
  let rejected = 0;
  let skippedFlag = 0;

  for (const row of rows) {
    if (!row.videoId) continue;
    if (row.flag && !KEEP_FLAGGED) {
      /* "too-short"/"too-long"/"live" were flagged at discovery; honour that
         unless the caller explicitly wants the full pile. */
      skippedFlag += 1;
      continue;
    }
    const verdict = score(row);
    if (verdict.points < 0) { rejected += 1; continue; }
    /* Group by the artist we swept, not the credit line: a compilation puts an
       Indian film credit list on every track, and 6,000 unique credit strings
       would otherwise outvote the 262 real artists. */
    const artistKey = norm(row.seed || row.artist) || 'unknown';
    candidates.push({ ...row, artistKey, seconds: mmss(row.runtime), score: verdict.points, notes: verdict.notes });
  }

  /* One recording can surface as several rows (album + compilation + single).
     Keep the best-scoring one per title within each artist. */
  const byTitle = new Map();
  for (const row of candidates) {
    const key = row.artistKey + '|' + norm(row.title);
    const current = byTitle.get(key);
    if (!current || row.score > current.score) byTitle.set(key, row);
  }
  const unique = [...byTitle.values()];

  const artists = new Map();
  for (const row of unique) {
    if (!artists.has(row.artistKey)) artists.set(row.artistKey, []);
    artists.get(row.artistKey).push(row);
  }
  for (const list of artists.values()) list.sort((left, right) => right.score - left.score || left.title.localeCompare(right.title));

  /* Round-robin across artists: round 1 gives every artist its best track,
     round 2 the second best, and so on, until the target is met or every
     artist is exhausted. This is what stops one prolific artist from eating
     the whole budget, and it degrades gracefully when the target is smaller
     than the artist count. */
  const picked = [];
  const taken = new Map();
  const order = [...artists.keys()].sort((left, right) => artists.get(right)[0].score - artists.get(left)[0].score);
  let progressed = true;
  while (picked.length < TARGET && progressed) {
    progressed = false;
    for (const artistKey of order) {
      if (picked.length >= TARGET) break;
      const list = artists.get(artistKey);
      const count = taken.get(artistKey) || 0;
      if (count >= CEILING) continue;
      if (count >= list.length) continue;
      picked.push(list[count]);
      taken.set(artistKey, count + 1);
      progressed = true;
    }
  }

  picked.sort((left, right) => left.artist.localeCompare(right.artist) || right.score - left.score);

  await mkdir(path.dirname(OUT), { recursive: true });
  const columns = ['seed', 'artist', 'title', 'album', 'runtime', 'videoId', 'url', 'score', 'notes'];
  const csv = [columns.join(',')]
    .concat(picked.map((row) => columns.map((column) => {
      const value = column === 'notes' ? row.notes.join('+') : row[column];
      const text = String(value ?? '');
      return /[",\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
    }).join(',')))
    .join('\n');
  await writeFile(OUT + '.csv', csv + '\n', 'utf8');
  await writeFile(OUT + '-urls.txt', picked.map((row) => row.url).join('\n') + '\n', 'utf8');
  await writeFile(
    OUT + '-meta.json',
    JSON.stringify(picked.map((row) => ({ id: row.videoId, title: row.title, artist: row.artist, album: row.album })), null, 2),
    'utf8',
  );

  const perArtist = [...taken.entries()].sort((left, right) => right[1] - left[1]);
  const notes = new Map();
  for (const row of picked) for (const note of row.notes) notes.set(note, (notes.get(note) || 0) + 1);

  process.stdout.write([
    `Candidates read          ${rows.length}`,
    `  skipped at discovery   ${skippedFlag} (flagged live / too-short / too-long)`,
    `  rejected by rule       ${rejected}`,
    `  duplicate titles       ${candidates.length - unique.length}`,
    `  unique by artist+title ${unique.length}`,
    '',
    `Selected                 ${picked.length} of a ${TARGET} target`,
    `  artists represented    ${taken.size} of ${artists.size} swept`,
    `  deepest artist         ${perArtist[0]?.[0] || '—'} (${perArtist[0]?.[1] || 0})`,
    `  clean (unmarked)      ${picked.filter((row) => !row.notes.length).length}`,
    ...(notes.size ? ['', 'Why rows were marked down', ...[...notes.entries()].sort((l, r) => r[1] - l[1]).map(([name, count]) => `  ${name.padEnd(18)} ${count}`)] : []),
    '',
    `  ${OUT}.csv          review and delete`,
    `  ${OUT}-urls.txt     dispatch format`,
    `  ${OUT}-meta.json    manifest titles`,
  ].join('\n') + '\n');
}

main().catch((error) => {
  process.stderr.write('curate-candidates failed: ' + (error?.stack || error) + '\n');
  process.exitCode = 1;
});
