export const AUDIO_VERSION_LABELS = {
  original: 'Original',
  bass: 'Bass boosted',
  'bass-reverb': 'Bass + reverb',
} as const;

export type AudioVersion = keyof typeof AUDIO_VERSION_LABELS;
export type ProcessedAudioVersion = Exclude<AudioVersion, 'original'>;
export interface AudioVersionFile {
  path: string;
  duration?: number;
  revision?: string;
  /** Integrated loudness (LUFS) measured when the file was encoded. Renditions
   *  are gain-matched to their original at encode time, so a published value
   *  removes the need to download the original just to measure it. */
  loudness?: number;
  /** True peak (dBFS) of the encoded file, when the encoder reported one. */
  peak?: number;
}
export type AudioVersions = Partial<Record<ProcessedAudioVersion, AudioVersionFile>>;
export interface AudioStreamFile { path: string; revision?: string; duration?: number; loudness?: number; peak?: number }
/** Segmented (HLS) encode: a content-addressed master playlist and its rungs. */
export interface AudioHlsFile { path: string; revision?: string }
export interface AudioVersionsIndex {
  v: 1;
  tracks: Record<string, AudioVersions>;
  /** Per-track streaming encode of the original (AAC in MP4). Present only for
   *  tracks the encoder has published; everything falls back to `hfPath`. */
  streams?: Record<string, AudioStreamFile>;
  /** Segmented encodes for tracks the encoder has segmented. */
  hls?: Record<string, AudioHlsFile>;
}
export const AUDIO_VERSION_PREFERENCE_KEY = 'auraAudioVersion_v1';

export function isAudioVersion(value: unknown): value is AudioVersion {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AUDIO_VERSION_LABELS, value);
}

/**
 * Derived audio lives in its own directories and is attached to a track, never
 * listed as one: `versions/` holds the renditions, `stream/` the streaming
 * encodes. Without this the bucket listing would show every encode as a
 * duplicate song.
 */
export function isAudioVersionPath(path: string): boolean {
  return /^(?:versions|stream|stream-hls)\//i.test(path);
}

export function normalizeAudioVersions(value: unknown): AudioVersions {
  const result: AudioVersions = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const mode of ['bass', 'bass-reverb'] as const) {
    const file = (value as Record<string, any>)[mode];
    const path = file?.path;
    const folderPath = typeof path === 'string' && new RegExp(`^versions/(?:[A-Za-z0-9_-]{11}|track-[a-f0-9]{20})/${mode}\\.(?:mp3|m4a)$`).test(path);
    if (typeof path !== 'string' || path.length > 1024 || (!path.startsWith(`versions/${mode}/`) && !folderPath) ||
      !/\.(mp3|m4a)$/i.test(path) || /[\\\x00-\x1f\x7f]/.test(path) ||
      path.split('/').some((part) => !part || part === '.' || part === '..')) continue;
    result[mode] = {path};
    if (typeof file.duration === 'number' && Number.isFinite(file.duration) && file.duration > 0) {
      result[mode].duration = file.duration;
    }
    const loudness = file.loudness;
    if (typeof loudness === 'number' && Number.isFinite(loudness) && loudness > -70 && loudness < 0) {
      result[mode].loudness = Math.round(loudness * 10) / 10;
    }
    const peak = file.peak;
    if (typeof peak === 'number' && Number.isFinite(peak) && peak <= 0 && peak > -70) {
      result[mode].peak = Math.round(peak * 10) / 10;
    }
    // The registry publishes the revision of every ready rendition. Pinning it
    // in the stream URL makes the bytes cacheable in the browser for a day.
    if (typeof file.revision === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(file.revision)) {
      result[mode].revision = file.revision;
    }
  }
  return result;
}

/** A published streaming encode of an original: AAC in MP4, faststart, loudness
 *  normalised. Kept in one directory so it can never be mistaken for a second
 *  catalogue entry. */
