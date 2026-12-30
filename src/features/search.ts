import { stateHTML } from '../core/dom';
import { DEFAULT_COVER } from '../core/catalog';
import { getArtistGroups, searchAlbums, searchFilms, songItemHTML } from './library';
import { searchPlaylists } from './playlists';
import { goTab } from '../ui/nav';
import { $, state } from '../core/state';

/* Search is intentionally library-only. Music acquisition belongs to the
   Discord submission pipeline; Aura Music is the place where the finished
   library is browsed and played.

   There is no Search tab any more: the field sits at the top of Home and the
   results open directly underneath it. One entry point on every screen size,
   and nothing is rendered until somebody actually asks to search — the home
   feed is never rebuilt to serve a query. */

export let searchCategory = 'all';

export const categoryLabels: Record<string, string> = {
  all: 'All tracks',
  favorites: 'Favorites',
  recent: 'Recently played',
  local: 'Local files',
};

/* Rows are revealed a page at a time. The old list rendered the entire
   library (493 rows, 493 artwork requests) the moment it opened; 30 rows fill
   a phone screen twice over for a fraction of the layout and decode work. */
const PAGE_SIZE = 30;

let currentResults: any[] = [];
let visibleCount = 0;
let renderedCount = 0;
/* A favourite toggle refreshes the panel without changing the query; keeping
   the page depth means the list does not jump back to 30 rows underneath the
   pointer. */
let lastQueryKey = '';

/* ---------- Artist matches ----------
   A query that names an artist in the library should surface the artist
   itself, not only the songs credited to them. Clicking the card opens the
   Home artist page. */
function renderArtistMatches(query: string): void {
  const host = $('searchArtistsList');
  if (!host) return;
  if (!query) { host.hidden = true; host.innerHTML = ''; return; }
  let artists = getArtistGroups()
    .filter((group: any) => String(group.name || '').toLocaleLowerCase().includes(query));
  /* A song title search should still surface the artist behind the match and
     their other tracks, so pull in the artists credited on the current results
     when the query itself does not name an artist. */
  if (!artists.length && currentResults.length) {
    const matchedArtists = new Set(currentResults.map((song: any) => String(song.artist || '').toLocaleLowerCase().trim()));
    artists = getArtistGroups().filter((group: any) => matchedArtists.has(String(group.name || '').toLocaleLowerCase().trim()));
  }
  const seenArtists = new Set<string>();
  artists = artists.filter((group: any) => {
    const key = String(group.key || group.name || '');
    if (seenArtists.has(key)) return false;
    seenArtists.add(key);
    return true;
  }).slice(0, 4);
  if (!artists.length) { host.hidden = true; host.innerHTML = ''; return; }
  host.hidden = false;
  host.innerHTML = artists.map((group: any) => `<button type="button" class="search-artist-result" data-search-artist="${escapeAttr(group.name)}" aria-label="Open artist ${escapeAttr(group.name)}">
    <img src="${escapeAttr(group.cover || DEFAULT_COVER)}" alt="" loading="lazy" decoding="async">
    <span class="search-artist-meta"><span class="search-artist-name">${escapeHtmlText(group.name)} <i class="fa-solid fa-circle-check" aria-hidden="true"></i></span><span class="search-artist-sub">Artist · ${group.songs.length} song${group.songs.length === 1 ? '' : 's'}</span></span>
    <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
  </button>`).join('');
}

/* ---------- Playlist matches ----------
   Searching "romantic playlist" should find the playlist that already holds
   those songs, not only the tracks. */
