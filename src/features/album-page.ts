import { DEFAULT_COVER } from '../core/catalog';
import { escapeHtml } from '../core/dom';
import { state } from '../core/state';
import { stableTrackRef, trackAvailable } from '../core/track-identity';
import { togglePlay } from './player';
import { playTrackSequence } from './queue';

export interface AlbumEntry {
  key: string;
  name: string;
  artist: string;
  cover: string;
  year: string;
  duration: number;
  songs: any[];
  /* "Album" by default; the Library Films grid reuses this entry as a film. */
  kind?: string;
}

function albumYear(album: AlbumEntry): number {
  const match = String(album.year || '').match(/(?:19|20)\d{2}/);
  return match ? Number(match[0]) : 0;
}

/* Newest release year first, albums with no year last. Ties keep the busiest
   album first and then go alphabetical, so a refresh never reshuffles the
   grid. Home's album rail and the Library album grid share this order. */
export function sortAlbumEntries(list: AlbumEntry[]): AlbumEntry[] {
  return [...list].sort((a, b) =>
    albumYear(b) - albumYear(a) ||
    b.songs.length - a.songs.length ||
    a.name.localeCompare(b.name));
}

interface AlbumPageOptions {
  prefix: string;
  onBack: () => void;
  backLabel?: string;
}

interface MountedPage { album: AlbumEntry; options: AlbumPageOptions }
const mountedPages = new WeakMap<HTMLElement, MountedPage>();

const playIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5v14l12-7z" fill="currentColor"/></svg>';
const pauseIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 5h4v14H6zm8 0h4v14h-4z" fill="currentColor"/></svg>';
const playingIcon = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9h4l5-4v14l-5-4H4z" fill="currentColor"/><path d="M16 8a6 6 0 0 1 0 8M19 5a10 10 0 0 1 0 14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
const shuffleIcon = '<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h3c5 0 7 12 13 12h2M3 18h3c2 0 3.5-2 5-4M14 8c1.5-1.3 3-2 5-2h2M18 3l3 3-3 3M18 15l3 3-3 3"/></svg>';

/* The catalogue sometimes stores one release under two album names, such as
   "DC" beside "DC (Original Motion Picture Soundtrack)". Those names describe
   the same soundtrack, so they share one album group. An original score is a
   different release and keeps its own group. Language tags stay in the base
   name, so a Telugu soundtrack never merges with its Tamil version. */
const ALBUM_EDITION_RE = /\s*[\(\[]\s*(?:original\s+motion\s+picture\s+soundtrack|original\s+soundtrack|motion\s+picture\s+soundtrack|soundtrack|ost|original\s+background\s+score|original\s+score|background\s+score|extended\s+version|deluxe\s+edition)\s*[\)\]]\s*/gi;

function normalizeAlbumText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

function albumGrouping(name: string): { key: string; rank: number } {
  const isScore = /\bscore\b/i.test(name) && !/soundtrack/i.test(name);
  const baseKey = normalizeAlbumText(name.replace(ALBUM_EDITION_RE, ' ')) || normalizeAlbumText(name);
  /* Prefer the full soundtrack wording over the bare or "OST" name when one
     release arrives under several spellings. */
  const rank = /original\s+motion\s+picture\s+soundtrack/i.test(name) ? 3
    : /original\s+soundtrack/i.test(name) ? 2
      : /\bost\b/i.test(name) ? 1 : 0;
  return { key: (isScore ? 'score:' : 'soundtrack:') + baseKey, rank };
}

/* Albums are grouped by edition-normalised album metadata, newest year first.
   Home's rail and the Library album grid both read this list, so a card means
   the same album everywhere. Songs without album metadata are not albums and
   stay out. */
