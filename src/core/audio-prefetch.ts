import { audioRevision, getAudioStreamUrl, rememberAudioRevision } from './catalog';
import { normalizeAudioVersions, type AudioVersion } from './audio-versions';

/* Streaming warm-up.
 *
 * A cold /api/audio request pays for identity resolution, a hot-cache probe and
 * an origin fetch before the first byte moves — measured at 0.7–2.7 s on
 * production, against ~0.2 s once the edge copy exists. A play button cannot
 * wait for that, so this module buys the time back before the click:
 *
 *   meta  — resolve identity and the OCI hot copy at the edge. Few bytes, no
 *           media transfer; turns the next real request into an edge hit.
 *   full  — ask the edge to cache the whole track server-side. The listener's
 *           own bytes are unchanged, so this never competes with what is
 *           already playing.
 *
 * It also streams the *next* track into the browser cache once the current one
 * is playing, which is what makes a skip instant even on a slow link: the
 * bytes are already local by the time the button is pressed.
 *
 * Everything here is best-effort, deduplicated, and skipped on Save-Data or
 * 2G links. Nothing awaits it; a failure can only mean an unwarmed request.
 */

type WarmMode = 'meta' | 'full';

const WARM_WINDOW: Record<WarmMode, number> = { meta: 60_000, full: 120_000 };
const warmAt = new Map<string, number>();
const fetched = new Set<string>();
let preloadJob: { url: string; abort: AbortController } | null = null;
let prefetchEnabled = true;

/** Rooms and tests can switch the whole warm path off without touching callers. */
export function setAudioPrefetchEnabled(value: boolean): void {
  prefetchEnabled = value;
  if (!value) {
    preloadJob?.abort.abort();
    preloadJob = null;
  }
}

/** True when this link can afford background bytes at all. */
export function warmAllowed(): boolean {
  return prefetchEnabled && !constrained();
}

/** Save-Data, 2G and metered links opt out: warming bytes would hurt, not help. */
function constrained(): boolean {
  const connection = (navigator as any).connection;
  if (!connection) return false;
  if (connection.saveData) return true;
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g';
}

/** A hi-fi pointer that only hovers means a desktop: a hover is a strong
 *  signal there and pure noise on touch, where the tap is the signal. */
export function canHover(): boolean {
  try { return window.matchMedia('(hover: hover) and (pointer: fine)').matches; } catch { return false; }
}

export function warmPath(path: string, mode: WarmMode, revision = ''): void {
  if (!prefetchEnabled || !path || constrained() || document.hidden) return;
  const key = `${mode}:${path}`;
  const now = Date.now();
  const seen = warmAt.get(key);
  if (seen !== undefined && now - seen < WARM_WINDOW[mode]) return;
  warmAt.set(key, now);
  if (warmAt.size > 200) {
    for (const [entry, at] of warmAt) if (now - at > WARM_WINDOW.full) warmAt.delete(entry);
  }
  const url = '/api/audio?path=' + encodeURIComponent(path) + '&cache=2&warm=' + mode +
    (revision ? '&v=' + encodeURIComponent(revision) : '');
  try {
    const request = fetch(url, { priority: 'low', keepalive: false } as RequestInit);
    void request.then((response) => {
      if (!response.ok) {
        // A failed warm-up is not a successful deduplicated attempt. Allow the
        // next hover/play intent to retry instead of suppressing it for 1–2 min.
        if (warmAt.get(key) === now) warmAt.delete(key);
        return;
      }
      rememberAudioRevision(path, response.headers.get('x-aura-revision'));
      return response.body?.cancel().catch(() => {});
    }).catch(() => {
      if (warmAt.get(key) === now) warmAt.delete(key);
    });
  } catch {
    if (warmAt.get(key) === now) warmAt.delete(key);
    /* warming can never break playback */
  }
}

/** Warm a track the listener is about to play. Called from hover, focus and
 *  pointer-down, so the tap itself inherits a resolved, edge-cached stream. */
export function warmSong(song: any, mode: WarmMode = 'meta'): void {
  const path = song?.stream?.path || song?.hfPath;
  if (!prefetchEnabled || !path || !song?.isHf || song.isYouTube || song.isLocal || song.missing) return;
  warmPath(path, mode, song?.stream?.revision || '');
}

/** Warm a specific rendition — hovering its button, or remembering the
 *  listener's preferred sound for the track that just started. */
export function warmVersion(song: any, version: AudioVersion, mode: WarmMode = 'full'): void {
  if (!prefetchEnabled || !song?.isHf || song.isYouTube || song.isLocal) return;
  const file = normalizeAudioVersions(song.audioVersions)[version];
  if (file) warmPath(file.path, mode, file.revision);
}

/**
 * Stream the next track into the browser cache ahead of the skip.
 *
 * With a known revision the URL is immutable, so the bytes land in the local
 * HTTP cache and `<audio>` starts from disk. Without one the edge is warmed
 * server-side and the revision is learned for next time.
 */
export function preloadTrack(song: any): void {
  if (!prefetchEnabled || !song?.hfPath || !song?.isHf || song.isYouTube || song.isLocal || song.missing) return;
  if (constrained()) return;
  // Prefer the light streaming encode: the bytes that arrive are the ones the
  // transport will actually play.
  const path = song.stream?.path || song.hfPath;
  const revision = song.stream?.revision || audioRevision(path);
  const url = getAudioStreamUrl(path, revision);
  if (fetched.has(url) || preloadJob?.url === url) return;
  preloadJob?.abort.abort();
  // No revision yet: the edge still needs warming, but a full client-side
  // fetch would only duplicate bytes the listener may never use.
  if (!revision) { warmPath(path, 'full'); return; }
  const abort = new AbortController();
  preloadJob = { url, abort };
  const timeout = setTimeout(() => abort.abort(), 90_000);
  void (async () => {
    try {
      const response = await fetch(url, { signal: abort.signal, priority: 'low' } as RequestInit);
      if (!response.ok) return;
      rememberAudioRevision(path, response.headers.get('x-aura-revision'));
      const reader = response.body?.getReader();
      // Drain without buffering the file in memory; the HTTP cache keeps it.
      while (reader) {
        const { done } = await reader.read();
        if (done) break;
      }
      fetched.add(url);
      if (fetched.size > 12) fetched.delete(fetched.values().next().value as string);
    } catch { /* aborted, offline or evicted: the real request still works */ }
    finally {
      clearTimeout(timeout);
      if (preloadJob?.url === url) preloadJob = null;
    }
  })();
}


/** Cancel an in-flight preload — the queue moved, so those bytes are wrong. */
export function cancelPreload(): void {
  preloadJob?.abort.abort();
  preloadJob = null;
}