function renderPlaylistMatches(query: string): void {
  const host = $('searchPlaylistsList');
  if (!host) return;
  const hits = query.length >= 2 ? searchPlaylists(query, 4) : [];
  if (!hits.length) { host.hidden = true; host.innerHTML = ''; return; }
  host.hidden = false;
  host.innerHTML = hits.map((hit) => `<button type="button" class="search-artist-result search-playlist-result" data-search-playlist="${escapeAttr(hit.id)}" aria-label="Open playlist ${escapeAttr(hit.title)}">
    ${hit.cover ? `<img src="${escapeAttr(hit.cover)}" alt="" loading="lazy" decoding="async">` : '<span class="search-playlist-cover" aria-hidden="true"><i class="fa-solid fa-bars-staggered"></i></span>'}
    <span class="search-artist-meta"><span class="search-artist-name">${escapeHtmlText(hit.title)}</span><span class="search-artist-sub">Playlist · ${escapeHtmlText(hit.subtitle)}</span></span>
    <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
  </button>`).join('');
}

/* ---------- Album and film matches ----------
   Searching a movie or album name also finds that collection, in the same
   card style as playlist results. */
function renderCollectionMatches(hostId: string, hits: Array<{ name: string; subtitle: string; cover: string }>, attr: string, kind: string): void {
  const host = $(hostId);
  if (!host) return;
  if (!hits.length) { host.hidden = true; host.innerHTML = ''; return; }
  host.hidden = false;
  host.innerHTML = hits.map((hit) => `<button type="button" class="search-artist-result search-playlist-result" data-${attr}="${escapeAttr(hit.name)}" aria-label="Open ${kind} ${escapeAttr(hit.name)}">
    ${hit.cover ? `<img src="${escapeAttr(hit.cover)}" alt="" loading="lazy" decoding="async">` : `<span class="search-playlist-cover" aria-hidden="true"><i class="fa-solid ${kind === 'film' ? 'fa-film' : 'fa-compact-disc'}"></i></span>`}
    <span class="search-artist-meta"><span class="search-artist-name">${escapeHtmlText(hit.name)}</span><span class="search-artist-sub">${escapeHtmlText(hit.subtitle)}</span></span>
    <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
  </button>`).join('');
}
function renderAlbumMatches(query: string): void {
  renderCollectionMatches('searchAlbumsList', query.length >= 2 ? searchAlbums(query, 4) : [], 'search-album', 'album');
}
function renderFilmMatches(query: string): void {
  renderCollectionMatches('searchFilmsList', query.length >= 2 ? searchFilms(query, 4) : [], 'search-film', 'film');
}

function escapeHtmlText(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character] as string));
}
const escapeAttr = escapeHtmlText;

/* ---------- Web fallback ----------
   When nothing in the library matches, the query is sent to YouTube through
   the `/api/ytsearch` Pages Function (Piped proxy with cache). On the dev
   server, where `/api` is not mounted, the same Piped endpoint is called
   directly. Results carry title, artist, artwork and duration; clicking one
   plays the video inside the Aura player and returns to the library when the
   video ends. */
export interface WebResult {
  videoId: string;
  title: string;
  artist: string;
  duration: string;
  durationSeconds: number;
  thumbnail: string;
}

type WebState = 'idle' | 'loading' | 'done' | 'error';
let webResults: WebResult[] = [];
let webState: WebState = 'idle';
let webToken = 0;
let webTimer = 0;
let lastWebQuery = '';
let webPendingQuery = '';

