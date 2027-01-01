import { artistMergeKey, confirmDialog, escapeHtml, stateHTML, toast } from '../core/dom';
import { knownArtistPhoto } from '../core/artist-photos';
import { artistKey, preferredArtistName } from '../core/artist-names';
import { DEFAULT_COVER, fetchHfCatalog, getArtistMeta, readArtistsCache } from '../core/catalog';
import { refreshFavoriteChrome, renderArtistSpotlight, renderAuraPicks, renderQuickAccess, quickPicksIds } from './home';
import { filterSongs, refreshTrackMetadata, resetFullPlayerArtToImage, stopAuraYouTube, updatePlayState } from './player';
import { preparePlaylistTrackEdit } from './playlists';
import { stableTrackRef, trackAvailable, type TrackSnapshot } from '../core/track-identity';
import { refreshSearchIfOpen } from './search';
import { goTab } from '../ui/nav';
import { $, getPlayCount, persistLikedHistory, rebuildSongs, recordPlayCount, savedLikeMap, setHfTracks, state, trackKey } from '../core/state';
import { playArtistCollection, refreshArtistPageFavorites, renderArtistPage } from './artist-page';
import { recordCloudPlay } from '../core/user-sync';
import { getAlbumGroups, renderAlbumPage, sortAlbumEntries, type AlbumEntry } from './album-page';
/* ===== 3006-3012 ===== */
    /* Library Count */
    /* Home sections rebuild a lot of markup; coalesce the many callers
       (add/remove/favourite/catalog refresh) into one paint per frame. */
    let homeSectionsRaf = 0;
    function scheduleHomeSections(){
      if(homeSectionsRaf) return;
      homeSectionsRaf = requestAnimationFrame(() => {
        homeSectionsRaf = 0;
        try{ renderArtistSpotlight(); renderQuickAccess(); }catch(e){}
      });
    }
    export function updateLibCount(){
      const _lc = $('libCount'); if(_lc) _lc.textContent = `${state.songs.length} track${state.songs.length!==1?'s':''} in your library`;
      scheduleHomeSections();
    }

/* ===== 3016-3037 ===== */
    export function addToRecent(song){
      if(song){
        recordPlayCount(song.id, trackKey(song));
        void recordCloudPlay(song);
      }
      state.recentlyPlayed = state.recentlyPlayed.filter(s => s.id !== song.id);
      state.recentlyPlayed.unshift({id:song.id,title:song.title,artist:song.artist,img:song.img});
      state.recentlyPlayed = state.recentlyPlayed.slice(0,10);
      try{ localStorage.setItem('recentlyPlayed', JSON.stringify(state.recentlyPlayed)); }catch(e){}
      schedulePlaybackHomeRefresh();
    }

    /* Starting a track used to rebuild every Home rail (recent cards, quick
       picks, featured artists, aura picks) synchronously on the play tap, which
       froze mid-range phones for a beat each time. Coalesce those paints into
       one frame, and only spend them when Home is actually the visible tab —
       otherwise remember the change and paint it on the next Home visit. */
    let playbackHomeRaf = 0;
    let playbackHomePending = false;

    function paintPlaybackHomeSections(){
      try{ renderRecent(); }catch(e){}
    }

    export function schedulePlaybackHomeRefresh(){
      playbackHomePending = true;
      if(playbackHomeRaf) return;
      playbackHomeRaf = requestAnimationFrame(()=>{
        playbackHomeRaf = 0;
        if(!playbackHomePending) return;
        if(!$('tabHome')?.classList.contains('active')) return;
        playbackHomePending = false;
        paintPlaybackHomeSections();
      });
    }

    export function flushPlaybackHomeRefresh(){
      if(!playbackHomePending) return;
      if(!$('tabHome')?.classList.contains('active')) return;
      if(playbackHomeRaf){ cancelAnimationFrame(playbackHomeRaf); playbackHomeRaf = 0; }
      playbackHomePending = false;
      paintPlaybackHomeSections();
    }

    export function renderRecent(){
      try{renderAuraPicks();}catch(e){}
      const sec = $('recentSection'), c = $('recentScroll');
      if(!state.recentlyPlayed.length){ sec.style.display='none'; return; }
      sec.style.display='block';
      const cards:string[] = [];
      state.recentlyPlayed.forEach(s=>{
        let idx = state.songs.findIndex(item=>item.id===s.id);
        if(idx===-1 && s.title) idx = state.songs.findIndex(item=>item.title===s.title && item.artist===s.artist);
        if(idx===-1) return;
        const song = state.songs[idx];
        // History is a saved snapshot. Artwork follows the current catalogue
        // even before the listener plays this song again.
        const image = song.img || s.img || DEFAULT_COVER;
        cards.push(`<div class="recent-card" role="button" tabindex="0" aria-label="Play ${escapeHtml(s.title||'track')}" data-play-song-id="${escapeHtml(song.id)}"><img src="${escapeHtml(image)}" alt="" loading="lazy" decoding="async"><p>${escapeHtml(s.title)}</p></div>`);
      });
      cards.push(`<button type="button" class="recent-card recent-card-more" data-open-search-category="recent" title="See all recently played" aria-label="See all recently played"><span class="recent-card-more-art" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span><p>See all</p><span class="recent-card-more-sub">${cards.length} recent</span></button>`);
      c.innerHTML=cards.join('');
      renderQuickAccess();
    }