export function getAlbumGroups(): AlbumEntry[] {
  const map = new Map<string, AlbumEntry>();
  const credits = new Map<string, Map<string, number>>();
  const variants = new Map<string, Map<string, { count: number; rank: number }>>();
  for (const song of state.songs || []) {
    const rawName = String(song.album || '').trim();
    if (!rawName) continue;
    const grouping = albumGrouping(rawName);
    const key = 'album:' + grouping.key;
    let album = map.get(key);
    if (!album) {
      album = { key, name: rawName, artist: '', cover: '', year: '', duration: 0, songs: [] };
      map.set(key, album);
      credits.set(key, new Map());
      variants.set(key, new Map());
    }
    album.songs.push(song);
    album.duration += Number(song.duration) || 0;
    if (!album.year && song.year) album.year = String(song.year);
    const artist = String(song.artist || '').trim();
    if (artist) {
      const counts = credits.get(key);
      counts.set(artist, (counts.get(artist) || 0) + 1);
    }
    const names = variants.get(key);
    const seen = names.get(rawName);
    if (seen) seen.count += 1;
    else names.set(rawName, { count: 1, rank: grouping.rank });
  }
  for (const album of map.values()) {
    const names = [...variants.get(album.key).entries()].sort((a, b) =>
      b[1].rank - a[1].rank || b[1].count - a[1].count || a[0].localeCompare(b[0]));
    album.name = names[0]?.[0] || album.name;
    const sample = album.songs.find(song => song.img && !song.img.includes('default') && !song.img.includes('data:image')) || album.songs[0];
    album.cover = sample?.img || '';
    const counts = credits.get(album.key);
    album.artist = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '';
  }
  return sortAlbumEntries([...map.values()]);
}

export function playAlbumCollection(album: AlbumEntry, shuffle = false, startId?: string): boolean {
  const songs = album.songs.filter(trackAvailable);
  if (!songs.length) return playTrackSequence([], { source: 'library' });
  const first = shuffle ? songs[Math.floor(Math.random() * songs.length)] : songs[0];
  return playTrackSequence(songs.map(song => song.id), {
    source: 'library', collectionId: album.key, label: album.name,
    startId: startId ?? first.id, shuffle,
  });
}

function songRows(album: AlbumEntry): string {
  return album.songs.map((song, index) => {
    const title = escapeHtml(song.title || 'Untitled');
    const name = escapeHtml(song.artist || album.artist || 'Unknown artist');
    const id = escapeHtml(song.id);
    return `<li class="artist-song-item album-song-item">
      <button type="button" class="artist-song-row album-song-row" data-album-track-id="${id}" data-track-ref="${escapeHtml(stableTrackRef(song))}" data-track-number="${index + 1}" data-track-label="${title} by ${name}" aria-label="Play ${title} by ${name}" ${trackAvailable(song) ? '' : 'disabled'}>
        <span class="artist-song-num" aria-hidden="true">${index + 1}</span>
        <span class="artist-song-info"><span class="artist-song-title">${title}</span><span class="artist-song-sub">${name}${song.missing ? ' (file unavailable)' : ''}</span></span>
        <span class="artist-song-play-btn" aria-hidden="true">${playIcon}</span>
      </button>
      <div class="artist-song-actions">
        <button type="button" class="artist-song-action${song.favorite ? ' active' : ''}" data-like-song-id="${id}" aria-label="${song.favorite ? 'Unlike' : 'Like'} ${title}" aria-pressed="${!!song.favorite}"><i class="fa-${song.favorite ? 'solid' : 'regular'} fa-heart" aria-hidden="true"></i></button>
        <button type="button" class="artist-song-action" data-song-menu="${id}" aria-label="More options for ${title}"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
      </div>
    </li>`;
  }).join('');
}

function metaLine(album: AlbumEntry): string {
  const count = album.songs.length;
  const parts = [album.kind || 'Album'];
  if (album.year) parts.push(album.year);
  parts.push(`${count} song${count === 1 ? '' : 's'}`);
  if (album.duration > 0) parts.push(`${Math.max(1, Math.round(album.duration / 60))} min`);
  return parts.join(' · ');
}

