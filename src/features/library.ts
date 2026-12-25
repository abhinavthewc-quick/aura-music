import { artistMergeKey, escapeHtml, stateHTML, toast } from '../core/dom';
import { artistKey, preferredArtistName } from '../core/artist-names';
import { DEFAULT_COVER, fetchHfCatalog, getArtistMeta, readArtistsCache } from '../core/catalog';
import { refreshFavoriteChrome, renderArtistSpotlight, renderAuraPicks, renderQuickAccess, quickPicksIds } from './home';
import { filterSongs, refreshTrackMetadata, resetFullPlayerArtToImage, stopAuraYouTube, updatePlayState } from './player';
import { preparePlaylistTrackEdit } from './playlists';
import { stableTrackRef, trackAvailable, type TrackSnapshot } from '../core/track-identity';
import { playTrackSequence } from './queue';
import { refreshSearchIfOpen } from './search';
import { goTab } from '../ui/nav';
import { $, getPlayCount, persistLikedHistory, rebuildSongs, recordPlayCount, savedLikeMap, setHfTracks, state, trackKey } from '../core/state';
import { playArtistCollection, refreshArtistPageFavorites, renderArtistPage } from './artist-page';
import { recordCloudPlay } from '../core/user-sync';
import { getAlbumGroups, renderAlbumPage, type AlbumEntry } from './album-page';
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
      if (!song || !confirm(`Remove “${song.title}” from your library?`)) return;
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
        for (const title of ['currentTitle','fullTitle','fullHeaderTitle']) { $(title).textContent='Select track'; $(title).dataset.rawTitle='Select track'; }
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
      toast(song.favorite ? 'Saved to Liked Songs' : 'Removed from Liked Songs', song.favorite ? 'heart' : 'heart-crack');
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

    export function songItemHTML(song: any, _songIdx?: number, artistKey?: string){
      const title = escapeHtml(song.title || 'Untitled'), artist = escapeHtml(song.artist || 'Unknown artist');
      const current = state.activeTrack || state.songs[state.currentIndex];
      return `<div class="song-item ${current && stableTrackRef(current) === stableTrackRef(song) ? 'active' : ''}">
        <button class="song-info" type="button" data-play-song-id="${escapeHtml(String(song.id))}" ${typeof artistKey === 'string' ? `data-artist-key="${escapeHtml(artistKey)}"` : ''} aria-label="Play ${title} by ${artist}" ${trackAvailable(song) ? '' : 'disabled'}>
          <img src="${escapeHtml(song.img || DEFAULT_COVER)}" alt="" loading="lazy" decoding="async"><span class="song-meta"><span class="song-title">${title}</span><span class="song-artist">${artist}${song.missing ? ' (file unavailable)' : ''}</span></span>
        </button><div class="song-item-actions">
          <button type="button" class="song-item-like ${song.favorite ? 'active' : ''}" data-like-song-id="${escapeHtml(String(song.id))}" aria-label="${song.favorite ? 'Unlike' : 'Like'} ${title}" aria-pressed="${!!song.favorite}"><i class="fa-${song.favorite ? 'solid' : 'regular'} fa-heart" aria-hidden="true"></i></button>
          <button type="button" class="song-item-menu-btn" data-song-menu="${escapeHtml(String(song.id))}" aria-label="More options for ${title}"><i class="fa-solid fa-ellipsis" aria-hidden="true"></i></button>
        </div></div>`;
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
      const quickIds = quickPicksIds();
      const others = sorted.filter(song => !quickIds.has(String(song.id)));
      const hashId = (id: unknown) => {
        const value = String(id);
        let hash = 2166136261;
        for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
        return hash >>> 0;
      };
      const pool = others.length ? [...others].sort((a, b) => hashId(a.id) - hashId(b.id)) : sorted;
      const preview = pool.slice(0, PREVIEW_LIMIT);
      c.innerHTML = preview.map(s => songItemHTML(s, indexById.get(String(s.id)))).join('');
    }