/* ===== 3162-3473 ===== */
    /* Persist added tracks. Local file blobs live in IndexedDB, so we
       strip the (session-only) blob URL before saving to localStorage. */
    export function persistAddedSongs(list = state.addedSongs): boolean {
      try {
        const raw = localStorage.getItem('addedTracks');
        if (raw && !Array.isArray(JSON.parse(raw))) throw new Error('invalid stored library');
        const serializable = list.map((song) => {
          if (song.isLocal) { const {url,missing,...rest} = song; return rest; }
          return song;
        });
        localStorage.setItem('addedTracks',JSON.stringify(serializable));
        return true;
      } catch {
        toast('The local library could not be saved. Check browser storage before trying again.', 'triangle-exclamation');
        return false;
      }
    }

    /* IndexedDB storage for locally-uploaded state.audio files */
    export const hasIndexedDB = 'indexedDB' in window;
    export const LOCAL_DB_NAME = 'auraMusicDB', LOCAL_DB_STORE = 'audioFiles';
    export function openLocalDB(){
      return new Promise<any>((resolve, reject) => {
        const req = indexedDB.open(LOCAL_DB_NAME, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(LOCAL_DB_STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    export async function saveLocalBlob(id, blob){
      const db = await openLocalDB();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(LOCAL_DB_STORE, 'readwrite');
        tx.objectStore(LOCAL_DB_STORE).put(blob, id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }
    export async function getLocalBlob(id){
      const db = await openLocalDB();
      return new Promise<any>((resolve, reject) => {
        const tx = db.transaction(LOCAL_DB_STORE, 'readonly');
        const req = tx.objectStore(LOCAL_DB_STORE).get(id);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
    }
    export async function deleteLocalBlob(id){
      const db = await openLocalDB();
      return new Promise<void>((resolve, reject) => {
        const tx = db.transaction(LOCAL_DB_STORE, 'readwrite');
        tx.objectStore(LOCAL_DB_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    }

    /* Restore local file blobs from IndexedDB on load */
    export async function hydrateLocalTracks(){
      for (const song of state.addedSongs) {
        if (!song.isLocal) continue;
        try {
          const blob = hasIndexedDB ? await getLocalBlob(song.id) : null;
          if (blob instanceof Blob) { song.url = URL.createObjectURL(blob); song.missing = false; }
          else { song.url = ''; song.missing = true; }
        } catch { song.url = ''; song.missing = true; }
      }
      window.dispatchEvent(new CustomEvent('aura:library-changed'));
    }

    function localAudioPicker(onFiles: (files: File[]) => Promise<void>, multiple = false): void {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = 'audio/*,.mp3,.opus,.m4a,.aac,.ogg,.flac,.wav,.webm'; input.multiple = multiple;
      input.onchange = () => { void onFiles([...input.files]); };
      input.click();
    }
    async function storeLocalAudio(file: File, id: string | number, metadata?: TrackSnapshot): Promise<boolean> {
      if (!/\.(mp3|opus|m4a|aac|ogg|flac|wav|webm)$/i.test(file.name) && !file.type.startsWith('audio/')) {
        toast('Choose a browser-supported audio file.', 'triangle-exclamation'); return false;
      }
      if (file.size > 250 * 1024 * 1024) { toast('This audio file is larger than the 250 MB local-file limit.', 'triangle-exclamation'); return false; }
      const existing = state.addedSongs.find((song) => String(song.id) === String(id));
      const key = existing?.id ?? id;
      let previous: Blob | null = null;
      try {
        previous = await getLocalBlob(key) || null;
        await saveLocalBlob(key,file);
        const name = file.name.replace(/\.[^.]+$/,'');
        const parts = name.split(' - ');
        const url = URL.createObjectURL(file);
        const song = {...existing,id:key,title:metadata?.title || existing?.title || (parts.length > 1 ? parts.slice(1).join(' - ') : name),
          artist:metadata?.artist || existing?.artist || (parts.length > 1 ? parts[0] : 'Local audio'),
          img:metadata?.img || existing?.img || DEFAULT_COVER,duration:metadata?.duration || existing?.duration || 0,
          url,isLocal:true,isHf:false,isYouTube:false,missing:false,favorite:!!existing?.favorite};
        const next = state.addedSongs.filter((item) => String(item.id) !== String(key)); next.push(song);
        if (!persistAddedSongs(next)) {
          if (previous) await saveLocalBlob(key,previous); else await deleteLocalBlob(key);
          URL.revokeObjectURL(url); return false;
        }
        if (existing?.url?.startsWith('blob:') && state.activeTrack !== existing) URL.revokeObjectURL(existing.url);
        state.addedSongs = next; rebuildSongs(); updateLibCount();
        if ($('tabLibrary')?.classList.contains('active')) renderLibrary();
        refreshSearchIfOpen();
        return true;
      } catch { toast('This file could not be stored in this browser. Check device storage and try again.', 'triangle-exclamation'); return false; }
    }
    export function importLocalAudio(): void {
      localAudioPicker(async (files) => {
        let added = 0;
        for (const file of files) if (await storeLocalAudio(file,`local_${crypto.randomUUID()}`)) added += 1;
        if (added) { toast(`Added ${added} local audio file${added === 1 ? '' : 's'}.`, 'circle-check'); (globalThis as any).goToSearchCategory?.('local'); }
      },true);
    }
    export function restoreLocalFile(id: string, metadata?: TrackSnapshot): void {
      localAudioPicker(async (files) => {
        if (files[0] && await storeLocalAudio(files[0],id,metadata)) toast('Local file restored. Its playlist reference is unchanged.', 'circle-check');
      });
    }

    /* Edit track (title / artist / cover) */
    export let editingId = null, editPendingImg = null;

    export function openEditModal(e, id){
      if(e) e.stopPropagation();
      const song = state.addedSongs.find(s => s.id === id);
      if(!song) return;
      editingId = id;
      editPendingImg = song.img;
      $('editTitleInput').value = song.title;
      $('editArtistInput').value = song.artist;
      $('editImgUrlInput').value = song.img.startsWith('data:') ? '' : song.img;
      $('editCoverPreview').src = song.img;
      $('editTrackModal').classList.add('active');
    }

    export function closeEditModal(){
      $('editTrackModal').classList.remove('active');
      $('editCoverFileInput').value = '';
      editingId = null; editPendingImg = null;
    }

    $('editImgUrlInput').oninput = () => {
      const val = $('editImgUrlInput').value.trim();
      if(val){ editPendingImg = val; $('editCoverPreview').src = val; }
    };

    $('editCoverFileInput').onchange = (e) => {
      const file = e.target.files[0];
      if(!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        editPendingImg = reader.result;
        $('editCoverPreview').src = reader.result;
        $('editImgUrlInput').value = '';
      };
      reader.readAsDataURL(file);
    };

    export async function saveEditedTrack(){
      const song = state.addedSongs.find(s => String(s.id) === String(editingId));
      if(!song) return closeEditModal();
      const next = {...song,title:$('editTitleInput').value.trim() || song.title,artist:$('editArtistInput').value.trim() || song.artist,img:editPendingImg || song.img};
      if (!await preparePlaylistTrackEdit()) return;
      const list = state.addedSongs.map((item) => item === song ? next : item);
      if (!persistAddedSongs(list)) return;
      const wasSelected = state.activeTrack && String(state.activeTrack.id) === String(song.id);
      state.addedSongs = list; rebuildSongs();
      if (wasSelected) { state.activeTrack = next; refreshTrackMetadata(next); }
      filterSongs();
      if($('tabLibrary').classList.contains('active')) renderLibrary();
      refreshSearchIfOpen();
      renderRecent();
      toast('Track updated without changing playback or playlist identity.', 'circle-check');
      closeEditModal();
    }

    /* Delete track */
    export async function deleteTrack(e, id){
      e?.stopPropagation();
      const song = state.addedSongs.find((item) => String(item.id) === String(id));
      if (!song) return;
      if (!await confirmDialog({
        title: 'Remove track?',
        message: `Remove “${song.title}” from your library? Your playlists keep their copy.`,
        confirmLabel: 'Remove', cancelLabel: 'Cancel', danger: true,
      })) return;
      if (!await preparePlaylistTrackEdit()) return;
      const next = state.addedSongs.filter((item) => String(item.id) !== String(id));
      const recent = state.recentlyPlayed.filter((item) => String(item.id) !== String(id));
      let previousRecent: string | null;
      try {
        previousRecent = localStorage.getItem('recentlyPlayed');
        localStorage.setItem('recentlyPlayed',JSON.stringify(recent));
      } catch { toast('The library could not be changed because browser storage is unavailable.', 'triangle-exclamation'); return; }
      if (!persistAddedSongs(next)) {
        try { if (previousRecent === null) localStorage.removeItem('recentlyPlayed'); else localStorage.setItem('recentlyPlayed',previousRecent); } catch { /* metadata and audio are still intact */ }
        return;
      }
      const wasSelected = state.activeTrack && String(state.activeTrack.id) === String(id);
      if (wasSelected) {
        state.audio.pause(); state.audio.removeAttribute('src'); state.audio.load();
        stopAuraYouTube(); state.isPlaying=false; state.activeTrack=null; state.currentIndex=-1;
        resetFullPlayerArtToImage('');
        for (const title of ['currentTitle','fullTitle']) { $(title).textContent='Select track'; $(title).dataset.rawTitle='Select track'; }
        $('currentArtist').textContent=$('fullArtist').textContent=''; $('currentImg').src='';
        $('fullPlayerOverlay').classList.remove('active'); updatePlayState();
      }
      state.addedSongs = next; state.recentlyPlayed = recent; rebuildSongs();
      // File destruction is deliberately after durable metadata commit.
      if (song.isLocal && hasIndexedDB) { try { await deleteLocalBlob(song.id); } catch { /* unused blob can be cleaned up later */ } }
      if (song.url?.startsWith('blob:')) URL.revokeObjectURL(song.url);
      filterSongs();
      if ($('tabLibrary').classList.contains('active')) renderLibrary();
      refreshSearchIfOpen();
      updateLibCount(); renderRecent(); toast('Track removed from your library.', 'circle-check');
    }

/* ===== 4925-4991 ===== */
    export function toggleFavorite(e, id) {
      if(e) e.stopPropagation();
      const song = state.songs.find(s => String(s.id) === String(id));
      if(!song) return;
      const previous = !!song.favorite;
      song.favorite = !previous;
      if(song.favorite) savedLikeMap[String(song.id)]=true; else delete savedLikeMap[String(song.id)];
      if (!persistLikedHistory()) {
        song.favorite = previous;
        if (previous) savedLikeMap[String(song.id)] = true; else delete savedLikeMap[String(song.id)];
        toast('Favorites could not be saved. Free browser storage and try again.', 'triangle-exclamation');
        return;
      }
      // Keep the full-player heart in sync immediately.
      if(state.currentIndex >= 0 && state.songs[state.currentIndex] && String(state.songs[state.currentIndex].id)===String(song.id)){
        $('fullLikeBtn').className=`like-btn ${song.favorite?'active':''}`;
        $('fullLikeBtn').setAttribute('aria-pressed', song.favorite ? 'true' : 'false');
        $('fullLikeBtn').innerHTML=`<i class="fa-${song.favorite?'solid':'regular'} fa-heart"></i>`;
      }
      /* Patch the hearts that are already on screen instead of repainting the
         home preview, the rails and the library list for one boolean. */
      document.querySelectorAll<HTMLElement>('[data-like-song-id]').forEach((button) => {
        if (button.dataset.likeSongId !== String(song.id)) return;
        button.classList.toggle('active', !!song.favorite);
        button.setAttribute('aria-pressed', String(!!song.favorite));
        button.setAttribute('aria-label', `${song.favorite ? 'Unlike' : 'Like'} ${song.title || 'track'}`);
        const icon = button.querySelector('i');
        if (icon) icon.className = `fa-${song.favorite ? 'solid' : 'regular'} fa-heart`;
      });
      refreshFavoriteChrome();
      libraryDirty = true;
      if($('tabLibrary').classList.contains('active')) {
        const artistPage = $('librarySongList').querySelector<HTMLElement>('.artist-detail-page');
        if (artistPage) refreshArtistPageFavorites(artistPage);
      }
      /* The results panel re-renders itself only when it is actually open. */
      refreshSearchIfOpen();
    }

    export function songIndexById(){
      const map = new Map<string, number>();
      state.songs.forEach((s, i) => map.set(String(s.id), i));
      return map;
    }
    function skeletonRows(count = 6){
      return Array.from({length: count}, () =>
        `<div class="song-skeleton" aria-hidden="true">
          <div class="skeleton-block skeleton-cover"></div>
          <div class="skeleton-lines"><div class="skeleton-block skeleton-line"></div><div class="skeleton-block skeleton-line short"></div></div>
        </div>`).join('');
    }

    export function songItemHTML(song: any, _songIdx?: number, artistKey?: string, playAttr = 'data-play-song-id'){
      const title = escapeHtml(song.title || 'Untitled'), artist = escapeHtml(song.artist || 'Unknown artist');
      const current = state.activeTrack || state.songs[state.currentIndex];
      return `<div class="song-item ${current && stableTrackRef(current) === stableTrackRef(song) ? 'active' : ''}">
        <button class="song-info" type="button" ${playAttr}="${escapeHtml(String(song.id))}" ${typeof artistKey === 'string' ? `data-artist-key="${escapeHtml(artistKey)}"` : ''} aria-label="Play ${title} by ${artist}" ${trackAvailable(song) ? '' : 'disabled'}>
          <img src="${escapeHtml(song.img || DEFAULT_COVER)}" alt="" loading="lazy" decoding="async"><span class="song-meta"><span class="song-title">${title}</span><span class="song-artist">${artist}${song.missing ? ' (file unavailable)' : ''}</span></span>
        </button><div class="song-item-actions">
          <button type="button" class="song-item-like ${song.favorite ? 'active' : ''}" data-like-song-id="${escapeHtml(String(song.id))}" aria-label="${song.favorite ? 'Unlike' : 'Like'} ${title}" aria-pressed="${!!song.favorite}"><i class="fa-${song.favorite ? 'solid' : 'regular'} fa-heart" aria-hidden="true"></i></button>
          <button type="button" class="song-item-menu-btn" data-song-menu="${escapeHtml(String(song.id))}" aria-label="More options for ${title}"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
        </div></div>`;
    }

    /* "From your library" can be re-rolled like Quick picks and Picked for
       you. Each refresh bumps the seed so the preview offers other tracks. */
    let libraryPreviewSeed = 0;
    export function refreshLibraryPreview(){
      libraryPreviewSeed += 1;
      renderSongs(state.songs);
    }

    export function renderSongs(list){
      const c=$('songList'); if(!c) return;
      if(!list.length){
        if(state.catalogLoading){ c.innerHTML = skeletonRows(6); return; }
        if(state.catalogError){
          c.innerHTML = stateHTML('error','Couldn\'t load your library','The remote catalogue is unreachable. Check your connection and try again.','Try again','retryCatalog()');
          return;
        }
        if(!state.songs.length){
          c.innerHTML = stateHTML('empty','Your library is empty','Music enters the shared catalogue through Discord. You can also listen to audio files from this device.','Add local audio',"importLocalAudio()");
          return;
        }
        c.innerHTML = stateHTML('noresults','No tracks found','Try a different spelling or another filter.');
        return;
      }
      // Sort most played songs at the top, rest downwards
      const sorted = [...list].sort((a, b) => {
        const diff = getPlayCount(b) - getPlayCount(a);
        return diff !== 0 ? diff : 0;
      });
      const indexById = songIndexById();
      // #songList is the Home tab's "From your library" preview, not the full
      // library (that is #librarySongList, built by renderLibrary on demand).
      // It used to render every track: 493 rows and 493 cover <img> tags, and
      // `loading="lazy"` does not defer inside a subtree that is display:none,
      // so a phone downloaded ~200 cover images from Hugging Face before the
      // user had touched anything. The preview only ever shows the top of the
      // list, so cap it and let the Library tab own the full set.
      const PREVIEW_LIMIT = 12;
      /* Quick picks already shows the head of the library. Offer the rest of
         the shelf here in a stable, scattered order so the two rails on Home
         never list the same twelve tracks. The hash keeps flips of favourite,
         playback or catalogue refresh from reshuffling the cards under the
         user's cursor. */
      const library = sorted.filter(song => !song.isWebResult);
      const quickIds = quickPicksIds();
      const others = library.filter(song => !quickIds.has(String(song.id)));
      const hashId = (id: unknown) => {
        const value = String(id);
        let hash = 2166136261;
        for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
        return hash >>> 0;
      };
      const seedKey = libraryPreviewSeed ? `:${libraryPreviewSeed}` : '';
      const base = others.length ? others : library;
      const pool = libraryPreviewSeed
        ? [...base].sort((a, b) => hashId(String(a.id) + seedKey) - hashId(String(b.id) + seedKey))
        : (others.length ? [...others].sort((a, b) => hashId(a.id) - hashId(b.id)) : sorted);
      const preview = pool.slice(0, PREVIEW_LIMIT);
      c.innerHTML = preview.map(s => songItemHTML(s, indexById.get(String(s.id)))).join('');
    }

/* ===== Library tab view switcher: Tracks / Artists / Albums / Films ===== */
    let libView = 'tracks';
    let currentAlbumKey: string | null = null;

    export function setLibView(v){
      libView = v === 'artists' || v === 'albums' || v === 'films' ? v : 'tracks';
      currentArtistKey = null;   // any explicit view switch leaves artist pages
      currentAlbumKey = null;
      currentFilmKey = null;
      document.querySelectorAll('#libViewSeg .lib-seg-btn').forEach(b => {
        b.classList.toggle('active', (b as HTMLElement).dataset.view === libView);
      });
      syncLibChipPill(true);
      renderLibrary();
    }

    /* ---------- Artists: library-wide grouping, circle tiles, detail page ----------
       One source of truth for Home (scrolling row) and Library (grid tab):
       groups merge artist variants via artistMergeKey, label each group with
       a normal artist credit rather than a channel handle, sort busiest-first,
       and prefer saved profiles over track artwork. */
    /* Tests and the admin page can rewrite songs in place, which leaves
       libraryVersion untouched; the first/last song ids plus the count are a
       cheap stand-in that catches it without walking the array twice. */
    function librarySeedFingerprint(): string {
      const songs = state.songs || [];
      const stamp = (song: any) => song ? `${song.id}@${song.artist}` : '';
      return `${songs.length}:${stamp(songs[0])}:${stamp(songs[songs.length - 1])}`;
    }

    /* Grouping walks the whole library, parses the artist overlay and merges
       names — and the home rails asked for it on every play. Nothing it reads
       can change without rebuildSongs() bumping libraryVersion, so memoise it. */
    let artistGroupsMemo: { version: number; raw: string; groups: any[] } | null = null;

    export function getArtistGroups(){
      /* Artist portraits and bios can be written by the admin page (another
         tab), so the raw overlay string is part of the memo key. */
      const raw = librarySeedFingerprint() + '|' + (localStorage.getItem('auraHfArtists_v1') || '');
      if (artistGroupsMemo && artistGroupsMemo.version === state.libraryVersion && artistGroupsMemo.raw === raw) return artistGroupsMemo.groups;
      const keys: string[] = [];
      const groups: any[] = [];
      const profiles = readArtistsCache();
      state.songs.forEach(s => {
        const a = (s.artist || '').trim();
        if(!a || a.toLowerCase() === 'unknown artist') return;
        const k = artistMergeKey(keys, a);
        let g = groups.find(x => x.key === k);
        if(!g){ g = { key:k, name:'', names:new Map(), songs:[], cover:'' }; groups.push(g); keys.push(k); }
        g.songs.push(s);
        g.names.set(a, (g.names.get(a) || 0) + 1);
        if(!g.cover && s.img) g.cover = s.img;
      });
      groups.forEach(g => {
        g.name = preferredArtistName(g.names);
        g.key = artistKey(g.name);
        const custom = getArtistMeta(g.name, profiles) || [...g.names.keys()].map(name => getArtistMeta(name, profiles)).find(Boolean);
        /* Prefer the newest song artwork when an artist has no saved photo. */
        const sample = g.songs
          .filter(song => song.img && !song.img.includes('default') && !song.img.includes('data:image'))
          .sort((a, b) => (Number(b.year) || 0) - (Number(a.year) || 0))[0] || g.songs[0];
        if (custom?.name) g.name = preferredArtistName([[custom.name, 1], [g.name, 0]]);
        const shippedPhoto = knownArtistPhoto(g.name) || [...g.names.keys()].map((name) => knownArtistPhoto(name)).find(Boolean) || '';
        g.cover = shippedPhoto || custom?.img || sample?.img || g.cover;
        g.bio = custom?.bio || '';
      });
      groups.sort((a, b) => b.songs.length - a.songs.length || a.name.localeCompare(b.name));
      artistGroupsMemo = { version: state.libraryVersion, raw, groups };
      return groups;
    }

    function artistInitial(name){ return String(name || '').trim().charAt(0) || '#'; }
    function artistFallbackColor(_name){ return 'var(--surface-2)'; }
    function artistAvatarHTML(g, cls){
      if(g.cover) return `<img class="artist-avatar ${cls || ''}" src="${escapeHtml(g.cover)}" alt="" loading="lazy" decoding="async">`;
      return `<span class="artist-avatar artist-avatar-fallback ${cls || ''}" style="background:${artistFallbackColor(g.name)}">${escapeHtml(artistInitial(g.name))}</span>`;
    }
    export function artistTileHTML(g, i){
      return `<button type="button" class="artist-tile" onclick="openArtist(${i})">${artistAvatarHTML(g, '')}<span class="artist-name">${escapeHtml(g.name)}</span></button>`;
    }

    let currentArtistKey: any = null;
    let artistGroupsCache: any[] = [];

    function renderLibraryArtists(){
      const c = $('librarySongList');
      const heading = $('allTracksSection');
      artistGroupsCache = getArtistGroups();
      if(!artistGroupsCache.length){
        if(heading) heading.style.display = 'none';   // no artists -> no empty heading
        c.innerHTML = '';
        return;
      }
      if(heading){ heading.style.display = ''; heading.textContent = 'Artists'; }
      if(currentArtistKey != null){
        const gi = artistGroupsCache.findIndex(g => g.key === currentArtistKey);
        const g = gi >= 0 ? artistGroupsCache[gi] : null;
        if(g){
          if(heading) heading.style.display = 'none';
          c.innerHTML = '<section class="artist-detail-page"></section>';
          renderArtistPage(c.firstElementChild as HTMLElement, { key: g.key, name: g.name, img: g.cover, bio: g.bio, songs: g.songs }, {
            prefix: 'libraryArtist', trackActions: true,
            onBack: () => { setLibView('artists'); document.querySelector<HTMLElement>('#libViewSeg [data-view="artists"]')?.focus({ preventScroll: true }); },
          });
          return;
        }
        currentArtistKey = null;
      }
      c.innerHTML = `<div class="artist-tiles">${artistGroupsCache.map((g, i) => artistTileHTML(g, i)).join('')}</div>`;
    }

    export function openArtist(i){
      const groups = artistGroupsCache.length ? artistGroupsCache : getArtistGroups();
      artistGroupsCache = groups;
      currentArtistKey = groups[i] ? groups[i].key : null;
      currentAlbumKey = null;
      libView = 'artists';
      document.querySelectorAll('#libViewSeg .lib-seg-btn').forEach(b => {
        b.classList.toggle('active', (b as HTMLElement).dataset.view === 'artists');
      });
      goTab('tabLibrary');
      renderLibrary();
      window.scrollTo({ top: 0, behavior: 'instant' });
      $('libraryArtistName')?.focus({ preventScroll: true });
    }

    export function playArtistByKey(key: string, startId: string): void {
      const group = getArtistGroups().find((item) => item.key === key);
      if (group) playArtistCollection({ key: group.key, name: group.name, img: group.cover, songs: group.songs }, false, startId);
    }

    export function playArtist(i, shuffle){
      const groups = artistGroupsCache.length ? artistGroupsCache : getArtistGroups();
      artistGroupsCache = groups;
      const g = groups[i];
      if(!g || !g.songs.length) return;
      playArtistCollection({ key: g.key, name: g.name, img: g.cover, songs: g.songs }, !!shuffle);
      $('fullPlayerOverlay').classList.add('active');
    }
    export function shuffleArtist(i){ playArtist(i, true); }

    /* Library › Albums: a grid of sleeves that opens an album page with its
       full track list. Tiles share the Home rail's album list, so both views
       agree on names, artwork and track counts. */
    let albumGroupsCache: AlbumEntry[] = [];

    function albumTileHTML(a: AlbumEntry, i: number, attr = 'data-lib-album'){
      const count = a.songs.length;
      return `<button type="button" class="album-tile" ${attr}="${i}" title="${escapeHtml(a.name)}">
        <span class="album-tile-art"><img src="${escapeHtml(a.cover || DEFAULT_COVER)}" alt="" loading="lazy" decoding="async"></span>
        <span class="album-tile-name">${escapeHtml(a.name)}</span>
        <span class="album-tile-sub">${escapeHtml(a.artist || 'Various artists')} · ${count} track${count !== 1 ? 's' : ''}</span>
      </button>`;
    }

    function renderLibraryAlbums(){
      const c = $('librarySongList');
      const heading = $('allTracksSection');
      albumGroupsCache = getAlbumGroups();
      if(!albumGroupsCache.length){
        if(heading) heading.style.display = 'none';
        c.innerHTML = state.catalogLoading
          ? skeletonRows(6)
          : stateHTML('empty','No album metadata yet','Album data arrives with manifest.json after the next managed workflow run.');
        return;
      }
      if(heading){ heading.style.display = ''; heading.textContent = 'Albums'; }
      if(currentAlbumKey != null){
        const album = albumGroupsCache.find(a => a.key === currentAlbumKey);
        if(album){
          if(heading) heading.style.display = 'none';
          c.innerHTML = '<section class="artist-detail-page album-detail-page"></section>';
          renderAlbumPage(c.firstElementChild as HTMLElement, album, {
            prefix: 'libraryAlbum', backLabel: 'Back',
            onBack: () => { setLibView('albums'); document.querySelector<HTMLElement>('#libViewSeg [data-view="albums"]')?.focus({ preventScroll: true }); },
          });
          return;
        }
        currentAlbumKey = null;
      }
      c.innerHTML = `<div class="album-grid">${albumGroupsCache.map((a, i) => albumTileHTML(a, i)).join('')}</div>`;
    }

    export function openLibAlbum(i: number){
      const albums = albumGroupsCache.length ? albumGroupsCache : getAlbumGroups();
      albumGroupsCache = albums;
      const album = albums[i];
      if(!album) return;
      currentAlbumKey = album.key;
      currentArtistKey = null;
      libView = 'albums';
      document.querySelectorAll('#libViewSeg .lib-seg-btn').forEach(b => {
        b.classList.toggle('active', (b as HTMLElement).dataset.view === 'albums');
      });
      goTab('tabLibrary');
      renderLibrary();
      window.scrollTo({ top: 0, behavior: 'instant' });
      $('libraryAlbumName')?.focus({ preventScroll: true });
    }

    /* Soundtrack credit lives in the album/title as (From "Film Name" …) */
    const FILM_RE = /\(\s*From\s+[“"「＂]([^”"」＂]+)[”"」＂]/i;
    function filmOf(s){
      const m = ((s.album||'') + ' ' + (s.title||'')).match(FILM_RE);
      return m ? m[1].trim() : '';
    }

    /* Library › Films: the same sleeve grid as Albums, built from the
       (From "Film") credit in the album name. Songs with no film credit are
       singles and extras, so they never become a film card. */
    let filmGroupsCache: AlbumEntry[] = [];
    let currentFilmKey: string | null = null;

    export function getFilmGroups(): AlbumEntry[]{
      const map = new Map<string, AlbumEntry>();
      for(const song of state.songs || []){
        const name = filmOf(song);
        if(!name) continue;
        const key = 'film:' + name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        let film = map.get(key);
        if(!film){
          film = { key, name, artist: '', cover: '', year: '', duration: 0, songs: [], kind: 'Film' };
          map.set(key, film);
        }
        film.songs.push(song);
        film.duration += Number(song.duration) || 0;
        if(!film.year && song.year) film.year = String(song.year);
        if(!film.artist && song.artist) film.artist = String(song.artist);
        if(!film.cover && song.img) film.cover = song.img;
      }
      return sortAlbumEntries([...map.values()]);
    }

    /* Search asks for albums and films too, using the same scoring as
       playlists: words like "movie" or "soundtrack" are ignored. */
    const COLLECTION_QUERY_STOP_WORDS = new Set(['album', 'albums', 'film', 'films', 'movie', 'movies', 'song', 'songs', 'soundtrack', 'music', 'the', 'and', 'for']);
    export interface CollectionSearchHit { name: string; subtitle: string; cover: string; }
    function searchCollections(groups: AlbumEntry[], kind: string, query: string, limit: number): CollectionSearchHit[] {
      const words = String(query || '').toLowerCase().split(/[^\p{L}\p{N}]+/u)
        .filter((word) => word.length > 1 && !COLLECTION_QUERY_STOP_WORDS.has(word));
      if (!words.length) return [];
      const hits: Array<CollectionSearchHit & { score: number }> = [];
      for (const group of groups) {
        const title = group.name.toLowerCase();
        const fullText = `${title} ${String(group.artist || '').toLowerCase()}`;
        const score = words.reduce((sum, word) => sum + (title.includes(word) ? 2 : fullText.includes(word) ? 1 : 0), 0);
        if (score > 0) hits.push({
          name: group.name,
          subtitle: `${kind} · ${group.artist || 'Various artists'} · ${group.songs.length} song${group.songs.length === 1 ? '' : 's'}`,
          cover: group.cover || '', score,
        });
      }
      return hits.sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, limit)
        .map((hit) => ({ name: hit.name, subtitle: hit.subtitle, cover: hit.cover }));
    }
    export function searchAlbums(query: string, limit = 4): CollectionSearchHit[] {
      return searchCollections(getAlbumGroups(), 'Album', query, limit);
    }
    export function searchFilms(query: string, limit = 4): CollectionSearchHit[] {
      return searchCollections(getFilmGroups(), 'Film', query, limit);
    }

    function renderLibraryFilms(){
      const c = $('librarySongList');
      const heading = $('allTracksSection');
      filmGroupsCache = getFilmGroups();
      if(heading){ heading.style.display = ''; heading.textContent = 'Films'; }
      if(!filmGroupsCache.length){
        c.innerHTML = state.catalogLoading
          ? skeletonRows(6)
          : stateHTML('noresults','No film songs yet','Soundtrack tracks group here once the album credit names a film.');
        return;
      }
      if(currentFilmKey != null){
        const film = filmGroupsCache.find(f => f.key === currentFilmKey);
        if(film){
          if(heading) heading.style.display = 'none';
          c.innerHTML = '<section class="artist-detail-page album-detail-page"></section>';
          renderAlbumPage(c.firstElementChild as HTMLElement, film, {
            prefix: 'libraryFilm', backLabel: 'Back',
            onBack: () => { setLibView('films'); document.querySelector<HTMLElement>('#libViewSeg [data-view="films"]')?.focus({ preventScroll: true }); },
          });
          return;
        }
        currentFilmKey = null;
      }
      c.innerHTML = `<div class="album-grid">${filmGroupsCache.map((f, i) => albumTileHTML(f, i, 'data-lib-film')).join('')}</div>`;
    }

    export function openLibFilm(i: number){
      const films = filmGroupsCache.length ? filmGroupsCache : getFilmGroups();
      filmGroupsCache = films;
      const film = films[i];
      if(!film) return;
      currentFilmKey = film.key;
      currentAlbumKey = null;
      currentArtistKey = null;
      libView = 'films';
      document.querySelectorAll('#libViewSeg .lib-seg-btn').forEach(b => {
        b.classList.toggle('active', (b as HTMLElement).dataset.view === 'films');
      });
      goTab('tabLibrary');
      renderLibrary();
      window.scrollTo({ top: 0, behavior: 'instant' });
      $('libraryFilmName')?.focus({ preventScroll: true });
    }

    /* ---- Incremental library painting -----------------------------------
       The tracks view used to build one row — and one cover <img> — per track
       in a single innerHTML write. That is fine at a few hundred tracks and a
       5,000-image storm at the scale this app is aiming for, and `loading="lazy"`
       does not defer an image inside a subtree the browser has not laid out.
       Rows are addressed by data-play-song-id / data-like-song-id, never by
       position, so the list can be painted in chunks as it scrolls without
       changing what any row means. */
    const LIB_CHUNK = 60;

    interface LibPaint {
      build: (from: number, to: number) => string;
      total: number;
      chunk: number;
      painted: number;
    }
    let libPaint: LibPaint | null = null;
    let libObserver: IntersectionObserver | null = null;

    function observeLibMore(): void {
      const more = $('libMore');
      if (!more) return;
      if (typeof IntersectionObserver !== 'function') {
        /* No observer (old browser, test harness): the button below is the
           whole mechanism, so the list still reaches its end. */
        more.querySelector('[data-lib-more]')?.addEventListener('click', () => appendLibChunk(), { once: true });
        return;
      }
      libObserver ||= new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) appendLibChunk();
      }, { rootMargin: '600px 0px' });
      libObserver.disconnect();
      libObserver.observe(more);
    }

    function appendLibChunk(): void {
      const c = $('librarySongList');
      if (!c || !libPaint) return;
      const { build, total, chunk, painted } = libPaint;
      const end = Math.min(total, painted + chunk);
      $('libMore')?.remove();
      libObserver?.disconnect();
      const html = end > painted ? build(painted, end) : '';
      if (html) c.insertAdjacentHTML('beforeend', html);
      libPaint.painted = end;
      if (end < total) {
        c.insertAdjacentHTML('beforeend',
          '<div id="libMore" class="lib-more"><button type="button" class="lib-more-btn" data-lib-more>Show more</button></div>');
        observeLibMore();
      } else {
        libPaint = null;
      }
    }

    function paintLibBlocks(c: HTMLElement, paint: Omit<LibPaint, 'painted'>): void {
      c.innerHTML = '';
      libObserver?.disconnect();
      libPaint = { ...paint, painted: 0 };
      appendLibChunk();
    }

    /* One delegated listener survives every re-render and every appended
       chunk, so album and film tiles keep working on rows that did not exist
       when the list was painted. */
    let libDelegated = false;
    function ensureLibDelegation(c: HTMLElement): void {
      if (libDelegated) return;
      libDelegated = true;
      c.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.('[data-lib-more]')) { appendLibChunk(); return; }
        const albumTile = target?.closest?.('[data-lib-album]') as HTMLElement | null;
        if (albumTile?.dataset.libAlbum) { event.stopPropagation(); openLibAlbum(Number(albumTile.dataset.libAlbum)); return; }
        const filmTile = target?.closest?.('[data-lib-film]') as HTMLElement | null;
        if (filmTile?.dataset.libFilm) { event.stopPropagation(); openLibFilm(Number(filmTile.dataset.libFilm)); return; }
      });
    }

    /* Coming back to a tab the user already painted should not rebuild 493
       rows and their artwork. Callers that mutate the library call
       renderLibrary() directly; nav uses the cheap staleness check. */
    let libraryDirty = true;
    let libraryPaintedVersion = -1;

    export function renderLibraryIfStale(){
      if (libraryDirty || libraryPaintedVersion !== state.libraryVersion) renderLibrary();
    }

    export function renderLibrary(){
      libraryDirty = false;
      libraryPaintedVersion = state.libraryVersion;
      const c=$('librarySongList');
      const heading=$('allTracksSection');
      if(heading) heading.style.display = '';
      if(heading) heading.textContent = libView==='artists'?'Artists':libView==='albums'?'Albums':libView==='films'?'Films':'All tracks';
      if(!state.songs.length){
        /* Any leftover paging state belongs to a list that no longer exists;
           keep the observer from appending rows into an empty/error state. */
        libPaint = null;
        libObserver?.disconnect();
        if(state.catalogLoading) c.innerHTML = skeletonRows(8);
        else if(state.catalogError) c.innerHTML = stateHTML('error','Couldn\'t load your library','The remote catalogue is unreachable. Check your connection and try again.','Try again','retryCatalog()');
        else c.innerHTML=stateHTML('empty','Your library is empty','Shared catalogue music arrives through Discord. You can also add audio files from this device.','Add local audio',"importLocalAudio()");
      }else if(libView==='tracks'){
        // Sort most played songs at the top, rest downwards
        const sorted = [...state.songs].sort((a, b) => {
          const diff = getPlayCount(b) - getPlayCount(a);
          return diff !== 0 ? diff : 0;
        });
        const indexById = songIndexById();
        ensureLibDelegation(c);
        /* Rows are built in chunks as the list scrolls; see paintLibBlocks.
           The whole array is still the collection — only the DOM is windowed. */
        paintLibBlocks(c, {
          build: (from, to) => sorted.slice(from, to).map(s => songItemHTML(s, indexById.get(String(s.id)))).join(''),
          total: sorted.length,
          chunk: LIB_CHUNK,
        });
      }else if(libView==='artists'){
        renderLibraryArtists();
      }else if(libView==='albums'){
        renderLibraryAlbums();
      }else{
        renderLibraryFilms();
      }
      const detailOpen = (libView === 'artists' && currentArtistKey != null && !!c.querySelector('.artist-detail-page')) ||
        (libView === 'albums' && currentAlbumKey != null && !!c.querySelector('.album-detail-page')) ||
        (libView === 'films' && currentFilmKey != null && !!c.querySelector('.album-detail-page'));
      $('tabLibrary')?.classList.toggle('artist-detail-open', detailOpen);
      updateLibNowPlaying();
      syncLibChipPill(false);
      if($('statsPanel').style.display!=='none') renderStatsPanel();
    }

    export function syncLibChipPill(animate = true){
      const bar = $('libViewSeg');
      const pill = $('libChipPill');
      if(!bar || !pill) return;
      const active = bar.querySelector<HTMLElement>('.lib-seg-btn.active');
      if(!active || !active.offsetWidth){ pill.style.opacity = '0'; return; }
      pill.style.opacity = '1';
      pill.style.transition = animate
        ? 'left .26s cubic-bezier(.3,.9,.3,1), width .26s cubic-bezier(.3,.9,.3,1)'
        : 'none';
      pill.style.left = active.offsetLeft + 'px';
      pill.style.width = active.offsetWidth + 'px';
    }

    export function updateLibNowPlaying(){
      const el=$('libNowPlayingSub');
      if(!el) return;
      const song = state.songs[state.currentIndex];
      el.textContent = song ? `${song.title} — ${song.artist}` : 'Nothing playing';
    }

    export function toggleStatsPanel(){
      const panel=$('statsPanel'), chevron=$('statsChevron');
      const show = panel.style.display==='none';
      panel.style.display = show ? 'grid' : 'none';
      chevron.style.transform = show ? 'rotate(90deg)' : 'rotate(0)';
      if(show) renderStatsPanel();
    }

    export function renderStatsPanel(){
      const favCount = state.songs.filter(s=>s.favorite).length;
      const albumCount = getAlbumGroups().length;
      const artistCount = getArtistGroups().length;
      $('statsPanel').innerHTML = `
        <div class="stats-cell"><div class="stat-num">${state.songs.length}</div><div class="stat-label">Total Tracks</div></div>
        <div class="stats-cell"><div class="stat-num">${favCount}</div><div class="stat-label">Favorites</div></div>
        <div class="stats-cell"><div class="stat-num">${albumCount}</div><div class="stat-label">Albums</div></div>
        <div class="stats-cell"><div class="stat-num">${artistCount}</div><div class="stat-label">Artists</div></div>`;
    }

    /* Retry the remote catalogue from the error state's button. */
    export async function retryCatalog(){
      if(state.catalogLoading) return;
      state.catalogLoading = true;
      state.catalogError = false;
      renderSongs(state.songs);
      if($('tabLibrary').classList.contains('active')) renderLibrary();
      try{
        const tracks = await fetchHfCatalog();
        setHfTracks(tracks);
        renderRecent();
        updateLibCount();
      }catch(e){
        state.catalogError = true;
        toast('Could not refresh the Aura catalogue. Showing the last saved library.','triangle-exclamation');
      }finally{
        state.catalogLoading = false;
        renderSongs(state.songs);
        if($('tabLibrary').classList.contains('active')) renderLibrary();
      }
    }

if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => syncLibChipPill(false));
}
