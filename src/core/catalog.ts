import { artistMatchKey } from './artist-names';
import { isAudioVersionPath, normalizeAudioVersions, normalizeHlsFile, normalizeStreamFile, parseAudioVersionsIndex } from './audio-versions';

/* Dynamic catalog: lists tracks (audio + cover art) from the public
   Hugging Face storage bucket at runtime instead of hardcoding them.
   Result is cached in localStorage so the library paints instantly and
   still works offline; a background refresh keeps it in sync.
   Optional extras (album / year / duration) come from the bucket's
   manifest.json, written by the upload workflow and keyed by video ID. */

export const HF_BUCKET_ID = 'Angelrider/sonora';
const HF_TREE_URL = `https://huggingface.co/api/buckets/${HF_BUCKET_ID}/tree?recursive=true`;
const CACHE_KEY = 'auraHfCatalog_v1';

/* The bucket listing is paginated at 1,000 entries with a cursor. A curated
   library in the low thousands needs tens of pages; 400 leaves room for a very
   large one while a broken/looping cursor still terminates. Exported so the
   Pages Function follows the exact same bound instead of drifting. */
export const MAX_TREE_PAGES = 400;

const AUDIO_RE = /\.(mp3|opus|webm|m4a|flac|wav|aac|ogg)$/i;
const COVER_RE = /\.(jpe?g|png|webp|gif)$/i;
const VIDEO_ID_SUFFIX_RE = /\s\[[A-Za-z0-9_-]{11}\]$/;
const VIDEO_ID_RE = /\[([A-Za-z0-9_-]{11})\]$/;

/* Tracks hidden from the library — duplicates or pruned artists.
   Applied to BOTH fresh fetches and cached catalogs so removal is instant. */
const HIDDEN_TRACK_PATTERNS: string[] = [
  '[34Na4j8AVgA]', // duplicate
];

export function isPrunedArtist(text: string): boolean {
  if (!text) return false;
  const t = text.toLowerCase();
  return (
    t.includes('michael jackson') ||
    t.includes('weeknd') ||
    t.includes('jackson 5') ||
    t.includes('the jacksons') ||
    t.includes('jacksons')
  );
}

const isHiddenTrack = (path: string, artist = '', title = '') =>
  HIDDEN_TRACK_PATTERNS.some((pat) => path.includes(pat)) ||
  isPrunedArtist(path) ||
  isPrunedArtist(artist) ||
  isPrunedArtist(title);

export const DEFAULT_COVER =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200"><rect width="200" height="200" rx="18" fill="#241a12"/><circle cx="100" cy="100" r="62" fill="#111" stroke="#b98249" stroke-width="3"/><circle cx="100" cy="100" r="16" fill="#b98249"/><path d="M138 52v50.5a20 20 0 1 0 10 17V62z" fill="#e6bd92"/></svg>'
  );

export function hfFileUrl(path: string): string {
  return (
    'https://huggingface.co/buckets/' +
    HF_BUCKET_ID +
    '/resolve/' +
    path.split('/').map(encodeURIComponent).join('/')
  );
}

/** Artwork snapshots saved before the archive move still point at root files.
 * Only migrate this bucket's root images; custom URLs and nested paths keep
 * their meaning. Decode once and re-encode so literal %, Unicode, ? and # in
 * filenames survive the move. */
export function normalizeHfArtworkUrl(value: unknown): string {
  const raw = typeof value === 'string' ? value : '';
  try {
    const url = new URL(raw);
    const prefix = `/buckets/${HF_BUCKET_ID}/resolve/`;
    if (url.origin !== 'https://huggingface.co' || url.username || url.password || !url.pathname.startsWith(prefix)) return raw;
    const path = decodeURIComponent(url.pathname.slice(prefix.length));
    if (!COVER_RE.test(path) || /[\/\\\x00-\x1f\x7f]/.test(path)) return raw;
    return hfFileUrl(`covers/${path}`) + url.search + url.hash;
  } catch { return raw; }
}

