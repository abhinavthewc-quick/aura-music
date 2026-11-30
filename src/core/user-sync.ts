/* Cloud-authoritative account sync. localStorage remains the offline cache and
   the app keeps working without an account, but once signed in the D1 copy wins:
   a rejected push means the client pulls and applies the server payload rather
   than overwriting it. Playlists are validated with the same strict parser used
   by the local store before anything is written back. */

import { parsePlaylistStore } from './playlist-data';
import { stableTrackRef } from './track-identity';
import { state } from './state';
import { cloudMe, cloudPull, cloudPush, cloudRecordPlay, getCloudSession,
  type CloudData, type PlaySnapshot } from './user-account';

export const SYNC_META_KEY = 'auraUserSync_v1';
const SYNC_KEYS = [
  'auraPlaylists', 'auraLikedSongs_v2', 'auraSettings_v1', 'recentlyPlayed', 'addedTracks',
  'aura_play_counts_v1', 'auraAudioVersion_v1', 'auraAmbientEffect_v1',
  'auraSidebarCollapsed', 'auraProfiles_v1', 'auraUserName',
];

interface SyncMeta { revision: number; syncedAt: number; hash: string }
interface SyncPayload {
  version: 1;
  playlists?: unknown;
  likes?: unknown[];
  recentlyPlayed?: unknown[];
  addedTracks?: unknown[];
  settings?: Record<string, unknown>;
  playCounts?: Record<string, unknown>;
  audioVersion?: string;
  ambientEffect?: string[];
  sidebarCollapsed?: string;
  profiles?: Record<string, unknown>;
  userName?: string;
}

function readJson(key: string): any | undefined {
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  try { return JSON.parse(raw); } catch { return undefined; }
}
function readRaw(key: string): string | undefined {
  const value = localStorage.getItem(key);
  return value === null ? undefined : value;
}
function write(key: string, value: unknown): void {
  localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value));
}

function payloadHash(payload: unknown): string {
  const text = JSON.stringify(payload);
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16);
}

export function getSyncMeta(): SyncMeta {
  const value = readJson(SYNC_META_KEY);
  if (!value || !Number.isInteger(value.revision) || typeof value.hash !== 'string') {
    return {revision: 0, syncedAt: 0, hash: ''};
  }
  return {revision: value.revision, syncedAt: Number(value.syncedAt) || 0, hash: value.hash};
}
function setSyncMeta(revision: number, payload: unknown): void {
  write(SYNC_META_KEY, {revision, syncedAt: Date.now(), hash: payloadHash(payload)} satisfies SyncMeta);
}