export function normalizeStreamFile(value: unknown): AudioStreamFile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const file = value as any;
  const path = file.path;
  if (typeof path !== 'string' || path.length > 1024 || !/^stream\/(?:[A-Za-z0-9_-]{11}|track-[a-f0-9]{20})\.m4a$/.test(path) ||
    /[\\\x00-\x1f\x7f]/.test(path)) return null;
  const result: AudioStreamFile = {path};
  if (typeof file.revision === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(file.revision)) result.revision = file.revision;
  if (typeof file.duration === 'number' && Number.isFinite(file.duration) && file.duration > 0) result.duration = file.duration;
  if (typeof file.loudness === 'number' && Number.isFinite(file.loudness) && file.loudness > -70 && file.loudness < 0) {
    result.loudness = Math.round(file.loudness * 10) / 10;
  }
  if (typeof file.peak === 'number' && Number.isFinite(file.peak) && file.peak <= 0 && file.peak > -70) {
    result.peak = Math.round(file.peak * 10) / 10;
  }
  return result;
}

/** A published segmented encode. The directory carries the revision, so every
 *  playlist and segment below it is immutable and cacheable for a year. */
export function normalizeHlsFile(value: unknown): AudioHlsFile | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const file = value as any;
  const path = file.path;
  if (typeof path !== 'string' || path.length > 1024 ||
    !/^stream-hls\/(?:[A-Za-z0-9_-]{11}|track-[a-f0-9]{20})\/[a-f0-9]{16}\/master\.m3u8$/.test(path) ||
    /[\\\x00-\x1f\x7f]/.test(path)) return null;
  const result: AudioHlsFile = {path};
  if (typeof file.revision === 'string' && /^[a-f0-9]{16}$/.test(file.revision)) result.revision = file.revision;
  return result;
}

export function parseAudioVersionsIndex(value: unknown): AudioVersionsIndex {
  const result: AudioVersionsIndex = {v: 1, tracks: {}};
  const data = value as any;
  if (data?.v !== 1 || !data.tracks || typeof data.tracks !== 'object' || Array.isArray(data.tracks)) return result;
  for (const [ref, files] of Object.entries(data.tracks)) {
    if (!/^video:[A-Za-z0-9_-]{11}$/.test(ref) && !/^id:hf:.+/.test(ref)) continue;
    result.tracks[ref] = normalizeAudioVersions(files);
  }
  if (data.streams && typeof data.streams === 'object' && !Array.isArray(data.streams)) {
    const streams: Record<string, AudioStreamFile> = {};
    for (const [ref, file] of Object.entries(data.streams)) {
      if (!/^video:[A-Za-z0-9_-]{11}$/.test(ref) && !/^id:hf:.+/.test(ref)) continue;
      const normalized = normalizeStreamFile(file);
      if (normalized) streams[ref] = normalized;
    }
    if (Object.keys(streams).length) result.streams = streams;
  }
  if (data.hls && typeof data.hls === 'object' && !Array.isArray(data.hls)) {
    const hls: Record<string, AudioHlsFile> = {};
    for (const [ref, file] of Object.entries(data.hls)) {
      if (!/^video:[A-Za-z0-9_-]{11}$/.test(ref) && !/^id:hf:.+/.test(ref)) continue;
      const normalized = normalizeHlsFile(file);
      if (normalized) hls[ref] = normalized;
    }
    if (Object.keys(hls).length) result.hls = hls;
  }
  return result;
}

export function resolveAudioVersion(song: any, preferred: AudioVersion): AudioVersion {
  if (!song?.isHf || song.isLocal || song.isYouTube || preferred === 'original') return 'original';
  return normalizeAudioVersions(song.audioVersions)[preferred] ? preferred : 'original';
}

export function readAudioVersionPreference(): AudioVersion {
  try {
    const value = localStorage.getItem(AUDIO_VERSION_PREFERENCE_KEY);
    return isAudioVersion(value) ? value : 'original';
  } catch { return 'original'; }
}