function formatSeconds(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const minutes = Math.floor(total / 60), rest = total % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/* YouTube search also returns trailers, vlogs and clips. Only titles that
   read like songs are kept, so the web results show songs only. */
const NON_SONG_TITLE = /\b(full movie|full film|movie trailer|trailer|teaser|vlog|podcast|interview|reaction|behind the scenes|making of|web series|episode|comedy|prank|review|unboxing|gameplay|walkthrough|highlights|news|debate|speech|status video|shorts|recap|explained|tutorial|how to|jukebox|video jukebox|audio jukebox|best scene|movie scene|climax scene|emotional scene)\b/i;
export function looksLikeSong(result: WebResult): boolean {
  if (NON_SONG_TITLE.test(result.title)) return false;
  const channel = String(result.artist || '').toLowerCase();
  if (/- topic$/.test(channel) || /vevo$/.test(channel)) return true;
  if (result.durationSeconds > 0 && (result.durationSeconds < 25 || result.durationSeconds > 15 * 60)) return false;
  return true;
}

function normalizeWebItem(raw: any): WebResult | null {
  if (!raw || typeof raw !== 'object' || raw.isShort) return null;
  const urlMatch = /[?&]v=([A-Za-z0-9_-]{11})/.exec(String(raw.url || ''));
  const videoId = String(raw.videoId || urlMatch?.[1] || '').slice(0, 11);
  if (!/^[A-Za-z0-9_-]{11}$/.test(videoId)) return null;
  const title = String(raw.title || 'YouTube video').trim();
  const artist = String(raw.artist || raw.uploaderName || raw.channel || 'YouTube').replace(/\s*-\s*Topic$/i, '').trim() || 'YouTube';
  let durationSeconds = Number(raw.durationSeconds ?? raw.duration);
  if (!Number.isFinite(durationSeconds) || durationSeconds < 0) durationSeconds = 0;
  const duration = typeof raw.duration === 'string' && raw.duration.includes(':') ? raw.duration : (durationSeconds ? formatSeconds(durationSeconds) : '');
  const thumbnail = String(raw.thumbnail || `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`);
  return { videoId, title, artist, duration, durationSeconds, thumbnail };
}

/* With an empty library there are no songs to list, so YouTube results move
   to the top of the search panel. With songs they stay below the list. */
function positionWebSearchSection(): void {
  const panel = $('homeSearchResults');
  const web = $('webSearchSection');
  if (!panel || !web) return;
  const input = $('searchTabInput') as HTMLInputElement | null;
  const noMatches = Boolean(normalized(input?.value)) && currentResults.length === 0;
  /* No library match: the YouTube results take the top of the panel instead
     of a "no matches" notice. Playlist matches stay above them, because a
     playlist is usually what the listener wanted. */
  if (!state.songs.length || noMatches) {
    const playlists = $('searchPlaylistsList');
    if (playlists && playlists.parentElement === panel) {
      if (web.previousElementSibling !== playlists) playlists.after(web);
      return;
    }
    if (panel.firstElementChild !== web) panel.insertBefore(web, panel.firstElementChild);
    return;
  }
  const more = $('searchMoreBtn');
  if (more) {
    if (web.previousElementSibling !== more || web.parentElement !== panel) more.after(web);
  } else if (panel.lastElementChild !== web) {
    panel.appendChild(web);
  }
}

function renderWebResults(): void {
  const section = $('webSearchSection');
  if (!section) return;
  section.hidden = webState === 'idle' && !webResults.length;
  positionWebSearchSection();
  const label = $('webSearchLabel'), status = $('webSearchStatus'), list = $('webResultsList');
  if (!label || !status || !list) return;
  if (webState === 'loading') {
    label.textContent = 'Searching YouTube…';
    status.textContent = `Looking for “${webPendingQuery}” on the web`;
    list.innerHTML = '<div class="web-search-loading" aria-hidden="true"><div class="skeleton-block skeleton-cover"></div><div class="skeleton-lines"><div class="skeleton-block skeleton-line"></div><div class="skeleton-block skeleton-line short"></div></div></div>';
    return;
  }
  if (webState === 'error') {
    label.textContent = 'Web search unavailable';
    status.textContent = 'YouTube could not be reached right now. Try again in a moment.';
    list.innerHTML = '';
    return;
  }
  if (webState === 'done') {
    label.textContent = `From YouTube · ${webResults.length} result${webResults.length === 1 ? '' : 's'}`;
    status.textContent = webResults.length ? 'Songs only. Plays from YouTube.' : 'No song results found for this search.';
    list.innerHTML = webResults.map((result) => `<div class="song-item web-result-item">
      <button type="button" class="song-info" data-web-video-id="${escapeAttr(result.videoId)}" aria-label="Play ${escapeAttr(result.title)} on YouTube">
        <img src="${escapeAttr(result.thumbnail)}" alt="" loading="lazy" decoding="async">
        <span class="song-meta"><span class="song-title">${escapeHtmlText(result.title)}</span><span class="song-artist">${escapeHtmlText(result.artist)}${result.duration ? ' · ' + escapeHtmlText(result.duration) : ''}</span></span>
      </button>
      <span class="web-result-badge">YouTube</span>
    </div>`).join('');
    return;
  }
  list.innerHTML = '';
}

function clearWebSearch(): void {
  window.clearTimeout(webTimer);
  webToken += 1;
  webResults = [];
  webState = 'idle';
  lastWebQuery = '';
  webPendingQuery = '';
  renderWebResults();
}

async function fetchWebResults(query: string, signal?: AbortSignal): Promise<WebResult[]> {
  const endpoints = [
    `/api/ytsearch?q=${encodeURIComponent(query)}`,
    `https://api.piped.private.coffee/search?q=${encodeURIComponent(query)}&filter=videos`,
  ];
  let lastError: unknown = null;
  for (const url of endpoints) {
    try {
      const response = await fetch(url, { headers: { Accept: 'application/json' }, signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const type = response.headers.get('content-type') || '';
      if (!type.includes('json')) throw new Error('Unexpected response');
      const data = await response.json();
      const items = Array.isArray(data?.results) ? data.results : Array.isArray(data?.items) ? data.items : [];
      const mapped = items.map(normalizeWebItem).filter(Boolean) as WebResult[];
      if (mapped.length) return mapped;
    } catch (error) {
      if (signal?.aborted) throw error;
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return [];
}

/* Other features (playlist import) need the same YouTube lookup without the
   search panel state. Failures return an empty list. */
export async function searchYouTube(query: string): Promise<WebResult[]> {
  const text = String(query || '').trim();
  if (text.length < 2) return [];
  try { return (await fetchWebResults(text)).filter(looksLikeSong); } catch { return []; }
}

async function runWebSearch(query: string, token: number, signal?: AbortSignal): Promise<void> {
  try {
    const results = await fetchWebResults(query, signal);
    if (token !== webToken) return;
    webResults = results.filter(looksLikeSong);
    webState = 'done';
    renderWebResults();
  } catch {
    if (token !== webToken) return;
    webState = 'error';
    renderWebResults();
  }
}

function scheduleWebSearch(query: string): void {
  if (query.length < 2) { clearWebSearch(); return; }
  if (query === lastWebQuery && (webState === 'loading' || webState === 'done')) return;
  window.clearTimeout(webTimer);
  lastWebQuery = query;
  webPendingQuery = query;
  webToken += 1;
  const token = webToken;
  webState = 'loading';
  webResults = [];
  renderWebResults();
  webTimer = window.setTimeout(() => {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const abortTimer = controller ? window.setTimeout(() => controller.abort(), 9000) : 0;
    void runWebSearch(query, token, controller?.signal).finally(() => { if (abortTimer) window.clearTimeout(abortTimer); });
  }, 450);
}

export function songsForCategory(): any[] {
  if (searchCategory === 'favorites') return state.songs.filter((song: any) => song.favorite);
  if (searchCategory === 'local') return state.songs.filter((song: any) => song.isLocal);
  if (searchCategory === 'recent') {
    return state.recentlyPlayed
      .map((recent: any) => state.songs.find((song: any) => String(song.id) === String(recent.id)))
      .filter(Boolean);
  }
  return state.songs;
}

function normalized(value: unknown): string {
  return String(value || '').toLocaleLowerCase().trim();
}

/* Filtering used to rebuild five lowercased strings per song on every
   keystroke. Each song's searchable text is cached and only rebuilt when one
   of its fields actually changes, so later keystrokes are a substring test
   per track with no allocation. */
const hayCache = new WeakMap<object, { fields: unknown[]; text: string }>();
function haystack(song: any): string {
  const fields = [song.title, song.artist, song.album, song.film, song.genre];
  const cached = hayCache.get(song);
  if (cached && cached.fields.every((value, index) => value === fields[index])) return cached.text;
  const text = fields.map(normalized).join('\u0000');
  hayCache.set(song, { fields, text });
  return text;
}

export function isSearchOpen(): boolean {
  return !!$('tabHome')?.classList.contains('search-open');
}

function syncSearchChrome(): void {
  const input = $('searchTabInput') as HTMLInputElement | null;
  const hasText = Boolean(input?.value);
  $('searchBarWrap')?.classList.toggle('has-text', hasText);
  const clear = $('searchClearBtn');
  if (clear) clear.setAttribute('aria-label', hasText ? 'Clear search' : 'Close search');
}

function syncCategoryChrome(): void {
  const query = normalized(($('searchTabInput') as HTMLInputElement | null)?.value);
  $('homeSearchResults')?.classList.toggle('searching', Boolean(query));
  $('browseGrid')?.querySelectorAll<HTMLElement>('.browse-tile').forEach((tile) => {
    tile.classList.toggle('active', !query && tile.dataset.filter === searchCategory);
  });
  const importButton = $('importLocalAudioBtn');
  if (importButton) importButton.hidden = Boolean(query) || searchCategory !== 'local';
}

function updateMoreButton(): void {
  const more = $('searchMoreBtn') as HTMLButtonElement | null;
  if (!more) return;
  const remaining = currentResults.length - renderedCount;
  more.hidden = remaining <= 0;
  if (remaining > 0) more.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining} left)`;
}

function renderResults(): void {
  const host = $('searchResultsList');
  if (!host) return;
  if (!currentResults.length) {
    const emptyLibrary = !state.songs.length;
    const typing = Boolean(normalized(($('searchTabInput') as HTMLInputElement | null)?.value));
    if (emptyLibrary) {
      /* No library yet: no "no matches" notice. Searching opens YouTube
         results at the top; an empty query invites a YouTube search. */
      host.innerHTML = typing
        ? ''
        : stateHTML('noresults', 'Search YouTube', 'Type a song or artist name to find videos on YouTube.');
    } else if (typing) {
      /* The YouTube results above stand in for the empty list. */
      host.innerHTML = '';
    } else if (state.catalogLoading) {
      host.innerHTML = stateHTML('noresults', 'Still loading your library…', 'Results appear as soon as the catalogue finishes loading.');
    } else {
      host.innerHTML = '';
    }
    renderedCount = 0;
    updateMoreButton();
    return;
  }
  const next = currentResults.slice(renderedCount, visibleCount);
  if (next.length) {
    const html = next.map((song: any) => songItemHTML(song)).join('');
    if (renderedCount === 0) host.innerHTML = html;
    else host.insertAdjacentHTML('beforeend', html);
    renderedCount += next.length;
  }
  updateMoreButton();
}

/* Renders the current query/category into the panel under the search bar. */
export function applySearch(): void {
  if (!isSearchOpen()) return;
  const input = $('searchTabInput') as HTMLInputElement | null;
  if (!input) return;

  const query = normalized(input.value);
  const source = query ? state.songs : songsForCategory();
  let results = query ? source.filter((song: any) => haystack(song).includes(query)) : source;
  /* A single matching song should still bring along the artist's other tracks,
     so the listener sees related songs instead of one lone result. */
  if (query && results.length > 0 && results.length <= 20) {
    const matchedArtists = new Set(results.map((song: any) => normalized(song.artist)).filter(Boolean));
    const existing = new Set(results.map((song: any) => String(song.id)));
    const related = state.songs.filter((song: any) =>
      matchedArtists.has(normalized(song.artist)) && !existing.has(String(song.id)));
    if (related.length) results = results.concat(related.slice(0, 12));
  }
  currentResults = results;
  const queryKey = `${searchCategory}\u0000${query}`;
  const keepCount = queryKey === lastQueryKey ? Math.min(visibleCount, currentResults.length) : 0;
  lastQueryKey = queryKey;
  visibleCount = Math.max(Math.min(PAGE_SIZE, currentResults.length), keepCount);
  renderedCount = 0;

  const libraryEmpty = !state.songs.length;
  const label = $('searchResultsLabel');
  if (label) {
    label.textContent = query
      ? `${currentResults.length} result${currentResults.length === 1 ? '' : 's'}`
      : categoryLabels[searchCategory];
  }
  const resultsHead = label?.parentElement;
  if (resultsHead) resultsHead.hidden = (libraryEmpty || currentResults.length === 0) && Boolean(query);
  const browse = $('browseGrid');
  if (browse) browse.hidden = libraryEmpty && Boolean(query);

  syncSearchChrome();
  syncCategoryChrome();
  renderResults();
  renderArtistMatches(query);
  renderAlbumMatches(query);
  renderFilmMatches(query);
  renderPlaylistMatches(query);
  if (query.length >= 2 && currentResults.length === 0) scheduleWebSearch(query);
  else clearWebSearch();
  positionWebSearchSection();
}

/* Kept under its old name: other modules call it after a change that can
   affect the visible results (favourite toggled, local files imported). */
export function filterSearchTab(): void {
  applySearch();
}

export function refreshSearchIfOpen(): void {
  if (isSearchOpen()) applySearch();
}

function setSearchOpen(open: boolean): void {
  $('tabHome')?.classList.toggle('search-open', open);
  const panel = $('homeSearchResults');
  if (panel) panel.hidden = !open;
  syncSearchChrome();
}

/* Opens the Home search panel. `focus` is false for category landings, where
   popping the phone keyboard over the list would be unhelpful. */
export function openSearch(focus = true): void {
  const home = $('tabHome');
  if (!home) return;
  if (!home.classList.contains('active')) goTab('tabHome', true);
  setSearchOpen(true);
  const input = $('searchTabInput') as HTMLInputElement | null;
  if (input && focus) {
    input.focus({ preventScroll: true });
    input.select();
  }
  applySearch();
  if (focus) input?.scrollIntoView({ block: 'nearest' });
}

export function closeSearch(clear = true): void {
  setSearchOpen(false);
  if (clear) {
    const input = $('searchTabInput') as HTMLInputElement | null;
    if (input) input.value = '';
    searchCategory = 'all';
    currentResults = [];
    visibleCount = 0;
    renderedCount = 0;
    $('searchResultsList')?.replaceChildren();
    renderArtistMatches('');
    renderAlbumMatches('');
    renderFilmMatches('');
    renderPlaylistMatches('');
    clearWebSearch();
    syncCategoryChrome();
  }
  syncSearchChrome();
}

export function goToSearchCategory(category: string): void {
  searchCategory = categoryLabels[category] ? category : 'all';
  const input = $('searchTabInput') as HTMLInputElement | null;
  if (input) input.value = '';
  openSearch(false);
}

/* Kept for old inline markup in cached clients. It now searches only Aura. */
export function runSearchChip(button: HTMLElement): void {
  const input = $('searchTabInput') as HTMLInputElement | null;
  if (!input) return;
  input.value = button.textContent?.trim() || '';
  searchCategory = 'all';
  openSearch();
}

const searchInput = $('searchTabInput') as HTMLInputElement | null;
const clearButton = $('searchClearBtn') as HTMLButtonElement | null;

/* Coalesce keystrokes so a fast typist pays for the last one only. Enter,
   the clear button and category picks still apply immediately. */
let searchTypingTimer = 0;
function applySoon(): void {
  window.clearTimeout(searchTypingTimer);
  searchTypingTimer = window.setTimeout(applySearch, 70);
}

searchInput?.addEventListener('focus', () => {
  if (isSearchOpen()) return;
  setSearchOpen(true);
  applySearch();
});

searchInput?.addEventListener('input', () => {
  if (!isSearchOpen()) setSearchOpen(true);
  syncSearchChrome();
  syncCategoryChrome();
  applySoon();
});

searchInput?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    window.clearTimeout(searchTypingTimer);
    applySearch();
  } else if (event.key === 'Escape') {
    window.clearTimeout(searchTypingTimer);
    closeSearch(true);
    searchInput?.blur();
  }
});

if (clearButton) {
  clearButton.onclick = () => {
    if (!searchInput) return;
    window.clearTimeout(searchTypingTimer);
    /* An empty field means the X closes the panel and restores the feed. */
    if (!searchInput.value && searchCategory === 'all') {
      closeSearch(true);
      searchInput.blur();
      return;
    }
    searchInput.value = '';
    searchCategory = 'all';
    applySearch();
    searchInput.focus({ preventScroll: true });
  };
}

$('searchMoreBtn')?.addEventListener('click', () => {
  visibleCount = Math.min(currentResults.length, visibleCount + PAGE_SIZE);
  renderResults();
});

/* Artist card in the search panel: close search and open the artist page. */
$('searchAlbumsList')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-search-album]');
  if (!button) return;
  const name = button.dataset.searchAlbum || '';
  if (!name) return;
  closeSearch(true);
  (globalThis as any).openAlbumDetail?.(name);
});

$('searchFilmsList')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-search-film]');
  if (!button) return;
  const name = button.dataset.searchFilm || '';
  if (!name) return;
  closeSearch(true);
  (globalThis as any).openFilmDetail?.(name);
});

$('searchPlaylistsList')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-search-playlist]');
  if (!button) return;
  const id = button.dataset.searchPlaylist || '';
  if (!id) return;
  closeSearch(true);
  (globalThis as any).openPlaylistPage?.(id);
});

$('searchArtistsList')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-search-artist]');
  if (!button) return;
  const name = button.dataset.searchArtist || '';
  if (!name) return;
  closeSearch(true);
  (globalThis as any).openArtistDetail?.(name);
});

/* YouTube result: hand the normalized track to the player. */
$('webResultsList')?.addEventListener('click', (event) => {
  const button = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-web-video-id]');
  if (!button) return;
  const result = webResults.find((item) => item.videoId === button.dataset.webVideoId);
  if (!result) return;
  closeSearch(true);
  (globalThis as any).playWebResult?.({
    id: `youtube-${result.videoId}`, videoId: result.videoId, title: result.title, artist: result.artist,
    img: result.thumbnail, thumbnail: result.thumbnail, duration: result.durationSeconds || 0,
    url: '', favorite: false, isLocal: false, missing: false, isYouTube: true, isWebResult: true,
  });
});

$('browseGrid')?.querySelectorAll<HTMLElement>('.browse-tile').forEach((tile) => {
  tile.onclick = () => {
    const filter = tile.dataset.filter || 'all';
    searchCategory = categoryLabels[filter] ? filter : 'all';
    if (searchInput) searchInput.value = '';
    if (!isSearchOpen()) setSearchOpen(true);
    applySearch();
  };
});

syncSearchChrome();

(window as any).searchLikedSong = (id: string): void => {
  const song = state.songs.find((item: any) => String(item.id) === String(id));
  if (!song || !searchInput) return;
  searchCategory = 'all';
  searchInput.value = song.title || '';
  openSearch(false);
};

/* "/" focuses search from anywhere except while typing into a field. */
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) return;
  const target = event.target as HTMLElement | null;
  if (target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
  event.preventDefault();
  openSearch();
});