/**
 * Edge proxy URL with OCI Hyderabad hot-caching and byte-range streaming.
 *
 * When the rendition's revision is known the URL pins it. That turns the
 * response into an immutable, browser-cacheable object (`max-age=86400`), so a
 * replay — or a variant switch back to a sound already heard — is served from
 * the local HTTP cache with no network at all. Without a revision the server
 * revalidates, which is the safe fallback for a freshly re-published file.
 */
export function getAudioStreamUrl(path: string, revision?: string): string {
  const rev = revision || audioRevision(path);
  // Bust responses cached by the pre-revision proxy. The server revalidates
  // unversioned requests against D1 before choosing an OCI content key.
  return '/api/audio?path=' + encodeURIComponent(path) + '&cache=2' + (rev ? '&v=' + encodeURIComponent(rev) : '');
}

/* Revisions learned from a stream or warm response, keyed by bucket path. They
   are what make a second listen instant: the next URL can pin the exact bytes.
   Bounded and persisted so it survives a reload without growing forever. */
const REVISION_KEY = 'auraAudioRevisions_v1';
const MAX_REVISIONS = 600;
let revisionCache: Map<string, string> | null = null;
let revisionWrite: ReturnType<typeof setTimeout> | undefined;

function revisions(): Map<string, string> {
  if (revisionCache) return revisionCache;
  revisionCache = new Map();
  try {
    const raw = JSON.parse(localStorage.getItem(REVISION_KEY) || '{}');
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [path, revision] of Object.entries(raw)) {
        if (typeof revision === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(revision) && revisionCache.size < MAX_REVISIONS) {
          revisionCache.set(path, revision);
        }
      }
    }
  } catch { /* private mode or corrupt cache: revisions are an optimisation */ }
  return revisionCache;
}

export function audioRevision(path: string): string {
  return revisions().get(path) || '';
}

export function rememberAudioRevision(path: string, revision: string | null): void {
  if (!path || !revision || !/^[A-Za-z0-9_-]{1,160}$/.test(revision)) return;
  const map = revisions();
  if (map.get(path) === revision) return;
  map.set(path, revision);
  while (map.size > MAX_REVISIONS) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
  // One idle write per burst: a track change can learn several revisions.
  if (revisionWrite !== undefined) return;
  revisionWrite = setTimeout(() => {
    revisionWrite = undefined;
    try { localStorage.setItem(REVISION_KEY, JSON.stringify(Object.fromEntries(map))); } catch { /* quota */ }
  }, 2000);
}

/* YouTube's auto-generated channels publish as "<Artist> - Topic" — strip the
   suffix so one artist groups as one artist everywhere in the UI. */
export function cleanArtist(name: string): string {
  return name.replace(/\s*-\s*Topic$/i, '').trim() || 'Unknown Artist';
}

/* Drop upload-noise from titles — "(Official Video)", "[Lyrics]", "【MV】",
   fullwidth quotes — while keeping meaningful parts like years, "(From …)"
   credits and "(Remix)". Order matters: specific phrases first. */
export function cleanTitle(raw: string): string {
  let t = raw.replace(/＂/g, '"').replace(/（/g, '(').replace(/）/g, ')');
  const patterns: RegExp[] = [
    /[[(【]\s*official\s+(?:music\s+)?video\s*[\])】]/gi,
    /[[(【]\s*(?:official\s+)?music\s+video\s*[\])】]/gi,
    /[[(【]\s*official\s+audio\s*[\])】]/gi,
    /[[(【]\s*official\s+lyric(?:s)?\s*(?:video)?\s*[\])】]/gi,
    /[[(【]\s*(?:full\s+)?lyric(?:s)?\s*(?:video)?\s*[\])】]/gi,
    /[[(【]\s*official\s+(?:audio\s+)?visuali[sz]er\s*[\])】]/gi,
    /[[(【]\s*visuali[sz]er\s*[\])】]/gi,
    /[[(【]\s*(?:official\s+)?m\s*\/\s*v\s*[\])】]/gi,
    /[[(【]\s*mv\s*[\])】]/gi,
    /[[(【]\s*(?:hd|hq|4k|1080p|720p)\s*[\])】]/gi,
    /【[^】]*official[^】]*】/gi,
    /\s*[-–—]\s*lyric(?:s)?$/i,
    /\s+\blyrics?$/i,
  ];
  for (const re of patterns) t = t.replace(re, ' ');
  return t.replace(/\s{2,}/g, ' ').replace(/\s+[-–—]$/g, '').trim() || raw.trim();
}