export function collectLocalPayload(): SyncPayload {
  const payload: SyncPayload = {version: 1};
  const rawPlaylists = localStorage.getItem('auraPlaylists');
  if (rawPlaylists !== null) {
    try { payload.playlists = parsePlaylistStore(rawPlaylists, state.songs).store; } catch { /* corrupt local data stays local */ }
  }
  const likes = readJson('auraLikedSongs_v2');
  if (Array.isArray(likes)) payload.likes = likes;
  const recent = readJson('recentlyPlayed');
  if (Array.isArray(recent)) payload.recentlyPlayed = recent;
  const added = readJson('addedTracks');
  if (Array.isArray(added)) payload.addedTracks = added;
  const settings = readJson('auraSettings_v1');
  if (settings && typeof settings === 'object' && !Array.isArray(settings)) payload.settings = settings;
  const counts = readJson('aura_play_counts_v1');
  if (counts && typeof counts === 'object' && !Array.isArray(counts)) payload.playCounts = counts;
  const version = readRaw('auraAudioVersion_v1');
  if (version && version.length <= 32) payload.audioVersion = version;
  const ambient = readJson('auraAmbientEffect_v1');
  if (Array.isArray(ambient)) payload.ambientEffect = ambient;
  const sidebar = readRaw('auraSidebarCollapsed');
  if (sidebar === '0' || sidebar === '1') payload.sidebarCollapsed = sidebar;
  const profiles = readJson('auraProfiles_v1');
  if (profiles && typeof profiles === 'object' && !Array.isArray(profiles)) payload.profiles = profiles;
  const userName = readRaw('auraUserName');
  if (userName && userName.length <= 20) payload.userName = userName;
  return payload;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
function validPayload(payload: unknown): payload is SyncPayload {
  if (!isPlainObject(payload) || payload.version !== 1 || JSON.stringify(payload).length > 16 * 1024 * 1024) return false;
  const record = payload as Record<string, unknown>;
  const arrays: Array<[string, number]> = [['likes', 5000], ['recentlyPlayed', 10], ['addedTracks', 5000], ['ambientEffect', 20]];
  for (const [key, limit] of arrays) {
    const value = record[key];
    if (value !== undefined && (!Array.isArray(value) || value.length > limit)) return false;
  }
  for (const key of ['settings', 'playCounts', 'profiles']) {
    const value = record[key];
    if (value !== undefined && !isPlainObject(value)) return false;
  }
  if (payload.playlists !== undefined && (!isPlainObject(payload.playlists) || payload.playlists.version !== 2)) return false;
  return true;
}

/* Applying a server payload is a real local write: other tabs see it through
   the storage event, and the library/playlist surfaces get an explicit refresh
   event. In-memory settings are read at boot, so a later remote change may need
   a reload; that limitation is documented in docs/user-accounts.md. */
export function applyCloudPayload(payload: unknown): boolean {
  if (!validPayload(payload)) return false;
  try {
    if (payload.playlists !== undefined) {
      const parsed = parsePlaylistStore(JSON.stringify(payload.playlists), state.songs);
      localStorage.setItem('auraPlaylists', JSON.stringify(parsed.store));
    }
    if (payload.likes !== undefined) write('auraLikedSongs_v2', payload.likes);
    if (payload.recentlyPlayed !== undefined) write('recentlyPlayed', payload.recentlyPlayed);
    if (payload.addedTracks !== undefined) write('addedTracks', payload.addedTracks);
    if (payload.settings !== undefined) write('auraSettings_v1', payload.settings);
    if (payload.playCounts !== undefined) write('aura_play_counts_v1', payload.playCounts);
    if (payload.audioVersion !== undefined) write('auraAudioVersion_v1', payload.audioVersion);
    if (payload.ambientEffect !== undefined) write('auraAmbientEffect_v1', payload.ambientEffect);
    if (payload.sidebarCollapsed !== undefined) write('auraSidebarCollapsed', payload.sidebarCollapsed);
    if (payload.profiles !== undefined) write('auraProfiles_v1', payload.profiles);
    if (payload.userName !== undefined) write('auraUserName', payload.userName);
    window.dispatchEvent(new CustomEvent('aura:library-changed'));
    document.dispatchEvent(new Event('aura:data-synced'));
    return true;
  } catch {
    return false;
  }
}

async function pullAndApply(): Promise<boolean> {
  const remote: CloudData = await cloudPull();
  if (!remote.hasData || !applyCloudPayload(remote.payload)) return false;
  // Hash what the client will collect next time, not the raw server object:
  // local parsing normalizes playlist envelopes and key order.
  setSyncMeta(remote.revision, collectLocalPayload());
  return true;
}

export async function initialCloudSync(): Promise<void> {
  if (!getCloudSession()) return;
  const info = await cloudMe();
  if (!info.data.hasData) {
    // First sign-in: lift this browser's existing local library into the cloud.
    const payload = collectLocalPayload();
    const result = await cloudPush(payload, 0);
    setSyncMeta(result.revision, payload);
    return;
  }
  await pullAndApply();
}

export async function flushCloudPush(): Promise<void> {
  if (!getCloudSession()) return;
  const meta = getSyncMeta();
  const payload = collectLocalPayload();
  if (meta.hash === payloadHash(payload)) return;
  const result = await cloudPush(payload, meta.revision);
  if (result.conflict) { await pullAndApply(); return; }
  setSyncMeta(result.revision, payload);
}

let pushTimer: ReturnType<typeof setTimeout> | undefined;
export function scheduleCloudPush(delay = 1200): void {
  if (!getCloudSession()) return;
  if (pushTimer) clearTimeout(pushTimer);
  pushTimer = setTimeout(() => {
    pushTimer = undefined;
    void flushCloudPush().catch(() => { /* keep the dirty payload for a later flush */ });
  }, delay);
}

export async function recordCloudPlay(song: any): Promise<void> {
  if (!getCloudSession() || !song) return;
  const snapshot: PlaySnapshot = {
    title: String(song.title || '').slice(0, 500),
    artist: String(song.artist || '').slice(0, 500),
    img: String(song.img || '').slice(0, 2048),
    videoId: String(song.videoId || '').slice(0, 16),
    url: String(song.url || '').slice(0, 2048),
  };
  try { await cloudRecordPlay(stableTrackRef(song), snapshot); } catch { /* history is best-effort */ }
}

export function installUserSync(): void {
  window.addEventListener('aura:user-signed-in', () => { void initialCloudSync().catch(() => {}); });
  window.addEventListener('aura:user-signed-out', () => {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = undefined;
  });
  window.addEventListener('storage', event => {
    if (event.key && SYNC_KEYS.includes(event.key)) scheduleCloudPush();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flushCloudPush().catch(() => {});
  });
  window.addEventListener('online', () => { void initialCloudSync().catch(() => {}); });
  // A session restored on reload still needs a pull; sign-in events only fire
  // when this document performed the sign-in.
  void initialCloudSync().catch(() => {});
}
