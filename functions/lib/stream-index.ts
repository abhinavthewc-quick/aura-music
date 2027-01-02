/**
 * The streaming index, published into the bucket by the encoder.
 *
 * D1 owns which renditions exist. This file owns *where the current bytes for
 * them live*: the re-encoded AAC renditions and the AAC original, each with the
 * loudness the encoder baked in, keyed by the same `video:<id>` refs the
 * registry uses.
 *
 * It lives in the bucket rather than in D1 because the encoder runs in CI,
 * which holds the bucket token and nothing else — one JSON object upload is a
 * smaller, safer contract than schema migrations plus a new write endpoint.
 * Everything here is an overlay: a missing file, a bad entry or an unreachable
 * bucket leaves the registry's own answers untouched.
 */

export interface StreamEntry {
  path: string;
  revision?: string;
  duration?: number;
  loudness?: number;
  peak?: number;
}

export interface StreamIndex {
  v: 1;
  updatedAt?: number;
  tracks: Record<string, {stream?: StreamEntry; hls?: StreamEntry; bass?: StreamEntry; 'bass-reverb'?: StreamEntry}>;
}

export const STREAM_INDEX_PATH = 'catalog/streams.json';
const INDEX_TTL_MS = 60_000;
const REF_RE = /^video:[A-Za-z0-9_-]{11}$|^id:hf:.+/;
const PATH_RE = /^(?:stream\/(?:[A-Za-z0-9_-]{11}|track-[a-f0-9]{20})\.m4a|stream-hls\/(?:[A-Za-z0-9_-]{11}|track-[a-f0-9]{20})\/[a-f0-9]{16}\/master\.m3u8|versions\/(?:[A-Za-z0-9_-]{11}|track-[a-f0-9]{20})\/(?:bass|bass-reverb)\.(?:m4a|mp3))$/;

let cache: {bucket: string; at: number; index: StreamIndex | null} | undefined;

function usablePath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 1024 && PATH_RE.test(path) && !/[\\\x00-\x1f\x7f]/.test(path);
}

function entry(value: unknown): StreamEntry | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as any;
  if (!usablePath(raw.path)) return null;
  const out: StreamEntry = {path: raw.path};
  if (typeof raw.revision === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(raw.revision)) out.revision = raw.revision;
  if (Number.isFinite(raw.duration) && raw.duration > 0) out.duration = raw.duration;
  if (Number.isFinite(raw.loudness) && raw.loudness > -70 && raw.loudness < 0) out.loudness = raw.loudness;
  if (Number.isFinite(raw.peak) && raw.peak <= 0 && raw.peak > -70) out.peak = raw.peak;
  return out;
}

/**
 * The revision the encoder published for one file, if any.
 *
 * The audio endpoint needs it for paths D1 does not describe (the streaming
 * encodes) and for renditions whose bytes were replaced outside the registry.
 * Knowing the revision is what makes a response immutable and edge-cacheable;
 * without it every listen is a conditional trip to the bucket.
 */
export async function publishedRevision(bucket: string, path: string): Promise<string> {
  const index = await readStreamIndex(bucket);
  if (!index) return '';
  for (const files of Object.values(index.tracks)) {
    for (const mode of ['stream', 'hls', 'bass', 'bass-reverb'] as const) {
      const file = files[mode];
      if (file && file.path === path && file.revision) return file.revision;
    }
  }
  return '';
}

export function parseStreamIndex(value: unknown): StreamIndex | null {
  const data = value as any;
  if (!data || data.v !== 1 || !data.tracks || typeof data.tracks !== 'object' || Array.isArray(data.tracks)) return null;
  const tracks: StreamIndex['tracks'] = {};
  for (const [ref, files] of Object.entries(data.tracks)) {
    if (!REF_RE.test(ref) || !files || typeof files !== 'object') continue;
    const target: StreamIndex['tracks'][string] = {};
    for (const mode of ['stream', 'hls', 'bass', 'bass-reverb'] as const) {
      const parsed = entry((files as any)[mode]);
      if (parsed && (
        (mode === 'stream' && parsed.path.startsWith('stream/')) ||
        (mode === 'hls' && parsed.path.startsWith('stream-hls/') && parsed.path.endsWith('/master.m3u8')) ||
        (mode !== 'stream' && mode !== 'hls' && parsed.path.includes(`/${mode}.`))
      )) target[mode] = parsed;
    }
    if (Object.keys(target).length) tracks[ref] = target;
  }
  if (!Object.keys(tracks).length) return null;
  return {v: 1, tracks, ...(Number.isFinite(data.updatedAt) ? {updatedAt: data.updatedAt} : {})};
}

/** Forget the per-isolate copy (tests, and a manual refresh endpoint). */
export function resetStreamIndexCache(): void { cache = undefined; }

/** Read the published index. Best-effort: never throws, never blocks a page. */
export async function readStreamIndex(bucket: string): Promise<StreamIndex | null> {
  if (cache?.bucket === bucket && Date.now() - cache.at < INDEX_TTL_MS) return cache.index;
  try {
    const response = await fetch(`https://huggingface.co/buckets/${bucket}/resolve/${STREAM_INDEX_PATH}`, {
      cf: {cacheEverything: true, cacheTtl: 120},
      signal: AbortSignal.timeout(4000),
    } as RequestInit);
    const index = response.ok ? parseStreamIndex(await response.json()) : null;
    cache = {bucket, at: Date.now(), index};
    return index;
  } catch {
    // A failed read is cached briefly too, so an outage cannot turn every
    // request into another 4s round trip.
    cache = {bucket, at: Date.now(), index: null};
    return null;
  }
}

/**
 * Overlay the streaming index onto the registry's version payload.
 *
 * Renditions are only replaced where the registry already says one is ready —
 * the index can move bytes and add loudness, never invent a rendition the
 * pipeline has not published. Streams are added per track and picked up by the
 * catalogue compiler.
 */
export function mergeVersions<T extends {v: 1; tracks: Record<string, any>}>(
  base: T, overlay: StreamIndex | null,
): T & {streams?: Record<string, StreamEntry>; hls?: Record<string, StreamEntry>} {
  if (!overlay) return base;
  const tracks: Record<string, any> = {...base.tracks};
  const streams: Record<string, StreamEntry> = {};
  const hls: Record<string, StreamEntry> = {};
  for (const [ref, files] of Object.entries(overlay.tracks)) {
    const stream = files.stream;
    if (stream) streams[ref] = stream;
    const segmented = files.hls;
    if (segmented) hls[ref] = segmented;
    const current = tracks[ref];
    if (!current || typeof current !== 'object') continue;
    const next = {...current};
    let changed = false;
    for (const mode of ['bass', 'bass-reverb'] as const) {
      const file = files[mode];
      if (!file || !current[mode]) continue;
      next[mode] = {
        ...current[mode],
        path: file.path,
        ...(file.revision ? {revision: file.revision} : {}),
        ...(file.duration ? {duration: file.duration} : {}),
        ...(file.loudness !== undefined ? {loudness: file.loudness} : {}),
        ...(file.peak !== undefined ? {peak: file.peak} : {}),
      };
      changed = true;
    }
    if (changed) tracks[ref] = next;
  }
  return {
    ...base,
    tracks,
    ...(Object.keys(streams).length ? {streams} : {}),
    ...(Object.keys(hls).length ? {hls} : {}),
  } as T & {streams?: Record<string, StreamEntry>; hls?: Record<string, StreamEntry>};
}