export function cleanMeta(artist: string, title: string): { artist: string; title: string } {
  const a = cleanArtist(artist || '');
  return { artist: a || 'Unknown Artist', title: cleanTitle(title || '') };
}

/* The trailing " [dQw4w9WgXcQ]" in bucket filenames IS the YouTube video ID —
   the single dedupe key across search results, pasted links, the queue and
   the already-uploaded library. */
export function extractVideoId(path: string): string {
  const m = VIDEO_ID_RE.exec(path.replace(/\.[^.]+$/, ''));
  return m ? m[1] : '';
}

export function parseTrackName(path: string): { title: string; artist: string } {
  /* "<Artist> - Topic - <Title>" is the auto-generated-channel filename form:
     collapse the middle segment so the first " - " split lands on the artist. */
  const base = path.split('/').pop()
    .replace(/\.[^.]+$/, '')
    .replace(VIDEO_ID_SUFFIX_RE, '')
    .replace(/\s*-\s*Topic\s*-\s*/i, ' - ');
  const m = /^(.+?)\s+-\s+(.+)$/.exec(base);
  const artist = m ? m[1] : 'Unknown Artist';
  const title = m ? m[2] : base;
  return cleanMeta(artist, title);
}

/* Cached entries are filtered and normalised identically whether they come
   from localStorage or IndexedDB, so a pruning or version change applies to
   both stores at once. */
function sanitizeCachedTracks(tracks: unknown): any[] | null {
  if (!Array.isArray(tracks)) return null;
  const clean = tracks.filter((t: any) => {
    if (!t || typeof t !== 'object') return false;
    const path = typeof t.id === 'string' && t.id.startsWith('hf:') ? t.id.slice(3) : '';
    return !isAudioVersionPath(path) && !isHiddenTrack(path, t?.artist || '', t?.title || '');
  }).map((song: any) => ({...song, audioVersions: normalizeAudioVersions(song.audioVersions)}));
  return clean.length ? clean : null;
}

export function readCatalogCache(): any[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    // Drop hidden/pruned tracks even from the cache so removal is instant.
    return sanitizeCachedTracks(parsed?.tracks) || [];
  } catch {
    return [];
  }
}

/* localStorage is the synchronous half of the catalogue cache: it is what lets
   Home paint in the same task as boot. It is also capped near 5 MB per origin
   and fails silently past that, which a catalogue of a few thousand tracks
   passes (~1 KB a track). IndexedDB gets the browser profile's quota, so the
   full library is mirrored there and read on demand: an oversized catalogue
   loses the instant first paint but still survives a reload. */
const IDB_NAME = 'auraCatalogDb';
const IDB_STORE = 'catalog';
const IDB_KEY = 'tracks';
/* Keep the synchronous copy only while it comfortably fits a 5 MB origin
   budget; past this the IndexedDB tier is authoritative. */
const MAX_SYNC_CACHE_CHARS = 3_500_000;

function openCatalogDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    try {
      if (typeof indexedDB === 'undefined') { resolve(null); return; }
      const request = indexedDB.open(IDB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) db.createObjectStore(IDB_STORE);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
}

function writeCatalogCacheAsync(tracks: any[]): void {
  void openCatalogDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put({ tracks, at: Date.now() }, IDB_KEY);
      tx.oncomplete = () => db.close();
      tx.onerror = () => db.close();
      tx.onabort = () => db.close();
    } catch { db.close(); }
  });
}

