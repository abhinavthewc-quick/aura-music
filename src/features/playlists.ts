import { state, $, rebuildSongs } from '../core/state';
import { confirmDialog, fmt, toast, getSavedUserName } from '../core/dom';
import { goTab, showPlaylistTab } from '../ui/nav';
import { goToSearchCategory, searchYouTube } from './search';
import { findSongById, playTrackSequence, renderUpNext } from './queue';
import { restoreLocalFile, songItemHTML, persistAddedSongs } from './library';
import { findSmartPlaylist, getSmartPlaylists, type SmartPlaylist } from './smart-playlists';
import { resolveTrackSnapshot, snapshotTrack, stableTrackRef, trackAvailable } from '../core/track-identity';
import {
  PLAYLISTS_KEY, MAX_PLAYLISTS, MAX_TRACKS_PER_PLAYLIST, MAX_IMPORT_BYTES,
  parsePlaylistStore, normalizePlaylist, decodePlaylistFile, encodePlaylistFile, PlaylistDataError,
  type Playlist, type PlaylistStore, type PlaylistTrackRef,
} from '../core/playlist-data';
import { parseImportedPlaylist, type ImportedTrack, type ImportedPlaylist } from '../core/playlist-import';

type PlaylistEntry = {
  ref: PlaylistTrackRef;
  song: any | null;
  position: number;
};

let currentPlaylistId: string | null = null;
let editingPlaylistId: string | null = null;
let pendingTrackRef: PlaylistTrackRef | null = null;
/* The "Add songs" list under a playlist shows a moving window of the library,
   so the refresh button never repeats the same ten songs. */
let suggestionOffset = 0;
let suggestionQuery = '';
let pendingRelink: { playlistId: string; ref: string } | null = null;
let pendingCover: string | null = null;
let coverTouched = false;
let coverUiBound = false;
let playlistChannel: BroadcastChannel | null = null;

function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[character] as string));
}

function playlistId(): string {
  return typeof crypto?.randomUUID === 'function'
    ? `pl_${crypto.randomUUID()}`
    : `pl_${Date.now()}_${Math.floor(Math.random() * 1_000_000)}`;
}

export const stablePlaylistTrackRef = stableTrackRef;

function secondsOf(song: any): number {
  if (typeof song?.duration === 'number' && Number.isFinite(song.duration)) return Math.max(0, Math.round(song.duration));
  if (typeof song?.duration !== 'string' || !song.duration.includes(':')) return 0;
  return song.duration.split(':').reduce((total: number, part: string) => total * 60 + (Number(part) || 0), 0);
}

let storageError = '';
function loadStore(): PlaylistStore {
  try {
    const {store} = parsePlaylistStore(localStorage.getItem(PLAYLISTS_KEY),state.songs);
    storageError = '';
    return store;
  } catch (error) {
    storageError = error instanceof PlaylistDataError ? error.message : 'Browser storage is unavailable. Your saved playlists have not been changed.';
    return {version:2,revision:0,playlists:[]};
  }
}
function loadPlaylists(): Playlist[] { return loadStore().playlists; }

function saveStore(store: PlaylistStore): void {
  localStorage.setItem(PLAYLISTS_KEY,JSON.stringify(store));
  try { playlistChannel?.postMessage({type:'changed',revision:store.revision}); } catch { /* storage events remain the fallback */ }
}

/** Web Locks serialize the read/modify/write across tabs. Older browsers use an
 * IndexedDB readwrite transaction as a short coordination lock, not an unsafe
 * localStorage check-then-set spinlock. No network or persistent account is involved.
 */
async function withPlaylistLock<T>(work: () => T): Promise<T> {
  const locks = (navigator as any).locks;
  if (locks?.request) return locks.request('aura-playlists-write',work);
  if (!globalThis.indexedDB) throw new Error('This browser cannot safely save playlists across tabs.');
  return new Promise<T>((resolve,reject) => {
    const request = indexedDB.open('auraPlaylistCoordination',1);
    request.onupgradeneeded = () => request.result.createObjectStore('writes');
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('Playlist storage is blocked by another browser tab.'));
    request.onsuccess = () => {
      const db = request.result;
      const transaction = db.transaction('writes','readwrite');
      const store = transaction.objectStore('writes');
      const read = store.get('lock');
      let value: T;
      let primaryCommitted = false;
      read.onsuccess = () => {
        try { value = work(); primaryCommitted = true; }
        catch (error) { transaction.abort(); reject(error); }
      };
      transaction.oncomplete = () => { db.close(); resolve(value); };
      transaction.onabort = transaction.onerror = () => {
        db.close();
        if (primaryCommitted) resolve(value);
        else reject(transaction.error || new Error('Playlist storage is unavailable.'));
      };
    };
  });
}

type MutationResult<T> = {ok:true;value:T} | {ok:false};
async function mutatePlaylists<T>(mutator: (playlists: Playlist[]) => T): Promise<MutationResult<T>> {
  try {
    const value = await withPlaylistLock(() => {
      const parsed = parsePlaylistStore(localStorage.getItem(PLAYLISTS_KEY),state.songs);
      const before = JSON.stringify(parsed.store.playlists);
      const result = mutator(parsed.store.playlists);
      parsed.store.playlists = parsed.store.playlists.map((item) => normalizePlaylist(item,state.songs,false,true));
      if (before !== JSON.stringify(parsed.store.playlists) || parsed.needsMigration) {
        parsed.store.revision += 1;
        saveStore(parsed.store);
      }
      return result;
    });
    renderAllPlaylistSurfaces();
    return {ok:true,value};
  } catch (error) {
    toast(error instanceof PlaylistDataError ? error.message : 'Aura could not save this change. Free browser storage or close conflicting tabs, then try again.', 'triangle-exclamation');
    return {ok:false};
  }
}

export async function preparePlaylistTrackEdit(): Promise<boolean> {
  const result = await mutatePlaylists(() => undefined);
  return result.ok;
}

async function migratePlaylistReferences(): Promise<void> {
  try {
    await withPlaylistLock(() => {
      const raw = localStorage.getItem(PLAYLISTS_KEY);
      const parsed = parsePlaylistStore(raw,state.songs);
      if (!parsed.needsMigration) return;
      // Keep the original legacy payload for recovery without touching it on a read.
      if (raw?.trim().startsWith('[') && !localStorage.getItem('auraPlaylists_backup_v1')) {
        try { localStorage.setItem('auraPlaylists_backup_v1',raw); } catch { /* the original still remains until the atomic replacement succeeds */ }
      }
      parsed.store.revision += 1;
      saveStore(parsed.store);
    });
    renderAllPlaylistSurfaces();
  } catch { renderAllPlaylistSurfaces(); /* the readonly notice explains malformed storage */ }
}

function playlistEntries(playlist: Playlist): PlaylistEntry[] {
  return playlist.tracks.map((ref,position) => {
    const song = resolveTrackSnapshot(ref,state.songs);
    return {ref,position,song:trackAvailable(song) ? song : null};
  });
}

function downloadRecoveryCopy(): void {
  try {
    const raw = localStorage.getItem(PLAYLISTS_KEY) || localStorage.getItem('auraPlaylists_backup_v1') || '';
    const link = document.createElement('a');
    const url = URL.createObjectURL(new Blob([raw],{type:'application/json'}));
    link.href = url; link.download = 'aura-playlists-recovery.json'; link.click();
    window.setTimeout(() => URL.revokeObjectURL(url),1000);
  } catch { toast('Browser storage is unavailable. Check this browser’s site permissions.', 'triangle-exclamation'); }
}

