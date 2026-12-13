#!/usr/bin/env node
/* An artist catalogue sweep that runs on your machine instead of the Worker.

   The deployed admin Function can do this sweep, but only within a Worker CPU
   budget — cold (uncached) sweeps of a real discography overrun it and
   Cloudflare answers with `error code: 1102`. That is fine for one artist you
   are looking at; it is not fine for walking 268 of them.

   The algorithm here is a direct port of `ytArtistSongs` in
   functions/api/admin.ts: search for the artist, pick the best channel, page
   its uploads, expand album tiles and the compilations that name the artist,
   then keep only tracks that actually credit them. Same InnerTube endpoints,
   same shapes — only the CPU is yours.

   Node has no per-request CPU cap, so this walks a whole library. Be a good
   citizen anyway: requests are serialised with a gap between them.
*/

const HL = 'en';
const GL = 'US';
const CLIENT_VERSION = '1.20250915.01.00';

const ARTIST_MAX_TRACKS = 500;
const ARTIST_CRAWL_CAP = 900;
const ARTIST_MAX_PAGES = 4;
const ARTIST_MAX_CHANNELS = 2;
const ARTIST_MAX_ALBUMS = 14;
const ARTIST_MAX_LISTS = 8;
const ARTIST_MAX_GENERIC_LISTS = 8;
const ARTIST_MAX_FEATURED = 6;
const ARTIST_FETCH_CONCURRENCY = 3;
const REQUEST_GAP_MS = 250;

const CHANNEL_ID_RE = /^UC[A-Za-z0-9_-]{22}$/;
const VARIANT_RE = /\(|\bremix\b|\bmix\b|\blive\b|\bedit\b|\bversion\b|\bdemo\b|\bacoustic\b|\bremaster/i;
const JUNK_TITLE_RE =
  /\s\/\s|\bmedley\b|\bmashup\b|\bmegamix\b|\bmixtape\b|\binterlude\b|\bintro\b|\bsegment\b|\binterview\b|\bspeech\b|\bbts\b|behind[\s-]the[\s-]scenes|\btrailer\b|\bteaser\b|\basmr\b|\bpodcast\b|\bvlog\b|\bdocumentary\b|\bmaking\s+of\b|\breaction\b|\bsneak\s+peek\b|\bfirst\s+look\b|\bpress\s+conference\b|\bshort\s+film\b|\baudio\s+description\b|\bpreview\b|\bsnippet\b|\bexcerpt\b|\bsample\b|\(poem\)|\bpoem\b|\bspoken\s+word\b|\bpoetry\b|\baudiobook\b|\bvisuali[sz]ation\b|\bgameplay\b|\blive\s+set\b|\bfull\s+(set|show|experience|concert)\b|\bawards?\b|\bgrammy\b|\btakeover\b|\blive\s+at\b|\blivestream\b|\bmulticam\b|\bgame\s+play\b|\b(bgmi|pubg\w*|fortnite|minecraft)\b/i;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const normName = (value) => String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const runsText = (node) =>
  Array.isArray(node?.runs) ? node.runs.map((run) => run?.text || '').join('') : String(node?.simpleText || '');

let lastRequestAt = 0;
async function postJson(url, body, origin) {
  /* One request at a time, with a gap: YouTube throttles bursts from a single
     address, and being asked to solve a captcha mid-sweep would end the run. */
  const since = Date.now() - lastRequestAt;
  if (since < REQUEST_GAP_MS) await sleep(REQUEST_GAP_MS - since);
  lastRequestAt = Date.now();
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36',
      origin,
      referer: origin + '/',
      'x-youtube-client-name': '67',
      'x-youtube-client-version': CLIENT_VERSION,
    },
    body: JSON.stringify({
      context: { client: { clientName: 'WEB_REMIX', clientVersion: CLIENT_VERSION, hl: HL, gl: GL } },
      ...body,
    }),
    signal: AbortSignal.timeout(45000),
  });
  if (response.status === 429) {
    await sleep(15000);
    const retry = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    if (!retry.ok) throw new Error(`search throttled (HTTP ${retry.status})`);
    return retry.json();
  }
  if (!response.ok) throw new Error(`InnerTube HTTP ${response.status}`);
  return response.json();
}
const ytSearch = (query) =>
  postJson('https://music.youtube.com/youtubei/v1/search?prettyPrint=false', { query }, 'https://music.youtube.com');
const ytBrowse = (browseId) =>
  postJson('https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', { browseId }, 'https://music.youtube.com');
const ytContinuation = (continuation) =>
  postJson('https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', { continuation }, 'https://music.youtube.com');