/* ===== Library tab view switcher: Tracks / Artists / Albums / Films ===== */
    let libView = 'tracks';
    let currentAlbumKey: string | null = null;
    const libGroupIndex = new Map<string, number[]>();

    export function setLibView(v){
      libView = v === 'artists' || v === 'albums' || v === 'films' ? v : 'tracks';
      currentArtistKey = null;   // any explicit view switch leaves artist pages
      currentAlbumKey = null;
      document.querySelectorAll('#libViewSeg .lib-seg-btn').forEach(b => {
        b.classList.toggle('active', (b as HTMLElement).dataset.view === libView);
      });
      renderLibrary();
    }

    export function playLibGroup(key){
      const idxs = libGroupIndex.get(key);
      if(idxs && idxs.length) playTrackSequence(idxs.map(index=>state.songs[index]?.id).filter(Boolean), {source:'library',collectionId:key,label:key});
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
        const sample = g.songs.find(song => song.img && !song.img.includes('default') && !song.img.includes('data:image')) || g.songs[0];
        if (custom?.name) g.name = preferredArtistName([[custom.name, 1], [g.name, 0]]);
        g.cover = custom?.img || sample?.img || g.cover;
        g.bio = custom?.bio || '';
      });
      groups.sort((a, b) => b.songs.length - a.songs.length || a.name.localeCompare(b.name));
      artistGroupsMemo = { version: state.libraryVersion, raw, groups };
      return groups;
    }

    function artistInitial(name){ return String(name || '').trim().charAt(0) || '#'; }
    function artistFallbackColor(_name){ return 'var(--surface-2)'; }
    function artistAvatarHTML(g, cls){
      if(g.cover) return `<img class="artist-avatar ${cls || ''}" src="${escapeHtml(g.cover)}" alt="">`;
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

    function albumTileHTML(a: AlbumEntry, i: number){
      const count = a.songs.length;
      return `<button type="button" class="album-tile" data-lib-album="${i}" title="${escapeHtml(a.name)}">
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
            prefix: 'libraryAlbum', backLabel: 'Back to Albums',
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

    function groupsFor(view){
      const groups = new Map<string, {name: string, songs: any[]}>();
      const push = (key, name, s) => {
        let g = groups.get(key);
        if(!g){ g = {name, songs: []}; groups.set(key, g); }
        g.songs.push(s);
      };
      if(view === 'artists'){
        for(const group of getArtistGroups()){
          groups.set(group.key, {name: group.name, songs: group.songs});
        }
      }else if(view === 'albums'){
        state.songs.forEach(s => {
          const al = (s.album||'').trim();
          push(al ? 'album:'+al : 'album:', al || 'Singles & extras', s);
        });
      }else{
        state.songs.forEach(s => {
          const f = filmOf(s);
          if(f) push('film:'+f, f, s);
        });
      }
      /* busiest group first; ties alphabetical */
      return [...groups.entries()].sort((a,b) => b[1].songs.length - a[1].songs.length || a[1].name.localeCompare(b[1].name));
    }

    /* ---- Incremental library painting -----------------------------------
       The tracks view used to build one row — and one cover <img> — per track
       in a single innerHTML write. That is fine at a few hundred tracks and a
       5,000-image storm at the scale this app is aiming for, and `loading="lazy"`
       does not defer an image inside a subtree the browser has not laid out.
       Rows are addressed by data-play-song-id / data-like-song-id, never by
       position, so the list can be painted in chunks as it scrolls without
       changing what any row means. Group views chunk their group blocks the
       same way and cap each block's rows behind a Show all button. */
    const LIB_CHUNK = 60;
    const LIB_GROUP_CHUNK = 20;
    const LIB_GROUP_ROWS = 40;

    interface LibPaint {
      build: (from: number, to: number) => string;
      total: number;
      chunk: number;
      painted: number;
    }
    let libPaint: LibPaint | null = null;
    let libObserver: IntersectionObserver | null = null;
    const libGroupSongs = new Map<string, any[]>();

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
       chunk, so group playback and the Show all buttons keep working on rows
       that did not exist when the list was painted. */
    let libDelegated = false;
    function ensureLibDelegation(c: HTMLElement): void {
      if (libDelegated) return;
      libDelegated = true;
      c.addEventListener('click', (event) => {
        const target = event.target as HTMLElement | null;
        if (target?.closest?.('[data-lib-more]')) { appendLibChunk(); return; }
        const albumTile = target?.closest?.('[data-lib-album]') as HTMLElement | null;
        if (albumTile?.dataset.libAlbum) { event.stopPropagation(); openLibAlbum(Number(albumTile.dataset.libAlbum)); return; }
        const gplay = target?.closest?.('[data-gplay]') as HTMLElement | null;
        if (gplay?.dataset.gplay) { event.stopPropagation(); playLibGroup(gplay.dataset.gplay); return; }
        const expand = target?.closest?.('[data-gexpand]') as HTMLElement | null;
        if (expand?.dataset.gexpand) expandLibGroup(expand, expand.dataset.gexpand);
      });
    }

    function expandLibGroup(button: HTMLElement, key: string): void {
      const songs = libGroupSongs.get(key) || [];
      const list = button.closest('.lib-group')?.querySelector('.lib-group-list');
      if (!list) return;
      const shown = list.querySelectorAll('.song-item').length;
      button.remove();
      if (songs.length <= shown) return;
      const indexById = songIndexById();
      const rest = songs.slice(shown).map(s => songItemHTML(s, indexById.get(String(s.id)))).join('');
      list.insertAdjacentHTML('beforeend', rest);
    }

    function renderGroups(view){
      const c = $('librarySongList');
      const groups = groupsFor(view);
      libGroupIndex.clear();
      libGroupSongs.clear();
      if(!groups.length){
        c.innerHTML = view === 'films'
          ? stateHTML('noresults','No film songs yet','Soundtrack tracks group here once album metadata (manifest.json) reaches the site.')
          : stateHTML('empty','No album metadata yet','Album data arrives with manifest.json after the next managed workflow run.');
        return;
      }
      ensureLibDelegation(c);
      let gi = 0;
      const indexById = songIndexById();
      const blocks = groups.map(([ , g]) => {
        const gkey = 'g' + (gi++);
        const groupName = escapeHtml(g.name);
        libGroupIndex.set(gkey, g.songs.map(s => indexById.get(String(s.id)) ?? -1).filter(i => i >= 0));
        libGroupSongs.set(gkey, g.songs);
        const n = g.songs.length;
        const head = g.songs.slice(0, LIB_GROUP_ROWS);
        const more = n > LIB_GROUP_ROWS
          ? `<button type="button" class="lib-more-btn" data-gexpand="${gkey}" aria-label="Show all ${n} tracks in ${groupName}">Show all ${n} tracks</button>`
          : '';
        return `<div class="lib-group">
          <div class="lib-group-head">
            <img class="lib-group-art" src="${escapeHtml(g.songs[0]?.img || DEFAULT_COVER)}" alt="" loading="lazy" decoding="async">
            <div class="lib-group-meta"><div class="lib-group-name">${groupName}</div><div class="lib-group-sub">${n} track${n!==1?'s':''}</div></div>
            <button type="button" class="lib-group-play" data-gplay="${gkey}" title="Play ${groupName}" aria-label="Play ${groupName}"><i class="fa-solid fa-play" aria-hidden="true"></i></button>
          </div>
          <div class="song-list lib-group-list">${head.map(s => songItemHTML(s, indexById.get(String(s.id)))).join('')}${more}</div>
        </div>`;
      });
      paintLibBlocks(c, {
        build: (from, to) => blocks.slice(from, to).join(''),
        total: blocks.length,
        chunk: LIB_GROUP_CHUNK,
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
        renderGroups(libView);
      }
      const detailOpen = (libView === 'artists' && currentArtistKey != null && !!c.querySelector('.artist-detail-page')) ||
        (libView === 'albums' && currentAlbumKey != null && !!c.querySelector('.album-detail-page'));
      $('tabLibrary')?.classList.toggle('artist-detail-open', detailOpen);
      updateLibNowPlaying();
      if($('statsPanel').style.display!=='none') renderStatsPanel();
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
      const albumCount = new Set(state.songs.map(s=>String(s.album||'').trim()).filter(Boolean)).size;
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