function ownerName(): string {
  return (getSavedUserName?.() || '').trim() || ($('displayUserName')?.textContent || '').trim() || 'Aura listener';
}
function durationLabel(seconds: number): string {
  if (seconds <= 0) return 'Duration unavailable';
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60);
  return hours ? `${hours} hr${minutes ? ` ${minutes} min` : ''}` : `${Math.max(1,minutes)} min`;
}
function playlistSummary(playlist: Playlist): string {
  const unavailable = playlistEntries(playlist).filter((entry) => !entry.song).length;
  return `${playlist.tracks.length} track${playlist.tracks.length === 1 ? '' : 's'} on this device${unavailable ? `. ${unavailable} unavailable` : ''}`;
}
/* One full cover photo per playlist, not a collage of four sleeves. */
function playlistCover(playlist: Playlist): string {
  return playlist.cover || playlistEntries(playlist).map(({song,ref}) => song?.img || ref.img || '').find(Boolean) || '';
}
function coversMarkup(playlist: Playlist, className: string): string {
  const cover = playlistCover(playlist);
  const title = className === 'playlist-picker-cover' ? '' : `<span class="playlist-cover-title">${esc(playlist.title)}</span>`;
  return `<div class="${className} playlist-cover-single" aria-hidden="true">${cover
    ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">`
    : '<span><i class="fa-solid fa-music"></i></span>'}${title}</div>`;
}
function ownerAvatarMarkup(): string {
  const photo = $('profilePhoto') as HTMLImageElement | null;
  return photo && photo.src && !photo.hidden ? `<img class="pl-owner-avatar" src="${esc(photo.src)}" alt="">`
    : `<span class="pl-owner-avatar">${esc(ownerName().slice(0,1).toUpperCase())}</span>`;
}

/* Auto playlists: built from the library by mood and hits, never stored. */
function smartCoverMarkup(playlist: SmartPlaylist, className: string): string {
  const cover = playlist.cover || playlist.covers[0] || '';
  return `<div class="${className} playlist-cover-single playlist-cover-photo" aria-hidden="true">${cover
    ? `<img src="${esc(cover)}" alt="" loading="lazy" decoding="async">`
    : '<span><i class="fa-solid fa-wand-magic-sparkles"></i></span>'}</div>`;
}
export function smartPlaylistsMarkup(smart: SmartPlaylist[]): string {
  if (!smart.length) return '';
  return `<section class="playlists-auto" aria-label="Made for you">
    <div class="playlists-auto-head">
      <div class="smart-rail-title"><h3>Made for you</h3><p>Built from your library by mood, genre and hits.</p></div>
      <div class="ytm-head-actions">
        <button type="button" class="ytm-nav-chevron" data-rail-arrow="-1" data-rail-target="homeSmartRail" title="Previous mixes" aria-label="Previous mixes"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button>
        <button type="button" class="ytm-nav-chevron" data-rail-arrow="1" data-rail-target="homeSmartRail" title="More mixes" aria-label="More mixes"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>
      </div>
    </div>
    <div class="playlists-grid smart-rail" id="homeSmartRail">${smart.map((playlist) => `<article class="playlist-card smart-card">
      <button class="playlist-card-open" type="button" data-smart-playlist="${esc(playlist.id)}" aria-label="Open ${esc(playlist.title)}">
        ${smartCoverMarkup(playlist,'playlist-card-cover')}<span class="playlist-card-copy"><strong>${esc(playlist.title)}</strong><small>${esc(playlist.badge)} · ${playlist.songs.length} song${playlist.songs.length === 1 ? '' : 's'}</small></span>
      </button>
    </article>`).join('')}</div>
  </section>`;
}
export function smartPlaylistMeta(smart: SmartPlaylist): string {
  const count = smart.songs.length;
  const total = smart.songs.reduce((sum, song) => sum + secondsOf(song), 0);
  return `${count} song${count === 1 ? '' : 's'} · ${durationLabel(total)}`;
}
function renderSmartPlaylistPage(host: HTMLElement, smart: SmartPlaylist): void {
  const songs = smart.songs;
  const cover = smart.cover || smart.covers[0] || '';
  host.innerHTML = `<div class="home-ambient" aria-hidden="true"></div><button class="app-back-btn pl-back" type="button" data-playlist-back><i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span>Back</span></button>
    <div class="pl-hero">
      ${cover ? `<div class="pl-hero-glow" aria-hidden="true"><img src="${esc(cover)}" alt="" loading="lazy" decoding="async"></div>` : ''}
      ${smartCoverMarkup(smart,'pl-cover pl-hero-cover')}
      <div class="pl-hero-info">
        <h2 class="pl-name">${esc(smart.title)}</h2>
        <p class="pl-pill">${esc(smartPlaylistMeta(smart))}</p>
        <div class="pl-actions">
          <button type="button" class="pl-action-save" data-save-smart aria-label="Save ${esc(smart.title)} to your playlists" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i><span>Save</span></button>
          <button type="button" class="pl-action-play" data-play-smart aria-label="Play ${esc(smart.title)}" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-play" aria-hidden="true"></i><span>Play</span></button>
          <button type="button" class="pl-action-round" data-shuffle-smart aria-label="Shuffle ${esc(smart.title)}" title="Shuffle" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-shuffle" aria-hidden="true"></i></button>
          <button type="button" class="pl-action-round" data-share-smart aria-label="Share ${esc(smart.title)}" title="Share" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-share-nodes" aria-hidden="true"></i></button>
        </div>
        <p class="pl-hero-desc">${esc(smart.description)}</p>
      </div>
    </div>
    <section class="pl-content-section"><div class="pl-section-head"><h3>Songs</h3><span>${songs.length}</span></div><div class="song-list">
      ${songs.map((song) => songItemHTML(song, undefined, undefined, 'data-play-smart-song')).join('')}
    </div></section>`;
  host.querySelector<HTMLElement>('[data-playlist-back]').onclick = () => goTab('tabPlaylists');
  host.querySelector<HTMLElement>('[data-play-smart]').onclick = () => playSmartPlaylist(smart.id,false);
  host.querySelector<HTMLElement>('[data-shuffle-smart]').onclick = () => playSmartPlaylist(smart.id,true);
  host.querySelector<HTMLElement>('[data-save-smart]').onclick = () => void saveSmartPlaylist(smart.id);
  host.querySelector<HTMLElement>('[data-share-smart]').onclick = () => shareSmartPlaylist(smart.id);
  host.querySelectorAll<HTMLElement>('[data-play-smart-song]').forEach((button) => {
    button.onclick = () => playSmartPlaylist(smart.id, false, button.dataset.playSmartSong);
  });
}
export async function saveSmartPlaylist(id: string): Promise<void> {
  const smart = findSmartPlaylist(id);
  if (!smart || !smart.songs.length) return;
  const result = await mutatePlaylists((playlists) => {
    if (playlists.length >= MAX_PLAYLISTS) throw new PlaylistDataError('Export or delete a playlist before saving another.');
    const refs = smart.songs.map((song) => snapshotTrack(song));
    const exists = playlists.some((item) => item.title === smart.title && item.tracks.length === refs.length && item.tracks.every((track, index) => track.ref === refs[index].ref));
    if (exists) throw new PlaylistDataError('This playlist is already in your playlists.');
    const now = Date.now();
    const smartCover = smart.cover || smart.covers[0] || '';
    const created: Playlist = {schemaVersion:2,id:playlistId(),title:smart.title,description:smart.description,...(smartCover ? {cover: smartCover} : {}),createdAt:now,updatedAt:now,tracks:refs};
    playlists.unshift(created); return created;
  });
  if (result.ok) toast(`Saved “${smart.title}” to your playlists.`, 'circle-check');
}
export function shareSmartPlaylist(id: string): void {
  const smart = findSmartPlaylist(id);
  if (!smart || !smart.songs.length) return;
  void sharePlaylistFile(smartAsPlaylist(smart));
}
function playSmartPlaylist(id: string, shuffle: boolean, startId?: string | number): void {
  const smart = findSmartPlaylist(id);
  if (!smart || !smart.songs.length) return;
  const requested = startId === undefined ? null : smart.songs.find((song) => String(song.id) === String(startId));
  const first = requested || (shuffle ? smart.songs[Math.floor(Math.random() * smart.songs.length)] : smart.songs[0]);
  playTrackSequence(smart.songs.map((song) => song.id), {source:'library',collectionId:smart.id,label:smart.title,startId:first.id,shuffle});
}

export function renderPlaylistsPage(): void {
  const host = $('tabPlaylists');
  if (!host) return;
  const playlists = loadPlaylists();
  host.innerHTML = `<div class="home-ambient" aria-hidden="true"></div><div class="playlists-page-head">
    <div><h2>Playlists</h2><p>Your collections, in the order you choose.</p></div>
    <div class="playlists-page-actions">
      <button class="playlist-secondary-btn" type="button" data-import-playlist aria-label="Import a playlist file" title="Import a TXT, CSV or Aura playlist file" ${storageError ? 'disabled' : ''}><i class="fa-solid fa-file-import"></i><span>Import</span></button>
      <button class="playlist-create-btn" type="button" data-create-playlist aria-label="Create a playlist" ${storageError ? 'disabled' : ''}><i class="fa-solid fa-plus"></i><span>New playlist</span></button>
    </div></div>
    ${storageError ? `<div class="playlists-empty" role="alert"><h3>Saved playlists need attention</h3><p>${esc(storageError)}</p><button class="playlist-secondary-btn" type="button" data-recovery-copy>Download recovery copy</button></div>`
    : playlists.length ? `<div class="playlists-grid">${playlists.map((playlist) => `<article class="playlist-card">
      <button class="playlist-card-open" type="button" data-playlist-id="${esc(playlist.id)}" aria-label="Open ${esc(playlist.title)}">
        ${coversMarkup(playlist,'playlist-card-cover')}<span class="playlist-card-copy"><strong>${esc(playlist.title)}</strong><small>${esc(playlistSummary(playlist))}</small></span>
      </button><div class="playlist-card-menu-wrap">
        <button class="playlist-card-menu" type="button" data-playlist-menu="${esc(playlist.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="More options for ${esc(playlist.title)}"><i class="fa-solid fa-ellipsis"></i></button>
        <div class="playlist-card-pop" role="menu" hidden>
          <button type="button" role="menuitem" data-edit-playlist="${esc(playlist.id)}"><i class="fa-solid fa-pen" aria-hidden="true"></i><span>Edit details</span></button>
          <button type="button" role="menuitem" data-delete-playlist="${esc(playlist.id)}"><i class="fa-solid fa-trash" aria-hidden="true"></i><span>Delete playlist</span></button>
        </div>
      </div>
    </article>`).join('')}</div>` : `<div class="playlists-empty"><div class="playlists-empty-mark"><i class="fa-solid fa-bars-staggered"></i></div>
      <h3>Build your first playlist</h3><p>Collect tracks in a deliberate order. Playlists stay in this browser until you export them.</p>
      <button class="playlist-create-btn" type="button" data-create-playlist aria-label="Create your first playlist"><i class="fa-solid fa-plus"></i><span>New playlist</span></button></div>`}`;
  host.querySelectorAll<HTMLElement>('[data-create-playlist]').forEach((button) => { button.onclick = () => openPlaylistModal(); });
  host.querySelector<HTMLElement>('[data-import-playlist]')?.addEventListener('click',importPlaylistFile);
  host.querySelector<HTMLElement>('[data-recovery-copy]')?.addEventListener('click',downloadRecoveryCopy);
  host.querySelectorAll<HTMLElement>('[data-playlist-id]').forEach((button) => { button.onclick = () => openPlaylistPage(button.dataset.playlistId); });
  host.querySelectorAll<HTMLElement>('[data-edit-playlist]').forEach((button) => { button.onclick = () => { closePlaylistCardMenus(); openPlaylistModal(button.dataset.editPlaylist); }; });
  bindPlaylistCardMenus(host);
}

/* The card's "…" opens a small menu so a playlist can be edited or removed
   without opening it first. */
function closePlaylistCardMenus(except: HTMLElement | null = null): void {
  document.querySelectorAll<HTMLElement>('.playlist-card-pop').forEach((pop) => {
    if (pop === except) return;
    pop.hidden = true;
    pop.closest('.playlist-card-menu-wrap')?.querySelector('[data-playlist-menu]')?.setAttribute('aria-expanded','false');
  });
}
let playlistMenuDocBound = false;
function bindPlaylistCardMenus(host: HTMLElement): void {
  if (!playlistMenuDocBound) {
    playlistMenuDocBound = true;
    document.addEventListener('click', (event) => {
      if ((event.target as Element | null)?.closest('.playlist-card-menu-wrap')) return;
      closePlaylistCardMenus();
    });
    document.addEventListener('keydown', (event) => { if (event.key === 'Escape') closePlaylistCardMenus(); });
  }
  host.querySelectorAll<HTMLElement>('[data-playlist-menu]').forEach((button) => {
    button.onclick = () => {
      const pop = button.parentElement?.querySelector<HTMLElement>('.playlist-card-pop');
      if (!pop) return;
      const open = pop.hidden;
      closePlaylistCardMenus(pop);
      pop.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
      pop.querySelector<HTMLElement>('button')?.focus();
    };
  });
  host.querySelectorAll<HTMLElement>('[data-delete-playlist]').forEach((button) => {
    button.onclick = () => { closePlaylistCardMenus(); void deletePlaylist(button.dataset.deletePlaylist || ''); };
  });
}

export function renderSidebarPlaylists(): void {
  const playlists = loadPlaylists();
  const sidebar = $('sidebarPlaylists');
  if (sidebar) {
    sidebar.innerHTML = playlists.map((playlist) => `<button class="ytm-playlist-item" type="button" data-sidebar-playlist="${esc(playlist.id)}">
      <span class="ytm-pl-row"><span class="ytm-pl-name">${esc(playlist.title)}</span><small class="pl-count">${playlist.tracks.length}</small></span>
      <span class="ytm-pl-sub">${esc(playlistSummary(playlist))}</span></button>`).join('');
    sidebar.querySelectorAll<HTMLElement>('[data-sidebar-playlist]').forEach((button) => { button.onclick = () => openPlaylistPage(button.dataset.sidebarPlaylist); });
  }
  const drawer = $('drawerPlaylists');
  if (drawer) {
    drawer.innerHTML = `<button class="pl-link" type="button" data-drawer-kind="overview"><i class="fa-solid fa-bars-staggered"></i><span>Playlists</span></button>
      <button class="pl-link" type="button" data-drawer-kind="favorites"><i class="fa-solid fa-heart"></i><span>Liked music</span></button>
      <button class="pl-link" type="button" data-drawer-kind="recent"><i class="fa-solid fa-clock-rotate-left"></i><span>Recently played</span></button>
      ${playlists.map((playlist) => `<button class="pl-link" type="button" data-drawer-kind="playlist" data-playlist-id="${esc(playlist.id)}"><i class="fa-solid fa-bars-staggered"></i><span>${esc(playlist.title)}</span><small class="pl-count">${playlist.tracks.length}</small></button>`).join('')}
      <button class="pl-link pl-new" type="button" data-drawer-kind="new" ${storageError ? 'disabled' : ''}><i class="fa-solid fa-plus"></i><span>New playlist</span></button>`;
    drawer.querySelectorAll<HTMLElement>('[data-drawer-kind]').forEach((button) => { button.onclick = () => drawerPlaylistTap(button.dataset.drawerKind,button.dataset.playlistId || ''); });
  }
  renderPlaylistsPage();
}

function reconcileActivePlaylist(): void {
  const context = state.playbackContext;
  if (!context || context.source !== 'playlist') return;
  const playlist = loadPlaylists().find((item) => item.id === context.collectionId);
  if (!playlist) {
    if (!storageError) { context.source = 'manual'; context.collectionId = undefined; context.label = 'Deleted playlist (playback copy)'; }
    return;
  }
  context.label = playlist.title;
  const ids = playlistEntries(playlist).filter((entry) => entry.song).map((entry) => stableTrackRef(entry.song));
  if (JSON.stringify(ids) === JSON.stringify(context.order)) return;
  let anchor = context.playOrder[context.cursor];
  if (!ids.includes(anchor)) {
    anchor = context.playOrder.slice(0,context.cursor).reverse().find((id) => ids.includes(id));
  }
  context.order = ids;
  context.playOrder = state.isShuffle
    ? [...context.playOrder.filter((id) => ids.includes(id)),...ids.filter((id) => !context.playOrder.includes(id))]
    : [...ids];
  context.cursor = context.playOrder.indexOf(anchor);
  context.future = [];
  renderUpNext();
}
function renderAllPlaylistSurfaces(): void {
  const focused = document.activeElement as HTMLElement | null;
  const focusData = focused?.closest('#tabPlaylist') ? {...focused.dataset} : null;
  renderSidebarPlaylists();
  if (currentPlaylistId && $('tabPlaylist')?.classList.contains('active')) renderPlaylistPage();
  const picker = $('playlistPicker');
  if (picker?.classList.contains('active')) renderPickerOptions(picker);
  reconcileActivePlaylist();
  if (focusData && Object.keys(focusData).length) {
    const replacement = [...$('tabPlaylist').querySelectorAll<HTMLElement>('button')].find((button) => Object.entries(focusData).every(([key,value]) => button.dataset[key] === value));
    replacement?.focus({preventScroll:true});
  }
}

export function drawerPlaylistTap(kind: string,id: string): void {
  if ($('sideMenu')) $('sideMenu').style.display = 'none';
  if (kind === 'overview') return goTab('tabPlaylists');
  if (kind === 'favorites' || kind === 'recent') return goToSearchCategory(kind);
  if (kind === 'playlist') return openPlaylistPage(id);
  openPlaylistModal();
}

let editingBaseline: {title:string;description:string} | null = null;
let submitting = false;
export function openPlaylistModal(id?: string): void {
  loadStore();
  if (storageError) { goTab('tabPlaylists'); return; }
  const playlist = id ? loadPlaylists().find((item) => item.id === id) : null;
  if (id && !playlist) { toast('That playlist was deleted in another tab.', 'circle-info'); return; }
  editingPlaylistId = id || null;
  editingBaseline = playlist ? {title:playlist.title,description:playlist.description} : null;
  pendingCover = playlist?.cover || '';
  coverTouched = false;
  bindPlaylistCoverUi();
  refreshPlaylistCoverUI(editingPlaylistId);
  const title = $('playlistTitleInput') as HTMLInputElement, description = $('playlistDescInput') as HTMLInputElement;
  const submit = $('playlistSubmitBtn') as HTMLButtonElement, modal = $('playlistModal');
  if (!modal || !title || !description || !submit) return;
  $('playlistModalTitle').textContent = playlist ? 'Edit playlist' : 'New playlist';
  submit.textContent = playlist ? 'Save changes' : 'Create playlist';
  title.value = playlist?.title || ''; description.value = playlist?.description || '';
  $('playlistCreateError').hidden = true;
  updatePlaylistCta();
  modal.classList.add('active'); modal.setAttribute('aria-hidden','false'); document.body.classList.add('modal-open');
}
export function closePlaylistModal(): void {
  $('playlistModal')?.classList.remove('active');
  $('playlistModal')?.setAttribute('aria-hidden','true');
  document.body.classList.remove('modal-open');
  editingPlaylistId = null; editingBaseline = null; pendingTrackRef = null; pendingCover = null; coverTouched = false;
}

/* ---- Cover editing: gallery upload or a song cover ---- */
function refreshPlaylistCoverUI(playlistId?: string | null): void {
  const preview = $('playlistCoverPreview');
  if (preview) preview.innerHTML = pendingCover ? `<img src="${esc(pendingCover)}" alt="">` : '<i class="fa-solid fa-image" aria-hidden="true"></i>';
  const strip = $('playlistCoverSongs');
  if (!strip) return;
  const covers: string[] = [];
  const add = (value: unknown) => {
    const url = String(value || '');
    if (/^(https?:\/\/|\/|data:image\/(?:png|jpe?g|webp|gif);base64,)/i.test(url) && !covers.includes(url)) covers.push(url);
  };
  const playlist = playlistId ? loadPlaylists().find((item) => item.id === playlistId) : null;
  if (playlist) for (const entry of playlistEntries(playlist)) add(entry.song?.img || entry.ref.img);
  for (const song of state.songs) { if (covers.length >= 18) break; add(song.img); }
  strip.innerHTML = covers.map((url) => `<button type="button" class="playlist-cover-song${pendingCover === url ? ' active' : ''}" data-cover-url="${esc(url)}" role="option" aria-selected="${pendingCover === url}" aria-label="Use this song cover"><img src="${esc(url)}" alt="" loading="lazy" decoding="async"></button>`).join('');
  strip.hidden = !covers.length;
}
function bindPlaylistCoverUi(): void {
  if (coverUiBound) return;
  coverUiBound = true;
  $('playlistCoverUploadBtn')?.addEventListener('click', () => ($('playlistCoverFileInput') as HTMLInputElement | null)?.click());
  $('playlistCoverClearBtn')?.addEventListener('click', () => { pendingCover = null; coverTouched = true; refreshPlaylistCoverUI(editingPlaylistId); });
  ($('playlistCoverFileInput') as HTMLInputElement | null)?.addEventListener('change', async (event) => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    if (!file.type.startsWith('image/')) { toast('Choose an image file.', 'triangle-exclamation'); input.value = ''; return; }
    try { pendingCover = await resizeCoverImage(file); coverTouched = true; refreshPlaylistCoverUI(editingPlaylistId); }
    catch { toast('This image could not be read.', 'triangle-exclamation'); }
    input.value = '';
  });
  $('playlistCoverSongs')?.addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest<HTMLElement>('[data-cover-url]');
    if (!button) return;
    pendingCover = button.dataset.coverUrl || null; coverTouched = true; refreshPlaylistCoverUI(editingPlaylistId);
  });
}
async function resizeCoverImage(file: File): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => { image.onload = () => resolve(); image.onerror = () => reject(new Error('bad image')); image.src = url; });
    const size = 480;
    const ratio = Math.min(1, size / Math.max(image.naturalWidth || size, image.naturalHeight || size));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round((image.naturalWidth || size) * ratio));
    canvas.height = Math.max(1, Math.round((image.naturalHeight || size) * ratio));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas is unavailable');
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.82);
  } finally { URL.revokeObjectURL(url); }
}
export function updatePlaylistCta(): void {
  const title = ($('playlistTitleInput') as HTMLInputElement | null)?.value.trim();
  const submit = $('playlistSubmitBtn') as HTMLButtonElement | null;
  if (submit) submit.disabled = submitting || !title;
  if (title) $('playlistCreateError').hidden = true;
}
export async function submitPlaylistModal(): Promise<void> {
  if (submitting) return;
  const title = ($('playlistTitleInput') as HTMLInputElement).value.trim();
  const description = ($('playlistDescInput') as HTMLInputElement).value.trim();
  if (!title) { $('playlistCreateError').hidden = false; $('playlistTitleInput').focus(); return; }
  const editingId = editingPlaylistId, baseline = editingBaseline, ref = pendingTrackRef;
  submitting = true; updatePlaylistCta();
  const result = await mutatePlaylists((playlists) => {
    if (editingId) {
      const existing = playlists.find((item) => item.id === editingId);
      if (!existing) throw new PlaylistDataError('That playlist was deleted in another tab.');
      if (baseline && (existing.title !== baseline.title || existing.description !== baseline.description)) throw new PlaylistDataError('This playlist was edited in another tab. Reopen Edit to use the latest details.');
      existing.title = title; existing.description = description;
      if (coverTouched) { if (pendingCover) existing.cover = pendingCover; else delete existing.cover; }
      existing.updatedAt = Math.max(Date.now(),existing.updatedAt + 1);
      return existing;
    }
    if (playlists.length >= MAX_PLAYLISTS) throw new PlaylistDataError(`You can keep at most ${MAX_PLAYLISTS} playlists. Export or delete one before creating another.`);
    const now = Date.now();
    const created: Playlist = {schemaVersion:2,id:playlistId(),title,description,...(pendingCover ? {cover: pendingCover} : {}),createdAt:now,updatedAt:now,tracks:ref ? [ref] : []};
    playlists.unshift(created); return created;
  });
  submitting = false; updatePlaylistCta();
  if (!result.ok) return;
  closePlaylistModal();
  toast(editingId ? 'Playlist updated.' : `Playlist “${title}” created`, 'circle-check');
  openPlaylistPage(result.value.id);
}

/* Search asks for playlists too ("romantic playlist", "tamil hits"). Words
   like "playlist" are ignored, so the mood or language word decides. */
export interface PlaylistSearchHit { id: string; title: string; subtitle: string; cover: string; }
const PLAYLIST_QUERY_STOP_WORDS = new Set(['playlist','playlists','song','songs','mix','mixes','the','and','for']);

export function searchPlaylists(query: string, limit = 4): PlaylistSearchHit[] {
  const words = String(query || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1 && !PLAYLIST_QUERY_STOP_WORDS.has(word));
  if (!words.length) return [];
  const hits: Array<PlaylistSearchHit & { score: number }> = [];
  const consider = (id: string, title: string, subtitle: string, cover: string, description = '') => {
    const titleText = title.toLowerCase();
    const fullText = `${titleText} ${subtitle.toLowerCase()} ${description.toLowerCase()}`;
    const score = words.reduce((sum, word) => sum + (titleText.includes(word) ? 2 : fullText.includes(word) ? 1 : 0), 0);
    if (score > 0) hits.push({ id, title, subtitle, cover, score });
  };
  for (const playlist of loadPlaylists()) {
    const entries = playlistEntries(playlist);
    const cover = playlistCover(playlist);
    const total = entries.reduce((sum, entry) => sum + secondsOf(entry.song), 0);
    consider(playlist.id, playlist.title, `${entries.length} song${entries.length === 1 ? '' : 's'} · ${durationLabel(total)}`, cover, playlist.description || '');
  }
  for (const smart of getSmartPlaylists()) {
    consider(smart.id, smart.title, `${smart.badge} · ${smart.songs.length} song${smart.songs.length === 1 ? '' : 's'}`, smart.cover || smart.covers[0] || '', smart.description);
  }
  return hits.sort((a, b) => b.score - a.score).slice(0, limit)
    .map((hit) => ({ id: hit.id, title: hit.title, subtitle: hit.subtitle, cover: hit.cover }));
}

export function openPlaylistPage(id: string): void {
  if (!loadPlaylists().some((playlist) => playlist.id === id) && !findSmartPlaylist(id)) {
    currentPlaylistId = null; goTab('tabPlaylists'); toast('That playlist is no longer available.', 'circle-info'); return;
  }
  currentPlaylistId = id;
  suggestionOffset = 0;
  suggestionQuery = '';
  renderPlaylistPage(); showPlaylistTab('tabPlaylist'); window.scrollTo({top:0,behavior:'auto'});
}
function renderPlaylistPage(): void {
  const host = $('tabPlaylist');
  if (!host) return;
  const smart = findSmartPlaylist(currentPlaylistId || '');
  if (smart) { renderSmartPlaylistPage(host, smart); return; }
  const playlist = loadPlaylists().find((item) => item.id === currentPlaylistId);
  if (!playlist) { currentPlaylistId = null; goTab('tabPlaylists'); return; }
  const entries = playlistEntries(playlist), available = entries.filter((entry) => entry.song);
  const missing = entries.length - available.length;
  const cover = playlistCover(playlist);
  host.innerHTML = `<div class="home-ambient" aria-hidden="true"></div><button class="app-back-btn pl-back" type="button" data-playlist-back><i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span>Back</span></button>
    <div class="pl-hero">
      ${cover ? `<div class="pl-hero-glow" aria-hidden="true"><img src="${esc(cover)}" alt="" loading="lazy" decoding="async"></div>` : ''}
      ${coversMarkup(playlist,'pl-cover pl-hero-cover')}
      <div class="pl-hero-info">
        <h2 class="pl-name">${esc(playlist.title)}</h2>
        <p class="pl-pill">${entries.length} track${entries.length === 1 ? '' : 's'} · ${durationLabel(available.reduce((sum,entry) => sum + secondsOf(entry.song),0))}${missing ? ` · ${missing} unavailable` : ''}</p>
        <div class="pl-actions">
          <button type="button" class="pl-action-play" data-play-playlist aria-label="Play ${esc(playlist.title)}" ${available.length ? '' : 'disabled'}><i class="fa-solid fa-play" aria-hidden="true"></i><span>Play</span></button>
          <button type="button" class="pl-action-round" data-edit-current aria-label="Edit ${esc(playlist.title)}" title="Edit"><i class="fa-solid fa-pen" aria-hidden="true"></i></button>
          <button type="button" class="pl-action-round" data-export-current aria-label="Export ${esc(playlist.title)}" title="Export"><i class="fa-solid fa-file-export" aria-hidden="true"></i></button>
          <button type="button" class="pl-action-round" data-share-current aria-label="Share ${esc(playlist.title)} as a file" title="Share"><i class="fa-solid fa-share-nodes" aria-hidden="true"></i></button>
          <button type="button" class="pl-action-round danger" data-delete-current aria-label="Delete ${esc(playlist.title)}" title="Delete"><i class="fa-solid fa-trash" aria-hidden="true"></i></button>
        </div>
        ${playlist.description ? `<p class="pl-hero-desc">${esc(playlist.description)}</p>` : ''}
      </div>
    </div>
    <section class="pl-content-section"><div class="pl-section-head"><h3>Tracks</h3><span>${entries.length}</span></div><div class="pl-track-list">
      ${entries.length ? entries.map((entry) => renderTrackRow(playlist,entry,entries.length)).join('') : '<div class="pl-empty"><h3>This playlist is empty</h3><p>Add a track from your library below or from any track menu.</p></div>'}
    </div></section>${renderSuggestions(playlist)}`;
  host.querySelector<HTMLElement>('[data-playlist-back]').onclick = () => goTab('tabPlaylists');
  host.querySelector<HTMLElement>('[data-edit-current]').onclick = () => openPlaylistModal(playlist.id);
  host.querySelector<HTMLElement>('[data-export-current]').onclick = () => downloadPlaylistFile(playlist);
  host.querySelector<HTMLElement>('[data-share-current]').onclick = () => void playlistPageShare();
  host.querySelector<HTMLElement>('[data-delete-current]').onclick = () => void deletePlaylist(playlist.id);
  host.querySelector<HTMLElement>('[data-play-playlist]').onclick = () => playPlaylist(playlist.id);
  host.querySelectorAll<HTMLElement>('[data-play-ref]').forEach((button) => { button.onclick = () => playPlaylist(playlist.id,button.dataset.playRef); });
  host.querySelectorAll<HTMLElement>('[data-remove-ref]').forEach((button) => { button.onclick = () => void removeTrackFromPlaylist(playlist.id,button.dataset.removeRef); });
  host.querySelectorAll<HTMLElement>('[data-move-ref]').forEach((button) => { button.onclick = () => void movePlaylistTrack(playlist.id,button.dataset.moveRef,Number(button.dataset.moveDelta)); });
  host.querySelectorAll<HTMLElement>('[data-relink-ref]').forEach((button) => { button.onclick = () => openRelinkPicker(playlist.id,button.dataset.relinkRef); });
  host.querySelectorAll<HTMLElement>('[data-restore-ref]').forEach((button) => { button.onclick = () => {
    const ref = playlist.tracks.find((item) => item.ref === button.dataset.restoreRef);
    if (ref) restoreLocalFile(ref.ref.startsWith('id:') ? ref.ref.slice(3) : `local_${crypto.randomUUID()}`,ref);
  }; });
  bindSuggestions(host,playlist);
  wireTrackDragging(host,playlist.id);
}
function renderTrackRow(playlist: Playlist,entry: PlaylistEntry,length: number): string {
  const title = entry.song?.title || entry.ref.title, artist = entry.song?.artist || entry.ref.artist;
  const key = esc(entry.ref.ref), image = entry.song?.img || entry.ref.img;
  const duration = entry.song ? fmt(secondsOf(entry.song)) : '';
  return `<div class="pl-track${entry.song ? '' : ' is-missing'}" draggable="true" data-track-ref="${key}">
    <span class="pl-track-number" aria-hidden="true">${entry.position + 1}</span>
    ${image ? `<img src="${esc(image)}" alt="" loading="lazy" decoding="async">` : '<span class="pl-track-placeholder" aria-hidden="true"><i class="fa-solid fa-music"></i></span>'}
    ${entry.song ? `<button class="pl-track-main" type="button" data-play-ref="${key}" aria-label="Play ${esc(title)} by ${esc(artist)}"><span class="pl-track-meta"><b>${esc(title)}</b><span>${esc(artist)}</span></span></button>`
      : `<div class="pl-track-main"><span class="pl-track-meta"><b>${esc(title)}</b><span>${esc(artist)} — unavailable</span></span>${entry.ref.source === 'local' ? `<button class="pl-relink-btn" type="button" data-restore-ref="${key}" aria-label="Restore the file for ${esc(title)}">Restore file</button>` : ''}<button class="pl-relink-btn" type="button" data-relink-ref="${key}" aria-label="Relink ${esc(title)}">Relink</button></div>`}
    <span class="pl-track-duration" aria-hidden="true">${duration}</span>
    <div class="pl-track-order">
      <button type="button" data-move-ref="${key}" data-move-delta="-1" aria-label="Move ${esc(title)} up" aria-disabled="${entry.position === 0}"><i class="fa-solid fa-chevron-up"></i></button>
      <button type="button" data-move-ref="${key}" data-move-delta="1" aria-label="Move ${esc(title)} down" aria-disabled="${entry.position === length - 1}"><i class="fa-solid fa-chevron-down"></i></button>
      <button class="pl-track-drag" type="button" data-drag-ref="${key}" aria-label="Drag ${esc(title)} to reorder"><i class="fa-solid fa-grip-lines"></i></button>
    </div><button class="pl-track-remove" type="button" data-remove-ref="${key}" aria-label="Remove ${esc(title)} from ${esc(playlist.title)}"><i class="fa-solid fa-xmark"></i></button>
  </div>`;
}
function suggestionPool(playlist: Playlist): any[] {
  const added = new Set(playlist.tracks.map((ref) => ref.ref));
  return state.songs.filter((song) => trackAvailable(song) && !added.has(stableTrackRef(song)));
}
function suggestionRows(playlist: Playlist): string {
  const pool = suggestionPool(playlist);
  const query = suggestionQuery.trim().toLowerCase();
  let songs: any[] = [];
  if (query) {
    songs = pool.filter((song) => `${song.title} ${song.artist}`.toLowerCase().includes(query)).slice(0, 20);
  } else if (pool.length) {
    const start = suggestionOffset % pool.length;
    songs = [...pool.slice(start), ...pool.slice(0, start)].slice(0, 10);
  }
  if (!songs.length) return `<div class="pl-empty pl-suggest-empty"><p>${query ? 'No songs match this search.' : 'Every song in your library is already in this playlist.'}</p></div>`;
  return songs.map((song) => `<div class="pl-track pl-suggestion"><img src="${esc(song.img || '')}" alt="" loading="lazy" decoding="async"><div class="pl-track-meta"><b>${esc(song.title)}</b><span>${esc(song.artist)}</span></div>
    <button class="pl-add-btn" type="button" data-add-id="${esc(song.id)}" aria-label="Add ${esc(song.title)} to ${esc(playlist.title)}"><i class="fa-solid fa-plus"></i><span>Add</span></button></div>`).join('');
}
function renderSuggestions(playlist: Playlist): string {
  return `<section class="pl-content-section pl-suggestions" data-suggestions><div class="pl-section-head"><h3>Add songs</h3><span data-suggest-count>${suggestionPool(playlist).length} available</span></div>
    <label class="pl-suggest-search"><i class="fa-solid fa-magnifying-glass" aria-hidden="true"></i><input type="search" data-suggest-input value="${esc(suggestionQuery)}" placeholder="Search songs to add" aria-label="Search songs to add" autocomplete="off"></label>
    <div class="pl-track-list" data-suggest-list>${suggestionRows(playlist)}</div>
    <button class="pl-suggest-refresh" type="button" data-suggest-refresh><i class="fa-solid fa-rotate" aria-hidden="true"></i><span>Load other songs</span></button></section>`;
}
/* The search box and the refresh button repaint only the suggestion list, so
   the rest of the page and the scroll position stay where they are. */
function bindSuggestions(host: HTMLElement, playlist: Playlist): void {
  const section = host.querySelector<HTMLElement>('[data-suggestions]');
  if (!section) return;
  const list = section.querySelector<HTMLElement>('[data-suggest-list]');
  const count = section.querySelector<HTMLElement>('[data-suggest-count]');
  const paint = () => {
    if (list) list.innerHTML = suggestionRows(playlist);
    if (count) count.textContent = `${suggestionPool(playlist).length} available`;
  };
  section.querySelector<HTMLElement>('[data-suggest-refresh]')?.addEventListener('click', () => { suggestionOffset += 10; paint(); });
  section.querySelector<HTMLInputElement>('[data-suggest-input]')?.addEventListener('input', (event) => {
    suggestionQuery = (event.target as HTMLInputElement).value;
    paint();
  });
  list?.addEventListener('click', (event) => {
    const button = (event.target as Element | null)?.closest<HTMLElement>('[data-add-id]');
    if (button?.dataset.addId) void addTrackToPlaylist(playlist.id, button.dataset.addId);
  });
}
function wireTrackDragging(host: HTMLElement,id: string): void {
  let source: string | null = null;
  host.querySelectorAll<HTMLElement>('[data-track-ref]').forEach((row) => {
    row.ondragstart = (event) => { source = row.dataset.trackRef; event.dataTransfer?.setData('text/plain',source); row.classList.add('is-dragging'); };
    row.ondragend = () => { source = null; row.classList.remove('is-dragging'); };
    row.ondragover = (event) => { if (source) event.preventDefault(); };
    row.ondrop = (event) => { event.preventDefault(); if (source && source !== row.dataset.trackRef) void reorderPlaylistTrack(id,source,row.dataset.trackRef); source = null; };
  });
  host.querySelectorAll<HTMLElement>('[data-drag-ref]').forEach((handle) => {
    let target: string | null = null, pointer = -1;
    handle.onpointerdown = (event) => { event.preventDefault(); pointer = event.pointerId; source = handle.dataset.dragRef; target = source; handle.setPointerCapture?.(pointer); };
    handle.onpointermove = (event) => {
      if (event.pointerId !== pointer) return;
      const row = document.elementFromPoint(event.clientX,event.clientY)?.closest<HTMLElement>('[data-track-ref]');
      if (row && host.contains(row)) target = row.dataset.trackRef;
    };
    handle.onpointerup = (event) => { if (event.pointerId === pointer && source && target && source !== target) void reorderPlaylistTrack(id,source,target); pointer = -1; source = target = null; };
    handle.onpointercancel = () => { pointer = -1; source = target = null; };
  });
}

export function playPlaylist(id: string,requested: number | string = 0): void {
  const playlist = loadPlaylists().find((item) => item.id === id);
  if (!playlist) return;
  const entries = playlistEntries(playlist).filter((entry) => entry.song);
  if (!entries.length) { toast('No available tracks remain. Restore or relink a track before playing this playlist.', 'circle-info'); return; }
  const selected = typeof requested === 'string' ? entries.find((entry) => entry.ref.ref === requested) : entries.find((entry) => entry.position === requested) || entries[0];
  if (!selected) { toast('That track is no longer available.', 'circle-info'); return; }
  playTrackSequence(entries.map((entry) => entry.song.id), {source:'playlist',collectionId:id,label:playlist.title,startId:selected.song.id,shuffle:false});
}

/* Used when a song is picked from the library: play the playlist that holds
   it, shuffled from that song. Saved playlists win over auto playlists; among
   auto playlists the most specific (shortest) match wins. */
export function findPlaylistForSong(song: any): { ids: Array<string | number>; source: 'playlist' | 'library'; collectionId: string; label: string } | null {
  if (!song) return null;
  const ref = stableTrackRef(song);
  const contains = (item: any) => item && (stableTrackRef(item) === ref || String(item.id) === String(song.id));
  for (const playlist of loadPlaylists()) {
    const entries = playlistEntries(playlist).filter((entry) => entry.song && trackAvailable(entry.song));
    if (!entries.some((entry) => contains(entry.song))) continue;
    return { ids: entries.map((entry) => entry.song.id), source: 'playlist', collectionId: playlist.id, label: playlist.title };
  }
  const matches = getSmartPlaylists()
    .filter((smart) => smart.songs.some((item) => contains(item)))
    .sort((a, b) => a.songs.length - b.songs.length);
  const smart = matches[0];
  if (!smart) return null;
  return { ids: smart.songs.map((item) => item.id), source: 'library', collectionId: smart.id, label: smart.title };
}
export async function addTrackToPlaylist(id: string,trackIdOrLegacyIndex: string | number): Promise<void> {
  const song = typeof trackIdOrLegacyIndex === 'number' ? state.songs[trackIdOrLegacyIndex] : findSongById(trackIdOrLegacyIndex);
  if (!trackAvailable(song)) return;
  const ref = snapshotTrack(song);
  const result = await mutatePlaylists((playlists) => {
    const playlist = playlists.find((item) => item.id === id);
    if (!playlist) throw new PlaylistDataError('That playlist was deleted in another tab.');
    if (playlist.tracks.some((track) => track.ref === ref.ref)) throw new PlaylistDataError('That track is already in this playlist.');
    if (playlist.tracks.length >= MAX_TRACKS_PER_PLAYLIST) throw new PlaylistDataError('This playlist has reached its track limit.');
    playlist.tracks.push(ref); playlist.updatedAt = Date.now(); return playlist.title;
  });
  if (result.ok) toast(`Added to “${result.value}”`, 'circle-check');
}
export async function removeTrackFromPlaylist(id: string,key: string | number): Promise<void> {
  const result = await mutatePlaylists((playlists) => {
    const playlist = playlists.find((item) => item.id === id);
    if (!playlist) throw new PlaylistDataError('That playlist was deleted in another tab.');
    const index = typeof key === 'number' ? key : playlist.tracks.findIndex((track) => track.ref === key || track.legacyKey === key);
    if (index < 0 || index >= playlist.tracks.length) throw new PlaylistDataError('That track was already removed in another tab.');
    playlist.tracks.splice(index,1); playlist.updatedAt = Date.now();
  });
  if (result.ok) toast('Removed from playlist.', 'circle-check');
}
async function reorderPlaylistTrack(id: string,fromKey: string,toKey: string): Promise<void> {
  await mutatePlaylists((playlists) => {
    const playlist = playlists.find((item) => item.id === id);
    if (!playlist) throw new PlaylistDataError('That playlist was deleted in another tab.');
    const from = playlist.tracks.findIndex((track) => track.ref === fromKey), to = playlist.tracks.findIndex((track) => track.ref === toKey);
    if (from < 0 || to < 0) throw new PlaylistDataError('The playlist changed in another tab. Try the move again.');
    const [track] = playlist.tracks.splice(from,1); playlist.tracks.splice(to,0,track); playlist.updatedAt = Date.now();
  });
}
async function movePlaylistTrack(id: string,key: string,delta: number): Promise<void> {
  await mutatePlaylists((playlists) => {
    const playlist = playlists.find((item) => item.id === id);
    if (!playlist) throw new PlaylistDataError('That playlist was deleted in another tab.');
    const from = playlist.tracks.findIndex((track) => track.ref === key), to = from + delta;
    if (from < 0) throw new PlaylistDataError('That track was removed in another tab.');
    if (to < 0 || to >= playlist.tracks.length) return;
    const [track] = playlist.tracks.splice(from,1); playlist.tracks.splice(to,0,track); playlist.updatedAt = Date.now();
  });
}
export async function deletePlaylist(id: string): Promise<void> {
  const playlist = loadPlaylists().find((item) => item.id === id);
  if (!playlist) return;
  const confirmed = await confirmDialog({ title: 'Delete playlist?', message: `Delete “${playlist.title}”? Your music will remain in Aura.`, confirmLabel: 'Delete', danger: true });
  if (!confirmed) return;
  const result = await mutatePlaylists((playlists) => { const index = playlists.findIndex((item) => item.id === id); if (index >= 0) playlists.splice(index,1); });
  if (!result.ok) return;
  currentPlaylistId = null; goTab('tabPlaylists'); toast('Playlist deleted.', 'circle-check');
}

function ensurePlaylistPicker(): HTMLElement {
  let overlay = $('playlistPicker');
  if (overlay) return overlay;
  overlay = document.createElement('div'); overlay.id = 'playlistPicker'; overlay.className = 'playlist-picker';
  overlay.setAttribute('role','dialog'); overlay.setAttribute('aria-modal','true'); overlay.setAttribute('aria-labelledby','playlistPickerTitle'); overlay.setAttribute('aria-hidden','true');
  overlay.innerHTML = '<div class="playlist-picker-card"><div class="playlist-picker-head"><div><h3 id="playlistPickerTitle">Add to playlist</h3><p id="playlistPickerDescription">Choose a collection.</p></div><button type="button" data-close-picker aria-label="Close"><i class="fa-solid fa-xmark"></i></button></div><input class="playlist-picker-search" type="search" aria-label="Filter available tracks" placeholder="Find a replacement track" hidden><div class="playlist-picker-list" data-picker-list></div></div>';
  document.body.appendChild(overlay);
  overlay.querySelector<HTMLElement>('[data-close-picker]').onclick = () => closePlaylistPicker();
  overlay.onclick = (event) => { if (event.target === overlay) closePlaylistPicker(); };
  overlay.querySelector<HTMLInputElement>('.playlist-picker-search').oninput = () => renderPickerOptions(overlay);
  return overlay;
}
function renderPickerOptions(overlay: HTMLElement): void {
  const list = overlay.querySelector<HTMLElement>('[data-picker-list]'), search = overlay.querySelector<HTMLInputElement>('.playlist-picker-search');
  search.hidden = !pendingRelink;
  if (pendingRelink) {
    const query = search.value.trim().toLowerCase();
    const songs = state.songs.filter((song) => trackAvailable(song) && `${song.title} ${song.artist}`.toLowerCase().includes(query)).slice(0,100);
    list.innerHTML = songs.length ? songs.map((song) => `<button type="button" class="playlist-picker-option" data-relink-id="${esc(song.id)}"><span class="playlist-picker-cover"><img src="${esc(song.img || '')}" alt="" loading="lazy"></span><span><b>${esc(song.title)}</b><small>${esc(song.artist)}</small></span><i class="fa-solid fa-link"></i></button>`).join('') : '<p>No available tracks match. Try another search or restore the local file.</p>';
    list.querySelectorAll<HTMLElement>('[data-relink-id]').forEach((button) => { button.onclick = () => void relinkTrack(button.dataset.relinkId); });
    return;
  }
  const playlists = loadPlaylists();
  list.innerHTML = playlists.map((playlist) => {
    const added = playlist.tracks.some((track) => track.ref === pendingTrackRef?.ref);
    return `<button type="button" class="playlist-picker-option" data-picker-id="${esc(playlist.id)}" ${added ? 'disabled' : ''}>${coversMarkup(playlist,'playlist-picker-cover')}<span><b>${esc(playlist.title)}</b><small>${added ? 'Already added' : playlistSummary(playlist)}</small></span><i class="fa-solid ${added ? 'fa-check' : 'fa-plus'}"></i></button>`;
  }).join('') + `<button type="button" class="playlist-picker-new" data-picker-new ${storageError ? 'disabled' : ''}><i class="fa-solid fa-plus"></i><span>Create a new playlist</span></button>`;
  list.querySelectorAll<HTMLElement>('[data-picker-id]').forEach((button) => { button.onclick = () => void addPendingTrack(button.dataset.pickerId); });
  list.querySelector<HTMLElement>('[data-picker-new]').onclick = () => { closePlaylistPicker(false); openPlaylistModal(); };
}
function showPicker(): void {
  const overlay = ensurePlaylistPicker(); renderPickerOptions(overlay); overlay.classList.add('active'); overlay.setAttribute('aria-hidden','false'); document.body.classList.add('modal-open');
}
export function openPlaylistPicker(id: string | number): void {
  const song = findSongById(id);
  if (!song) return;
  pendingRelink = null; pendingTrackRef = snapshotTrack(song); $('trackSheetOverlay')?.classList.remove('active');
  ensurePlaylistPicker(); $('playlistPickerTitle').textContent = 'Add to playlist'; $('playlistPickerDescription').textContent = 'Choose a collection.'; showPicker();
}
function openRelinkPicker(id: string,key: string): void {
  pendingTrackRef = null; pendingRelink = {playlistId:id,ref:key};
  ensurePlaylistPicker(); $('playlistPickerTitle').textContent = 'Relink unavailable track'; $('playlistPickerDescription').textContent = 'Choose its replacement from your library.';
  (ensurePlaylistPicker().querySelector('.playlist-picker-search') as HTMLInputElement).value = '';
  showPicker();
}
async function relinkTrack(id: string): Promise<void> {
  const song = findSongById(id), target = pendingRelink;
  if (!song || !target) return;
  const result = await mutatePlaylists((playlists) => {
    const playlist = playlists.find((item) => item.id === target.playlistId), ref = snapshotTrack(song);
    const position = playlist?.tracks.findIndex((track) => track.ref === target.ref) ?? -1;
    if (!playlist || position < 0) throw new PlaylistDataError('That track was removed in another tab.');
    if (playlist.tracks.some((track,index) => index !== position && track.ref === ref.ref)) throw new PlaylistDataError('That replacement is already in this playlist.');
    playlist.tracks[position] = ref; playlist.updatedAt = Date.now();
  });
  if (result.ok) { closePlaylistPicker(); toast('Track relinked.', 'circle-check'); }
}
async function addPendingTrack(id: string): Promise<void> {
  const ref = pendingTrackRef;
  if (!ref) return;
  const result = await mutatePlaylists((playlists) => {
    const playlist = playlists.find((item) => item.id === id);
    if (!playlist) throw new PlaylistDataError('That playlist was deleted in another tab.');
    if (playlist.tracks.some((track) => track.ref === ref.ref)) throw new PlaylistDataError('That track is already in this playlist.');
    if (playlist.tracks.length >= MAX_TRACKS_PER_PLAYLIST) throw new PlaylistDataError('This playlist has reached its track limit.');
    playlist.tracks.push(ref); playlist.updatedAt = Date.now(); return playlist.title;
  });
  if (result.ok) { closePlaylistPicker(); toast(`Added to “${result.value}”`, 'circle-check'); }
}
export function closePlaylistPicker(clear = true): void {
  $('playlistPicker')?.classList.remove('active'); $('playlistPicker')?.setAttribute('aria-hidden','true'); document.body.classList.remove('modal-open');
  if (clear) { pendingTrackRef = null; pendingRelink = null; }
}

function safeFilename(value: string): string {
  return `${value.normalize('NFKD').replace(/[^a-zA-Z0-9 _-]/g,'').trim().replace(/\s+/g,'-').toLowerCase() || 'aura-playlist'}.aura-playlist.json`;
}
function downloadPlaylistFile(playlist: Playlist): void {
  const url = URL.createObjectURL(new Blob([encodePlaylistFile(playlist,state.songs)],{type:'application/json'}));
  const link = document.createElement('a'); link.href = url; link.download = safeFilename(playlist.title); link.click();
  window.setTimeout(() => URL.revokeObjectURL(url),1000);
  toast('Playlist exported. Import this file in Aura on another device; local audio files are not included.', 'circle-check');
}
function smartAsPlaylist(smart: SmartPlaylist): Playlist {
  const now = Date.now();
  return {schemaVersion:2,id:smart.id,title:smart.title,description:smart.description,createdAt:now,updatedAt:now,tracks:smart.songs.map((song) => snapshotTrack(song))};
}
async function sharePlaylistFile(playlist: Playlist): Promise<void> {
  const file = new File([encodePlaylistFile(playlist,state.songs)],safeFilename(playlist.title),{type:'application/json'});
  try {
    if (navigator.share && navigator.canShare?.({files:[file]})) { await navigator.share({title:playlist.title,text:`Import this file in Aura Music to restore “${playlist.title}”.`,files:[file]}); return; }
  } catch (error) { if ((error as Error)?.name === 'AbortError') return; }
  downloadPlaylistFile(playlist);
}
export async function playlistPageShare(): Promise<void> {
  const saved = loadPlaylists().find((item) => item.id === currentPlaylistId);
  if (saved) return sharePlaylistFile(saved);
  const smart = findSmartPlaylist(currentPlaylistId || '');
  if (smart && smart.songs.length) return sharePlaylistFile(smartAsPlaylist(smart));
}
export function playlistPageMore(): void { void playlistPageShare(); }
export function importPlaylistFile(): void {
  const input = document.createElement('input'); input.type = 'file'; input.accept = '.json,.txt,.csv,.tsv,application/json,text/plain,text/csv';
  input.onchange = async () => {
    const file = input.files?.[0]; if (!file) return;
    try {
      if (file.size > MAX_IMPORT_BYTES) throw new PlaylistDataError('That playlist file is too large.');
      const content = await file.text();
      if (!content.trim().startsWith('{')) { await importTextPlaylist(content,file); return; }
      setImportProgress('Reading playlist file…');
      await nextFrame();
      const imported = decodePlaylistFile(content,state.songs);
      let available = playlistEntries(imported).filter((entry) => entry.song).length;
      let missing = imported.tracks.length - available;
      /* Tracks that are not on this device are looked up on YouTube, so the
         imported playlist plays here too and the found songs join the library. */
      if (missing) {
        const lookups = imported.tracks.filter((ref) => !resolveTrackSnapshot(ref, state.songs)).slice(0, MAX_YOUTUBE_LOOKUPS);
        setImportProgress(`Searching YouTube for ${lookups.length} song${lookups.length === 1 ? '' : 's'}…`, available, imported.tracks.length);
        await nextFrame();
        const replacements = new Map<string, any>();
        const added: any[] = [];
        for (let index = 0; index < lookups.length; index += YOUTUBE_LOOKUP_BATCH) {
          const batch = lookups.slice(index, index + YOUTUBE_LOOKUP_BATCH);
          const found = await Promise.all(batch.map((ref) => findYouTubeSong(ref.title, ref.artist)));
          found.forEach((song, at) => {
            if (!song) return;
            replacements.set(batch[at].ref, song);
            if (!state.songs.includes(song) && !added.some((item) => item.id === song.id)) added.push(song);
          });
          setImportProgress('Searching YouTube…', Math.min(index + YOUTUBE_LOOKUP_BATCH, lookups.length) + available, imported.tracks.length);
        }
        if (replacements.size) {
          imported.tracks = imported.tracks.map((ref) => {
            const song = replacements.get(ref.ref);
            return song ? snapshotTrack(song, ref.legacyKey) : ref;
          });
        }
        if (added.length) {
          state.addedSongs = [...state.addedSongs, ...added];
          persistAddedSongs();
          rebuildSongs();
        }
        available = playlistEntries(imported).filter((entry) => entry.song).length;
        missing = imported.tracks.length - available;
      }
      hideImportProgress();
      const jsonMessage = `${imported.tracks.length} tracks; ${available} available${missing ? `; ${missing} will stay as unavailable until you restore or relink them` : ''}. Audio files are not included.`;
      if (!await confirmDialog({ title: `Import “${imported.title}”?`, message: jsonMessage, confirmLabel: 'Import' })) return;
      imported.id = playlistId(); imported.createdAt = imported.updatedAt = Date.now();
      const result = await mutatePlaylists((playlists) => {
        if (playlists.length >= MAX_PLAYLISTS) throw new PlaylistDataError('Export or delete a playlist before importing another.');
        playlists.unshift(imported); return imported.id;
      });
      if (result.ok) { toast(`Imported “${imported.title}”`, 'circle-check'); openPlaylistPage(result.value); }
    } catch (error) { hideImportProgress(); toast(error instanceof PlaylistDataError ? error.message : 'This is not a valid Aura playlist file.', 'triangle-exclamation'); }
  };
  input.click();
}

/* TXT and CSV files from other apps list song names only. Each row is matched
   against the library first; what is left is looked up on YouTube, so the
   imported playlist plays even when Aura does not own the track. */
const MAX_YOUTUBE_LOOKUPS = 40;
const YOUTUBE_LOOKUP_BATCH = 4;

/* A long import makes many lookups. The panel shows how far it has gone, so
   the page never looks frozen and the user can see that work is still going. */
let importProgressEl: HTMLElement | null = null;
let importBusy = false;
function ensureImportProgress(): HTMLElement {
  if (importProgressEl?.isConnected) return importProgressEl;
  const panel = document.createElement('div');
  panel.className = 'pl-import-progress';
  panel.setAttribute('role', 'status');
  panel.setAttribute('aria-live', 'polite');
  panel.innerHTML = `<div class="pl-import-progress-head"><i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i><span data-import-progress-text>Importing playlist…</span><b data-import-progress-count></b></div>
    <div class="pl-import-progress-track"><span data-import-progress-bar></span></div>`;
  document.body.appendChild(panel);
  importProgressEl = panel;
  return panel;
}
function setImportProgress(text: string, done = 0, total = 0): void {
  const panel = ensureImportProgress();
  panel.hidden = false;
  panel.querySelector('[data-import-progress-text]')!.textContent = text;
  panel.querySelector('[data-import-progress-count]')!.textContent = total ? `${done}/${total}` : '';
  const percent = total ? Math.round((done / total) * 100) : 0;
  (panel.querySelector('[data-import-progress-bar]') as HTMLElement).style.width = `${total ? percent : 100}%`;
  panel.setAttribute('aria-label', `${text} ${total ? `${done} of ${total}` : ''}`.trim());
}
function hideImportProgress(): void {
  importProgressEl?.remove();
  importProgressEl = null;
}
function nextFrame(): Promise<void> {
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}

function normalizedName(value: unknown): string {
  return String(value || '').toLowerCase()
    .replace(/\((?:feat|ft|with|from)[^)]*\)|\[[^\]]*\]/g,' ')
    .replace(/[^\p{L}\p{N}]+/gu,' ')
    .replace(/\s+/g,' ')
    .trim();
}
function trigrams(value: string): Set<string> {
  const text = ` ${normalizedName(value)} `;
  const grams = new Set<string>();
  for (let index = 0; index + 3 <= text.length; index += 1) grams.add(text.slice(index,index + 3));
  return grams;
}
/* Names differ in small ways between apps ("Vanaajaalam" / "Vaanaajaalam"),
   so title similarity compares three-letter pieces, not exact strings. */
function titleRelevance(left: string,right: string): number {
  const a = trigrams(left), b = trigrams(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  a.forEach((gram) => { if (b.has(gram)) shared += 1; });
  return shared / a.size;
}
function artistMatches(left: string,right: string): boolean {
  if (!left || !right) return false;
  return left === right || left.includes(right) || right.includes(left);
}
function scoreLibraryTrack(title: string,artist: string): { song: any; score: number } | null {
  const wantedTitle = normalizedName(title), wantedArtist = normalizedName(artist);
  if (!wantedTitle) return null;
  let best: any = null, bestScore = 0;
  for (const song of state.songs) {
    if (!trackAvailable(song)) continue;
    const songTitle = normalizedName(song.title);
    if (!songTitle) continue;
    let score = titleRelevance(wantedTitle,songTitle) * 100;
    if (songTitle === wantedTitle) score = 100;
    const songArtist = normalizedName(song.artist);
    if (artistMatches(songArtist,wantedArtist)) score += 25;
    else if (wantedArtist) score -= 15;
    if (score > bestScore) { bestScore = score; best = song; }
  }
  return bestScore >= 70 ? { song: best, score: bestScore } : null;
}
function findImportedMatch(track: ImportedTrack): any | null {
  const direct = scoreLibraryTrack(track.title,track.artist);
  /* A plain "A - B" line does not say which half is the song name, so both
     readings compete and the stronger library match wins. */
  if (!track.plain || !track.artist) return direct?.song ?? null;
  const swapped = scoreLibraryTrack(track.artist,track.title);
  if (swapped && (!direct || swapped.score > direct.score)) return swapped.song;
  return direct?.song ?? null;
}
async function findYouTubeSong(title: string,artist: string): Promise<any | null> {
  /* A line like "Ed Sheeran - Shape of You" does not say which half is the
     song, so both readings are scored and the closest video wins. */
  const orders: Array<[string,string]> = artist ? [[title,artist],[artist,title]] : [[title,'']];
  const query = [title,artist].filter(Boolean).join(' ').trim();
  if (query.length < 2) return null;
  let best: { videoId: string; title: string; artist: string; thumbnail: string; durationSeconds: number } | null = null;
  let bestScore = 0;
  for (const hit of await searchYouTube(query)) {
    if (!hit.videoId) continue;
    for (const [wantedTitle,other] of orders) {
      const relevance = titleRelevance(wantedTitle,hit.title);
      if (relevance < 0.4) continue;
      const otherMatch = !!other && (artistMatches(normalizedName(hit.artist),normalizedName(other)) || titleRelevance(other,hit.title) >= 0.6);
      const score = relevance + (otherMatch ? 0.25 : 0);
      if (score > bestScore) { bestScore = score; best = hit; }
    }
  }
  if (!best) return null;
  const existing = state.songs.find((song) => song.isYouTube && String(song.videoId) === best?.videoId);
  if (existing) return existing;
  return {
    id: `youtube-${best.videoId}`, title: best.title || title, artist: best.artist || artist || 'YouTube',
    img: best.thumbnail || '', videoId: best.videoId, url: '', isLocal: false, isHF: false, isYouTube: true,
    missing: false, favorite: false, duration: best.durationSeconds || 0,
  };
}
async function importTextPlaylist(content: string,file: File): Promise<void> {
  const parsed = parseImportedPlaylist(content,file.name.replace(/\.[^.]+$/,'').replace(/[_-]+/g,' '));
  if (!parsed.tracks.length) throw new PlaylistDataError('No song names were found in this file. Use one song per line, or a CSV with Title and Artist columns.');
  if (importBusy) throw new PlaylistDataError('An import is already running. Wait for it to finish.');
  importBusy = true;
  try {
    await runTextImport(parsed);
  } finally {
    importBusy = false;
    hideImportProgress();
  }
}
async function runTextImport(parsed: ImportedPlaylist): Promise<void> {
  const wanted = parsed.tracks.slice(0,MAX_TRACKS_PER_PLAYLIST);
  const refs: PlaylistTrackRef[] = [];
  const seen = new Set<string>();
  const pending: ImportedTrack[] = [];
  const keep = (song: any) => {
    const ref = snapshotTrack(song);
    if (!ref.ref || seen.has(ref.ref)) return;
    seen.add(ref.ref); refs.push(ref);
  };
  setImportProgress(`Reading “${parsed.title}”…`,0,wanted.length);
  await nextFrame();
  for (const track of wanted) {
    const match = findImportedMatch(track);
    if (match) keep(match); else pending.push(track);
  }
  const newSongs: any[] = [];
  let youTubeCount = 0;
  const lookups = pending.slice(0,MAX_YOUTUBE_LOOKUPS);
  const matchedInLibrary = wanted.length - pending.length;
  if (lookups.length) setImportProgress(`Searching YouTube for ${lookups.length} song${lookups.length === 1 ? '' : 's'}…`,matchedInLibrary,wanted.length);
  for (let index = 0; index < lookups.length; index += YOUTUBE_LOOKUP_BATCH) {
    const batch = lookups.slice(index,index + YOUTUBE_LOOKUP_BATCH);
    const found = await Promise.all(batch.map((track) => findYouTubeSong(track.title,track.artist)));
    for (const song of found) {
      if (!song) continue;
      if (!state.songs.includes(song) && !newSongs.includes(song)) newSongs.push(song);
      keep(song); youTubeCount += 1;
    }
    setImportProgress(`Searching YouTube…`,Math.min(index + YOUTUBE_LOOKUP_BATCH,lookups.length) + matchedInLibrary,wanted.length);
  }
  setImportProgress('Saving playlist…',wanted.length,wanted.length);
  const missing = wanted.length - refs.length;
  if (!refs.length) throw new PlaylistDataError('Aura could not find any of these songs in your library or on YouTube.');
  if (newSongs.length) {
    state.addedSongs = [...state.addedSongs,...newSongs];
    persistAddedSongs();
    rebuildSongs();
  }
  const summary = [`${refs.length} song${refs.length === 1 ? '' : 's'} ready`,youTubeCount ? `${youTubeCount} from YouTube` : '',missing ? `${missing} not found` : ''].filter(Boolean).join('; ');
  if (!await confirmDialog({ title: `Import “${parsed.title}”?`, message: `${summary}.`, confirmLabel: 'Import' })) return;
  const now = Date.now();
  const created: Playlist = {schemaVersion:2,id:playlistId(),title:parsed.title,description:'Imported from file',createdAt:now,updatedAt:now,tracks:refs};
  const result = await mutatePlaylists((playlists) => {
    if (playlists.length >= MAX_PLAYLISTS) throw new PlaylistDataError('Export or delete a playlist before importing another.');
    playlists.unshift(created); return created.id;
  });
  if (result.ok) { toast(`Imported “${created.title}” with ${refs.length} songs.`, 'circle-check'); openPlaylistPage(result.value); }
}

$('playlistModal')?.addEventListener('click',(event) => { if (event.target === event.currentTarget) closePlaylistModal(); });
let refreshFrame = 0;
function schedulePlaylistRefresh(): void {
  if (refreshFrame) return;
  refreshFrame = requestAnimationFrame(() => { refreshFrame = 0; renderAllPlaylistSurfaces(); });
}
window.addEventListener('storage',(event) => { if (event.key === PLAYLISTS_KEY || event.key === null) schedulePlaylistRefresh(); });
window.addEventListener('aura:library-changed',() => { schedulePlaylistRefresh(); void migratePlaylistReferences(); });
try { playlistChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('aura-playlists-v2') : null; if (playlistChannel) playlistChannel.onmessage = schedulePlaylistRefresh; } catch { playlistChannel = null; }
renderSidebarPlaylists();
void migratePlaylistReferences();