/** The full cached catalogue, for callers that can wait a task. Null when no
 *  usable copy exists (private mode, disabled storage, first visit). */
export function readCatalogCacheAsync(): Promise<any[] | null> {
  return openCatalogDb().then((db) => {
    if (!db) return null;
    return new Promise<any[] | null>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const request = tx.objectStore(IDB_STORE).get(IDB_KEY);
        request.onsuccess = () => resolve(sanitizeCachedTracks(request.result?.tracks));
        request.onerror = () => resolve(null);
        tx.oncomplete = () => db.close();
        tx.onabort = () => db.close();
      } catch { db.close(); resolve(null); }
    });
  });
}

export interface ArtistMeta {
  name?: string;
  img?: string;
  bio?: string;
  genres?: string[];
  social?: string;
  updated?: number;
}

export interface ManifestEntry {
  t?: string;
  a?: string;
  al?: string;
  y?: string;
  d?: number;
  g?: string;
}

export interface VideoMeta {
  id: string;
  title?: string;
  artist?: string;
}

export type Manifest = {
  v?: number;
  tracks?: Record<string, ManifestEntry>;
  artists?: Record<string, ArtistMeta>;
  videos?: VideoMeta[];
};

export const ARTISTS_CACHE_KEY = 'auraHfArtists_v1';
export const VIDEOS_CACHE_KEY = 'auraHfVideos_v1';

function cleanVideoList(raw: unknown): VideoMeta[] {
  if (!Array.isArray(raw)) return [];
  const out: VideoMeta[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const v = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const id = String(v.id || '').trim();
    if (!/^[A-Za-z0-9_-]{11}$/.test(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      title: String(v.title || '').trim().slice(0, 200),
      artist: String(v.artist || '').trim().slice(0, 200),
    });
    if (out.length >= 60) break;
  }
  return out;
}

function rememberVideos(raw: unknown): void {
  if (!Array.isArray(raw)) return;
  try { localStorage.setItem(VIDEOS_CACHE_KEY, JSON.stringify(cleanVideoList(raw))); } catch { /* quota */ }
}

/** Music videos picked in the admin panel, in the order the admin saved them. */
export function readFeaturedVideos(): VideoMeta[] {
  try {
    return cleanVideoList(JSON.parse(localStorage.getItem(VIDEOS_CACHE_KEY) || '[]'));
  } catch {
    return [];
  }
}