function findContinuation(node) {
  if (!node || typeof node !== 'object') return null;
  if (Array.isArray(node)) {
    for (const entry of node) {
      const found = findContinuation(entry);
      if (found) return found;
    }
    return null;
  }
  const next = node.nextContinuationData?.continuation ?? node.reloadContinuationData?.continuation;
  if (typeof next === 'string') return next;
  for (const key of Object.keys(node)) {
    const found = findContinuation(node[key]);
    if (found) return found;
  }
  return null;
}

function channelIdsFromSearch(data) {
  const out = [];
  const seen = new Set();
  (function walk(node) {
    if (!node || typeof node !== 'object' || seen.size > 40) return;
    if (Array.isArray(node)) return node.forEach(walk);
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (typeof value === 'string' && CHANNEL_ID_RE.test(value)) {
        if (!seen.has(value)) { seen.add(value); out.push(value); }
      } else if (value && typeof value === 'object') walk(value);
    }
  })(data);
  return out;
}

function channelCatalogue(data) {
  let uploads = null;
  const albums = [];
  const lists = [];
  const featured = [];
  (function walk(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) return node.forEach(walk);
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (typeof value === 'string' && /^OLAK[A-Za-z0-9_-]+$/.test(value)) {
        uploads = uploads || value;
      } else if (key === 'musicTwoRowItemRenderer' && value?.navigationEndpoint?.browseEndpoint?.browseId) {
        const id = value.navigationEndpoint.browseEndpoint.browseId;
        const title = runsText(value.title);
        if (/^MPRE/.test(id)) albums.push({ id, title });
        else if (/^VLPL/.test(id)) lists.push({ id, title });
        else if (/RDCLAK/.test(id)) featured.push({ id, title });
      } else if (value && typeof value === 'object') walk(value);
    }
  })(data);
  return { uploads, albums, lists, featured };
}

function channelTitle(data) {
  const microformat = data?.microformat?.microformatDataRenderer?.title;
  if (typeof microformat === 'string' && microformat.trim()) return microformat.trim();
  return '';
}

function collectSongItems(node, out, cap) {
  if (!node || typeof node !== 'object' || out.length >= cap) return;
  if (Array.isArray(node)) {
    for (const entry of node) collectSongItems(entry, out, cap);
    return;
  }
  const renderer = node.musicResponsiveListItemRenderer;
  if (renderer) {
    const videoId = renderer?.playlistItemData?.videoId;
    if (videoId && !out.some((track) => track.videoId === videoId)) {
      const columns = (renderer.flexColumns || []).map((column) =>
        runsText(column?.musicResponsiveListItemFlexColumnRenderer?.text),
      );
      const duration =
        renderer?.fixedColumns?.[0]?.musicResponsiveListItemFixedColumnRenderer?.text?.runs?.[0]?.text ??
        renderer?.lengthText?.runs?.[0]?.text ??
        null;
      out.push({
        videoId,
        title: (columns[0] || '').trim(),
        sub: (columns[1] || '').trim(),
        duration: typeof duration === 'string' ? duration.trim() : null,
        isLive: false,
      });
    }
    return;
  }
  for (const key of Object.keys(node)) collectSongItems(node[key], out, cap);
}

async function browseItems(listId, pages, cap) {
  const out = [];
  const first = await ytBrowse(listId);
  collectSongItems(first, out, cap);
  let continuation = findContinuation(first);
  for (let page = 0; continuation && page < pages && out.length < cap; page += 1) {
    const more = await ytContinuation(continuation);
    const before = out.length;
    collectSongItems(more, out, cap);
    continuation = out.length > before ? findContinuation(more) : null;
  }
  return out;
}

const byArtist = (track, want) => {
  const primary = normName(String(track.sub || '').split('•')[0].split(',')[0]);
  if (primary === want) return true;
  if (normName(track.sub).includes(want)) return true;
  return normName(track.title).includes(want);
};

const stripArtistPrefix = (title, artist) => {
  const escaped = artist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return String(title || '').replace(new RegExp('^\\s*' + escaped + '\\s*[-–—:]\\s*', 'i'), '').trim();
};

/* Mirrors `ytArtistSongs`: sweep up to two channels, prefer the one whose title
   matches exactly, and expand albums only for the best channel. */