export function renderAlbumPage(root: HTMLElement, album: AlbumEntry, options: AlbumPageOptions): void {
  mountedPages.set(root, { album, options });
  root.classList.add('artist-detail-page', 'album-detail-page');
  root.setAttribute('aria-label', `${album.name}, album`);
  const prefix = options.prefix;
  const disabled = album.songs.some(trackAvailable) ? '' : 'disabled';
  const backLabel = options.backLabel || 'Back';
  root.innerHTML = `
    <button type="button" class="app-back-btn artist-detail-back-btn" data-album-back>
      <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 12H5M11 5l-7 7 7 7"/></svg><span>${escapeHtml(backLabel)}</span>
    </button>
    <section class="album-hero" aria-labelledby="${prefix}Name">
      <div class="album-hero-glow" aria-hidden="true"><img src="${escapeHtml(album.cover || DEFAULT_COVER)}" alt="" loading="lazy" decoding="async"></div>
      <div class="album-hero-art"><img src="${escapeHtml(album.cover || DEFAULT_COVER)}" alt="${escapeHtml(album.name)} album cover" loading="eager" decoding="async" fetchpriority="high"></div>
      <div class="album-hero-main">
        <h1 class="album-hero-name" id="${prefix}Name" tabindex="-1">${escapeHtml(album.name)}</h1>
        <p class="album-hero-artist">${escapeHtml(album.artist || 'Various artists')}</p>
        <p class="album-hero-meta">${escapeHtml(metaLine(album))}</p>
        <div class="album-hero-actions">
          <button type="button" class="artist-action-pill play-pill" id="${prefix}PlayAllBtn" data-album-play-all ${disabled}>${playIcon}<span>Play all</span></button>
          <button type="button" class="artist-action-pill shuffle-pill" id="${prefix}ShuffleBtn" data-album-shuffle ${disabled}>${shuffleIcon}<span>Shuffle</span></button>
        </div>
      </div>
    </section>
    <section class="album-songs-section" aria-labelledby="${prefix}SongsTitle">
      <div class="album-songs-head">
        <h2 class="album-songs-title" id="${prefix}SongsTitle">Tracks</h2>
        <span class="album-songs-count">${album.songs.length} song${album.songs.length === 1 ? '' : 's'}</span>
      </div>
      <ol class="artist-songs-list album-songs-list" id="${prefix}SongsList">${songRows(album)}</ol>
      ${album.songs.length ? '' : '<p class="artist-songs-empty">No songs from this album are available in your library.</p>'}
    </section>`;

  root.onclick = (event) => {
    const target = event.target as Element;
    if (target.closest('[data-album-back]')) return options.onBack();
    if (target.closest('[data-album-play-all]:not(:disabled)')) { playAlbumCollection(album); return; }
    if (target.closest('[data-album-shuffle]:not(:disabled)')) { playAlbumCollection(album, true); return; }
    const row = target.closest<HTMLButtonElement>('[data-album-track-id]:not(:disabled)');
    if (!row) return;
    const current = state.activeTrack;
    if (current && stableTrackRef(current) === row.dataset.trackRef &&
        state.playbackContext?.collectionId === album.key) togglePlay();
    else playAlbumCollection(album, false, row.dataset.albumTrackId);
  };

  refreshAlbumPagePlayback(root);
}

export function refreshAlbumPagePlayback(root: HTMLElement): void {
  const mount = mountedPages.get(root);
  if (!mount) return;
  const current = state.activeTrack;
  const currentRef = current ? stableTrackRef(current) : '';
  const ownContext = state.playbackContext?.collectionId === mount.album.key;
  root.querySelectorAll<HTMLButtonElement>('[data-album-track-id]').forEach((row) => {
    const selected = row.dataset.trackRef === currentRef;
    const playing = selected && state.isPlaying;
    row.classList.toggle('is-playing', playing);
    if (selected) row.setAttribute('aria-current', 'true'); else row.removeAttribute('aria-current');
    row.setAttribute('aria-label', `${playing && ownContext ? 'Pause' : 'Play'} ${row.dataset.trackLabel}`);
    const number = row.querySelector('.artist-song-num');
    const playButton = row.querySelector('.artist-song-play-btn');
    if (number) number.innerHTML = playing ? playingIcon : row.dataset.trackNumber;
    if (playButton) playButton.innerHTML = playing && ownContext ? pauseIcon : playIcon;
  });
}

window.addEventListener('aura:playback-changed', () => {
  document.querySelectorAll<HTMLElement>('.album-detail-page').forEach(refreshAlbumPagePlayback);
});