export function readArtistsCache(): Record<string, ArtistMeta> {
  try {
    const raw = localStorage.getItem(ARTISTS_CACHE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function getArtistMeta(artistName: string, artists = readArtistsCache()): ArtistMeta | undefined {
  if (!artistName) return undefined;
  const k = artistName.toLowerCase().trim();
  const exact = artists[k] || Object.values(artists).find((a) => (a?.name || '').toLowerCase().trim() === k);
  if (exact) return exact;
  const match = artistMatchKey(artistName);
  if (!match) return undefined;
  return Object.entries(artists).find(([name, profile]) => profile && (
    artistMatchKey(name) === match || artistMatchKey(profile.name || '') === match
  ))?.[1];
}

/* Everything below is pure: no fetch, no storage. The same compiler runs in
   the browser and in the Pages Function that serves the edge-cached catalogue,
   so both paths can never disagree about titles, covers or versions. */
interface CatalogSource {
  id: string;
  path: string;
  size: number;
  videoId: string;
  title: string;
  artist: string;
  album: string;
  year: string;
  genre: string;
  duration: number;
  coverPath: string;
}

/* The single definition of "which bucket files are songs in the public
   catalogue": drop derived audio (renditions, streams, HLS), hidden/pruned
   tracks, and duplicates by song identity. Both the catalogue compiler and the
   admin library listing use this so their counts cannot drift apart. */
function selectCatalogSources(items: any[], manifest: Manifest): { seenPaths: Set<string>; sources: CatalogSource[] } {
  const meta: Record<string, ManifestEntry> =
    manifest?.tracks && typeof manifest.tracks === 'object' ? manifest.tracks : {};

  const covers = new Map<string, string>(); // basename (lowercase, no ext) -> path
  const audios: { path: string; size: number }[] = [];
  const seenPaths = new Set<string>();

  for (const it of items) {
    if (typeof it?.path === 'string') seenPaths.add(it.path);
    if (!it || it.type !== 'file' || typeof it.path !== 'string') continue;
    const p: string = it.path;
    if (isAudioVersionPath(p)) continue;
    if (p === 'manifest.json') continue;
    const ct: string = it.contentType || '';
    if (AUDIO_RE.test(p)) {
      if (!isHiddenTrack(p)) audios.push({ path: p, size: Number(it.size) || 0 });
    } else if (COVER_RE.test(p) || ct.startsWith('image/')) {
      covers.set(p.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase(), p);
    }
  }

  const candidates = audios.map((a) => {
    const { title, artist } = parseTrackName(a.path);
    const cover = covers.get(a.path.split('/').pop().replace(/\.[^.]+$/, '').toLowerCase());
    const videoId = extractVideoId(a.path);
    const m = videoId ? meta[videoId] : undefined;
    const originalPath = a.path.replace(/^originals\//, '');
    return {
      id: 'hf:' + originalPath,
      path: a.path,
      size: a.size,
      videoId,
      title: (m?.t || title) || title,
      artist: (m?.a && m.a.trim() ? m.a : artist) || artist,
      album: m?.al || '',
      year: m?.y || '',
      genre: m?.g || '',
      duration: typeof m?.d === 'number' ? m.d : 0,
      coverPath: cover || '',
    };
  });

  /* A hand-uploaded "Artist - Song.mp3" has no video ID, so it keys differently
     from the "… [id].opus" the download pipeline fetched for the same song and
     both showed up. When the only difference is the missing ID, keep the
     version with the ID — it carries manifest metadata, duration and year. */
  const bySong = new Map<string, CatalogSource>();
  for (const t of candidates) {
    const k = String(t.title || '').toLowerCase().trim() + '|' + String(t.artist || '').toLowerCase().trim();
    const prev = bySong.get(k);
    if (!prev) {
      bySong.set(k, t);
      continue;
    }
    if (!prev.videoId && t.videoId) bySong.set(k, t);
    else if (prev.id === t.id && t.path.startsWith('originals/')) bySong.set(k, t);
  }
  return {
    seenPaths,
    sources: [...bySong.values()].filter(
      (t) => !isHiddenTrack(t.path || '', t.artist || '', t.title || '')
    ),
  };
}

/** Filter a raw bucket file listing to the public catalogue's songs plus their
 *  non-audio assets (covers, manifest). Derived audio folders are attachments,
 *  and hidden/duplicate tracks must not appear in admin's library counts. */
export function filterCatalogFiles<T extends { path?: string }>(files: T[], manifest: Manifest): T[] {
  const sources = selectCatalogSources(
    files.map((file) => ({ ...(file || {}), type: 'file' })),
    manifest,
  ).sources;
  const visibleAudio = new Set(sources.map((source) => source.path));
  return files.filter((file) => {
    const path = file?.path;
    if (typeof path !== 'string' || isAudioVersionPath(path)) return false;
    return !AUDIO_RE.test(path) || visibleAudio.has(path);
  });
}

export function compileCatalog(items: any[], manifest: Manifest, versionsData?: unknown): any[] {
  const versions = parseAudioVersionsIndex(versionsData ?? null);
  const { seenPaths, sources } = selectCatalogSources(items, manifest);

  return sources.map((a) => {
    const ref = a.videoId ? `video:${a.videoId}` : `id:hf:${a.path.replace(/^originals\//, '')}`;
    const audioVersions = normalizeAudioVersions(versions.tracks[ref]);
    // Publish only files actually present in this listing. Upload audio before
    // its index so partial uploads cannot advertise unavailable choices.
    for (const mode of ['bass', 'bass-reverb'] as const) {
      if (audioVersions[mode] && !seenPaths.has(audioVersions[mode].path)) delete audioVersions[mode];
    }
    // The streaming encode is the same music in AAC/MP4: universal in Safari,
    // always faststart, normalised loudness, and roughly a third lighter than
    // the Opus source. The Opus original stays the fallback and the download.
    // Never advertise a stream the listing does not contain: the index can be
    // written a few seconds before an upload settles, and a 404 here would be a
    // track that refuses to play.
    const candidate = normalizeStreamFile(versions.streams?.[ref]);
    const stream = candidate && seenPaths.has(candidate.path) ? candidate : null;
    const hlsCandidate = normalizeHlsFile(versions.hls?.[ref]);
    const hls = hlsCandidate && seenPaths.has(hlsCandidate.path) ? hlsCandidate : undefined;
    return {
      id: a.id,
      title: a.title,
      artist: a.artist,
      album: a.album,
      year: a.year,
      genre: a.genre,
      duration: a.duration,
      videoId: a.videoId,
      url: getAudioStreamUrl(stream?.path || a.path, stream?.revision),
      hls: hls || undefined,
      hfUrl: hfFileUrl(a.path),
      hfPath: a.path,
      stream: stream || undefined,
      img: a.coverPath ? hfFileUrl(a.coverPath) : DEFAULT_COVER,
      favorite: false,
      isHf: true,
      size: a.size,
      audioVersions,
    };
  });
}

function rememberCatalog(tracks: any[]): void {
  /* IndexedDB is the store that still holds a library too large for
     localStorage's ~5 MB origin budget, so it is written unconditionally. */
  writeCatalogCacheAsync(tracks);
  try {
    const payload = JSON.stringify({ tracks, at: Date.now() });
    /* A too-large catalogue is dropped from the synchronous store rather than
       throwing a quota error on every refresh; boot then reads IndexedDB. */
    if (payload.length <= MAX_SYNC_CACHE_CHARS) localStorage.setItem(CACHE_KEY, payload);
    else localStorage.removeItem(CACHE_KEY);
  } catch {
    /* quota — cache is best-effort, the IndexedDB mirror has the full list */
  }
}

/** Direct bucket listing. Kept as the fallback for the edge catalogue (dev has
 *  no Functions) and for a Function outage. With a cache already in
 *  localStorage the caller refreshes this in an idle slot instead of blocking. */
export async function fetchHfCatalog(): Promise<any[]> {
  // D1 is the only version registry. An unavailable registry leaves originals
  // playable rather than advertising obsolete versions from a second index.
  const versionIndex = async () => {
    try {
      const response = await fetch('/api/versions', {signal: AbortSignal.timeout(8000)});
      if (response.ok) {
        const data = await response.json();
        if (data?.v === 1 && data.source === 'database' && data.tracks && typeof data.tracks === 'object' && !Array.isArray(data.tracks)) return data;
      }
    } catch { /* temporary database outage */ }
    return null;
  };
  const [treeRes, manifestRes, versionsRes] = await Promise.allSettled([
    fetch(HF_TREE_URL), fetch(hfFileUrl('manifest.json')), versionIndex(),
  ]);

  if (treeRes.status !== 'fulfilled') throw treeRes.reason;

  /* The bucket tree API returns 1000 entries per page with a
     `Link: rel="next"` cursor. One request capped the whole library at 1000
     files, so anything uploaded past that was invisible on the site.
     The old 20-page stop was the next such ceiling: a track costs about seven
     entries (original, cover, AAC stream, two renditions with metadata), so 20
     pages — 20,000 files — silently truncated the library near 2,800 tracks
     while uploads kept succeeding. Follow the cursor to MAX_TREE_PAGES, which
     is far past any curated library this app targets, and fail loudly instead
     of quietly dropping the tail. */
  let items: any[] = [];
  let res: Response = treeRes.value;
  const seenPaths = new Set<string>();
  for (let page = 0; page < MAX_TREE_PAGES; page++) {
    if (!res.ok) {
      if (!items.length) throw new Error('bucket listing failed (HTTP ' + res.status + ')');
      break;
    }
    const batch = await res.json();
    if (!Array.isArray(batch)) {
      if (!items.length) throw new Error('unexpected bucket listing format');
      break;
    }
    for (const it of batch) {
      const p = it?.path;
      if (typeof p === 'string' && !seenPaths.has(p)) {
        seenPaths.add(p);
        items.push(it);
      }
    }
    const next = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('link') || '');
    if (!next) break;
    res = await fetch(next[1]);
  }

  let manifest: Manifest = {};
  if (manifestRes.status === 'fulfilled' && manifestRes.value.ok) {
    try {
      const data = await manifestRes.value.json();
      if (data && typeof data === 'object') manifest = data as Manifest;
      if (manifest.artists && typeof manifest.artists === 'object') {
        try {
          localStorage.setItem(ARTISTS_CACHE_KEY, JSON.stringify(manifest.artists));
        } catch { /* quota */ }
      }
      if (Array.isArray(manifest.videos)) rememberVideos(manifest.videos);
    } catch { /* keep empty — filename parse still works */ }
  }

  const versionsData = versionsRes.status === 'fulfilled' ? versionsRes.value : null;
  const finalTracks = compileCatalog(items, manifest, versionsData);
  rememberCatalog(finalTracks);
  return finalTracks;
}

export function tracksFromCatalogResponse(data: unknown): any[] | null {
  const payload = data as any;
  if (!payload || payload.v !== 1 || !Array.isArray(payload.tracks) || !payload.tracks.length) return null;
  const out: any[] = [];
  for (const t of payload.tracks) {
    if (!t || typeof t.id !== 'string' || typeof t.title !== 'string' || typeof t.img !== 'string') return null;
    const hfPath = typeof t.hfPath === 'string' ? t.hfPath : '';
    const stream = normalizeStreamFile(t.stream);
    const hls = normalizeHlsFile(t.hls);
    const url = typeof t.url === 'string' && t.url
      ? t.url
      : stream ? getAudioStreamUrl(stream.path, stream.revision) : hfPath ? getAudioStreamUrl(hfPath) : '';
    if (!url) return null;
    out.push({
      ...t,
      stream: stream || undefined,
      hls: hls || undefined,
      url,
      hfUrl: typeof t.hfUrl === 'string' && t.hfUrl ? t.hfUrl : hfPath ? hfFileUrl(hfPath) : '',
      favorite: false,
      isHf: true,
      audioVersions: normalizeAudioVersions(t.audioVersions),
    });
  }
  return out;
}

const EDGE_CATALOG_URL = '/api/catalog';
const EDGE_TIMEOUT_MS = 5000;

/** The catalogue as one cached request instead of a 520 KB, two-round-trip
 *  bucket listing. Falls back to the listing if the Function is unavailable. */
export async function fetchCatalog(): Promise<any[]> {
  // index.html starts this request while the document is still parsing, so the
  // splash animation and the catalogue download overlap instead of queueing.
  const boot = (globalThis as any).__auraCatalog as Promise<unknown> | undefined;
  try {
    const pending = boot ?? fetch(EDGE_CATALOG_URL, { headers: { accept: 'application/json' } })
      .then((r) => (r.ok ? r.json() : null));
    const data = await withTimeout(pending, EDGE_TIMEOUT_MS);
    if (data && Array.isArray((data as any).videos)) rememberVideos((data as any).videos);
    const tracks = tracksFromCatalogResponse(data);
    if (tracks) {
      rememberCatalog(tracks);
      return tracks;
    }
  } catch { /* Function down, cold and slow, or dev server: use the bucket */ }
  return fetchHfCatalog();
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('catalog timeout')), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); },
    );
  });
}