export async function sweepArtistLocal(query) {
  const want = normName(query);
  const search = await ytSearch(query);
  const channels = channelIdsFromSearch(search);
  if (!channels.length) return { artist: query, channels: [], tracks: [], truncated: false };

  const sweeps = [];
  for (const channelId of channels) {
    if (sweeps.length >= ARTIST_MAX_CHANNELS) break;
    let head;
    try {
      head = await ytBrowse(channelId);
    } catch {
      continue;
    }
    const catalogue = channelCatalogue(head);
    if (!catalogue.uploads && !catalogue.albums.length) continue;
    const title = channelTitle(head);
    const exact = normName(title) === want;
    const deep = sweeps.length === 0;
    const tracks = [];

    if (catalogue.uploads) {
      try {
        tracks.push(...(await browseItems('VL' + catalogue.uploads, ARTIST_MAX_PAGES, ARTIST_CRAWL_CAP)));
      } catch { /* keep whatever landed */ }
    }

    if (deep) {
      const jobs = [];
      for (const album of catalogue.albums.slice(0, ARTIST_MAX_ALBUMS)) {
        jobs.push({ id: album.id, album: album.title, strict: false });
      }
      for (const list of catalogue.lists) {
        if (jobs.length >= ARTIST_MAX_ALBUMS + ARTIST_MAX_LISTS) break;
        if (!normName(list.title).startsWith(want + ' ')) continue;
        jobs.push({ id: list.id, album: '', strict: true });
      }
      const generic = catalogue.lists
        .filter((list) => !normName(list.title).startsWith(want + ' '))
        .sort((left, right) => Number(normName(right.title).includes(want)) - Number(normName(left.title).includes(want)))
        .slice(0, ARTIST_MAX_GENERIC_LISTS);
      for (const list of generic) jobs.push({ id: list.id, album: '', strict: true });
      for (const item of catalogue.featured
        .sort((left, right) => Number(normName(right.title).includes(want)) - Number(normName(left.title).includes(want)))
        .slice(0, ARTIST_MAX_FEATURED)) {
        jobs.push({ id: item.id, album: '', strict: true });
      }

      for (let index = 0; index < jobs.length; index += ARTIST_FETCH_CONCURRENCY) {
        const slice = jobs.slice(index, index + ARTIST_FETCH_CONCURRENCY);
        const results = await Promise.all(slice.map(async (job) => {
          try {
            return (await browseItems(job.id, 1, ARTIST_CRAWL_CAP)).map((track) => {
              const credits = String(track.sub || '').split('•')[0].trim();
              let sub = credits || query;
              if (job.album && !sub.includes('•')) sub += ' • ' + job.album;
              return { ...track, sub, _album: job.album, _strict: job.strict };
            });
          } catch {
            return [];
          }
        }));
        for (const list of results) tracks.push(...list);
        if (tracks.length >= ARTIST_CRAWL_CAP) break;
      }
    }

    sweeps.push({ title, exact, tracks });
    if (exact && tracks.filter((track) => byArtist(track, want)).length >= 200) break;
  }

  /* Credit filter, then one row per song: a plain studio cut beats a remix, a
     live take or a compilation duplicate of the same title. */
  const best = new Map();
  const seenIds = new Set();
  for (const sweep of sweeps.sort((left, right) => Number(right.exact) - Number(left.exact))) {
    for (const track of sweep.tracks) {
      if (seenIds.has(track.videoId)) continue;
      seenIds.add(track.videoId);
      const album = track._album;
      const strict = track._strict === true;
      if (!(byArtist(track, want) || (sweep.exact && !!album && !strict))) continue;
      const title = stripArtistPrefix(track.title, query);
      if (JUNK_TITLE_RE.test(title)) continue;
      const key = normName(title.replace(VARIANT_RE, ''));
      const candidate = title === track.title ? track : { ...track, title };
      const previous = best.get(key);
      if (!previous) {
        best.set(key, candidate);
        continue;
      }
      const score = (row) => {
        let points = 0;
        if (!VARIANT_RE.test(row.title)) points += 4;
        if (normName(String(row.sub || '').split('•')[0]).includes(want)) points += 1;
        if (row._album) points += 2;
        if (!/live/i.test(row.title)) points += 1;
        if (row.duration) points += 0.5;
        return points;
      };
      if (score(candidate) > score(previous)) best.set(key, candidate);
    }
  }

  const tracks = [...best.values()].slice(0, ARTIST_MAX_TRACKS);
  return {
    artist: query,
    channels: sweeps.map((sweep) => sweep.title).filter(Boolean),
    tracks: tracks.map(({ videoId, title, sub, duration, isLive }) => ({ videoId, title, sub, duration, isLive })),
    truncated: best.size > ARTIST_MAX_TRACKS,
  };
}
