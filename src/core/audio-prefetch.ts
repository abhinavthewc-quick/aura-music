import { rememberAudioRevision } from './catalog';
import { normalizeAudioVersions, type AudioVersion } from './audio-versions';

/* Best-effort metadata warm-up. The browser media transport requests startup
 * and seek ranges; full speculative downloads waste data and compete with play. */type WarmMode = 'meta';

const WARM_WINDOW = 60_000;
const warmAt = new Map<string, number>();
let prefetchEnabled = true;
/** How many upcoming tracks are loaded into the browser cache ahead of time. */
export const PRELOAD_AHEAD = 10;

/** Rooms and tests can switch the whole warm path off without touching callers. */
export function setAudioPrefetchEnabled(value: boolean): void {
  prefetchEnabled = value;
  if (!value) warmAt.clear();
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

export function warmPath(path: string, revision = ''): void {
  if (!prefetchEnabled || !path || constrained() || document.hidden) return;
  // Resolve revision/cache metadata only. Full-file intent warming can waste
  // bandwidth on tracks the listener may not play.
  const key = `meta:${path}`;
  const now = Date.now();
  const seen = warmAt.get(key);
  if (seen !== undefined && now - seen < WARM_WINDOW) return;
  warmAt.set(key, now);
  if (warmAt.size > 200) {
    for (const [entry, at] of warmAt) if (now - at > WARM_WINDOW) warmAt.delete(entry);
  }
  const url = '/api/audio?path=' + encodeURIComponent(path) + '&cache=2&warm=meta' +
    (revision ? '&v=' + encodeURIComponent(revision) : '');
  try {
    const request = fetch(url, {priority: 'low', keepalive: false} as RequestInit);
    void request.then((response) => {
      if (!response.ok) {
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
  }
}

/** Warm a track the listener is about to play. Called from hover, focus and
 *  pointer-down, so the tap itself inherits a resolved, edge-cached stream. */
export function warmSong(song: any): void {
  const path = song?.stream?.path || song?.hfPath;
  if (!prefetchEnabled || !path || !song?.isHf || song.isYouTube || song.isLocal || song.missing) return;
  warmPath(path, song?.stream?.revision || '');
}

/** Warm a specific rendition — hovering its button, or remembering the
 *  listener's preferred sound for the track that just started. */
export function warmVersion(song: any, version: AudioVersion): void {
  if (!prefetchEnabled || !song?.isHf || song.isYouTube || song.isLocal) return;
  const file = normalizeAudioVersions(song.audioVersions)[version];
  if (file) warmPath(file.path, file.revision);
}

/**
 * Warm the next track ahead of the skip.
 *
 * Do not drain a full next-track response into the HTTP cache: the listener
 * may never skip to it. Let the media element request only its startup/seek
 * ranges after the track is actually selected.
 */
export function preloadTrack(song: any): void {
  warmSong(song);
}

/** Load the next upcoming tracks into the browser cache. Tracks that left
 *  the upcoming list are dropped so their bytes do not go to waste. */
export function preloadTracks(songs: any[], limit = PRELOAD_AHEAD): void {
  if (!prefetchEnabled || !Array.isArray(songs) || !songs.length) return;
  for (const song of songs.slice(0, limit)) {
    if (!song?.hfPath || !song?.isHf || song.isYouTube || song.isLocal || song.missing) continue;
    preloadTrack(song);
  }
}

export function cancelPreload(): void {}
