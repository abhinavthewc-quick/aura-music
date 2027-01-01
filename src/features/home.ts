import { timeGreeting, toast } from '../core/dom';
import { artistMatchKey } from '../core/artist-names';
import { auraYTVideoId, playSong, playYouTubeInsideAura } from './player';
import { escapeHtml } from './radio';
import { DEFAULT_COVER, readFeaturedVideos } from '../core/catalog';
import { TOP_LANGUAGE_VIDEOS, videoThumbUrl } from '../core/home-videos';
import { artistPhotoFor } from '../core/artist-photos';
import { $, getPlayCount, state } from '../core/state';
import { favoriteArtists, isFavoriteArtist, toggleFavoriteArtist } from '../core/favorite-artists';
import { getArtistGroups, getFilmGroups, setLibView, songItemHTML } from './library';
import { playTrackSequence } from './queue';
import { goTab } from '../ui/nav';
import { playArtistCollection, renderArtistPage, type ArtistPageEntry } from './artist-page';
import { getAlbumGroups, renderAlbumPage, type AlbumEntry } from './album-page';
import { saveSmartPlaylist, shareSmartPlaylist, smartPlaylistMeta, smartPlaylistsMarkup } from './playlists';
import { findSmartPlaylist, getSmartPlaylists } from './smart-playlists';
/* ===== 3075-3096 ===== */
    export function setGreeting(){
      $('greetingLabel').textContent = timeGreeting();
    }

    /* Jump back in to the last played track */
    export function resumeLastPlayed(){
      if(!state.recentlyPlayed.length) return toast('Nothing played yet', 'circle-info');
      const idx = state.songs.findIndex(s=>s.id===state.recentlyPlayed[0].id);
      if(idx===-1) return toast('That track is no longer available', 'triangle-exclamation');
      playSong(idx);
      $('fullPlayerOverlay').classList.add('active');
    }

    /* Play a random track from the whole library */
    export function shuffleAll(){
      if(!state.songs.length) return toast('Your library is empty', 'circle-info');
      if(!state.isShuffle){ state.isShuffle=true; $('shuffleBtn').classList.add('mode-active'); }
      const idx = Math.floor(Math.random()*state.songs.length);
      playSong(idx);
      $('fullPlayerOverlay').classList.add('active');
    }

/* ===== 3105-3161 ===== */
    function shuffle<T>(list: T[]): T[] {
      const out = [...list];
      for (let i = out.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [out[i], out[j]] = [out[j], out[i]];
      }
      return out;
    }

    /* Home: quick-access tiles built from real library data */
    export function renderQuickAccess(){
      if(typeof updateDesktopHeroStats==='function') updateDesktopHeroStats();
      renderQuickPicks();
      renderFavoriteArtistPicks();
      renderHomeSmartPlaylists();
      void renderFeaturedArtistsShelf();
      renderHomeAlbums();
      renderHomeFilms();
      renderHomeNewReleases();
      renderHomeLanguages();
      renderHomeVideos();
      const favCount = state.songs.filter(s=>s.favorite).length;
      const last = state.recentlyPlayed[0] ? state.songs.find(s=>s.id===state.recentlyPlayed[0].id) : null;

      const tiles = [
        `<div class="quick-tile" role="button" tabindex="0" onclick="goToSearchCategory('favorites')">
          <div class="quick-tile-art cat-favorites"><i class="fa-solid fa-heart"></i></div>
          <div class="quick-tile-text"><div class="qt-title">Liked songs</div><div class="qt-sub">${favCount} track${favCount!==1?'s':''}</div></div>
        </div>`,
        last ? `<div class="quick-tile" role="button" tabindex="0" onclick="resumeLastPlayed()">
          <div class="quick-tile-art"><img src="${escapeHtml(last.img||DEFAULT_COVER)}" alt="" loading="lazy" decoding="async"></div>
          <div class="quick-tile-text"><div class="qt-title">Jump back in</div><div class="qt-sub">${escapeHtml(last.title)}</div></div>
        </div>` : `<div class="quick-tile" role="button" tabindex="0" onclick="shuffleAll()">
          <div class="quick-tile-art cat-shuffle"><i class="fa-solid fa-shuffle"></i></div>
          <div class="quick-tile-text"><div class="qt-title">Shuffle all</div><div class="qt-sub">Random pick</div></div>
        </div>`,
        `<div class="quick-tile" role="button" tabindex="0" onclick="goToSearchCategory('recent')">
          <div class="quick-tile-art cat-recent"><i class="fa-solid fa-clock-rotate-left"></i></div>
          <div class="quick-tile-text"><div class="qt-title"><span class="qt-long">Recently played</span><span class="qt-short">Recent</span></div><div class="qt-sub">${state.recentlyPlayed.length} track${state.recentlyPlayed.length!==1?'s':''}</div></div>
        </div>`,
        /* Compact mobile-only tile that fills the empty slot beside "Recent". */
        `<div class="quick-tile quick-tile-soundscape" role="button" tabindex="0" onclick="openEffects()">
          <div class="quick-tile-art cat-soundscape"><i class="fa-solid fa-wand-magic-sparkles"></i></div>
          <div class="quick-tile-text"><div class="qt-title">Soundscape</div><div class="qt-sub">Tune ambience</div></div>
        </div>`
      ];
      $('quickGrid').innerHTML = tiles.join('');
    }

    /* Home Albums rail: grouped by album metadata, busiest albums first. */
    let albumsRailKey = '';
    let filmsRailKey = '';
    const albumSkeleton = `
      <div class="album-card" aria-hidden="true">
        <div class="album-card-art skeleton-block"></div>
        <div class="album-card-name skeleton-block skeleton-line" style="width:72%;margin-top:10px"></div>
        <div class="album-card-sub skeleton-block skeleton-line short" style="width:40%;margin-top:6px"></div>
      </div>`;

    export function renderHomeAlbums(){
      const rail = $('homeAlbumsRail');
      const head = $('homeAlbumsHead');
      if(!rail || !head) return;
      if(!state.songs || !state.songs.length){
        if(state.catalogLoading){
          if(albumsRailKey === 'loading') return;
          albumsRailKey = 'loading';
          head.style.display = '';
          rail.style.display = '';
          /* index.html ships the same skeleton cards; only fill an empty rail. */
          if(!rail.querySelector('.skeleton-block')) rail.innerHTML = Array.from({length: 8}, () => albumSkeleton).join('');
          return;
        }
        albumsRailKey = 'empty';
        head.style.display = 'none';
        rail.style.display = 'none';
        rail.innerHTML = '';
        return;
      }
      const albums = getAlbumGroups();
      if(!albums.length){
        if(albumsRailKey === 'empty') return;
        albumsRailKey = 'empty';
        head.style.display = 'none';
        rail.style.display = 'none';
        rail.innerHTML = '';
        return;
      }
      const shown = albums.slice(0, 16);
      const key = shown.map(a => a.name + '|' + a.artist + '|' + a.cover + '|' + a.songs.length).join('~') + '|all:' + albums.length;
      if(key === albumsRailKey) return;
      albumsRailKey = key;
      head.style.display = '';
      rail.style.display = '';
      rail.innerHTML = shown.map(a => `
        <button type="button" class="album-card" data-open-album="${escapeHtml(a.name)}" title="${escapeHtml(a.name)}">
          <div class="album-card-art">
            <img src="${escapeHtml(a.cover || DEFAULT_COVER)}" alt="${escapeHtml(a.name)}" loading="lazy" decoding="async">
            <span class="album-card-play" aria-hidden="true"><i class="fa-solid fa-play"></i></span>
          </div>
          <div class="album-card-name">${escapeHtml(a.name)}</div>
          <div class="album-card-sub">${escapeHtml(a.artist || 'Various artists')} · ${a.songs.length} track${a.songs.length !== 1 ? 's' : ''}</div>
        </button>
      `).join('') + `
        <button type="button" class="album-card album-card-more" data-open-home-albums title="See all albums">
          <div class="album-card-more-art"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></div>
          <div class="album-card-name">See all</div>
          <div class="album-card-sub">${albums.length} album${albums.length !== 1 ? 's' : ''}</div>
        </button>
      `;
    }

    export function renderHomeFilms(){
      const rail = $('homeFilmsRail');
      const head = $('homeFilmsHead');
      if(!rail || !head) return;
      if(!state.songs || !state.songs.length){
        if(state.catalogLoading){
          if(filmsRailKey === 'loading') return;
          filmsRailKey = 'loading';
          head.style.display = '';
          rail.style.display = '';
          if(!rail.querySelector('.skeleton-block')) rail.innerHTML = Array.from({length: 8}, () => albumSkeleton).join('');
          return;
        }
        filmsRailKey = 'empty';
        head.style.display = 'none';
        rail.style.display = 'none';
        rail.innerHTML = '';
        return;
      }
      const films = getFilmGroups();
      if(!films.length){
        if(filmsRailKey === 'empty') return;
        filmsRailKey = 'empty';
        head.style.display = 'none';
        rail.style.display = 'none';
        rail.innerHTML = '';
        return;
      }
      const shown = films.slice(0, 16);
      const key = shown.map(f => f.name + '|' + f.artist + '|' + f.cover + '|' + f.songs.length).join('~') + '|all:' + films.length;
      if(key === filmsRailKey) return;
      filmsRailKey = key;
      head.style.display = '';
      rail.style.display = '';
      rail.innerHTML = shown.map(f => `
        <button type="button" class="album-card" data-open-film="${escapeHtml(f.name)}" title="${escapeHtml(f.name)}">
          <div class="album-card-art">
            <img src="${escapeHtml(f.cover || DEFAULT_COVER)}" alt="${escapeHtml(f.name)}" loading="lazy" decoding="async">
            <span class="album-card-play" aria-hidden="true"><i class="fa-solid fa-play"></i></span>
          </div>
          <div class="album-card-name">${escapeHtml(f.name)}</div>
          <div class="album-card-sub">${escapeHtml(f.artist || 'Various artists')} · ${f.songs.length} track${f.songs.length !== 1 ? 's' : ''}</div>
        </button>
      `).join('') + `
        <button type="button" class="album-card album-card-more" data-open-home-films title="See all films">
          <div class="album-card-more-art"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></div>
          <div class="album-card-name">See all</div>
          <div class="album-card-sub">${films.length} film${films.length !== 1 ? 's' : ''}</div>
        </button>
      `;
    }

    /* New in 2026: albums released this year, else songs tagged 2026. */
    let newReleasesKey = '';
    export function renderHomeNewReleases(){
      const rail = $('homeNewReleasesRail');
      const head = $('homeNewReleasesHead');
      if(!rail || !head) return;
      if(!state.songs || !state.songs.length){
        if(state.catalogLoading){
          if(newReleasesKey === 'loading') return;
          newReleasesKey = 'loading';
          head.style.display = ''; rail.style.display = '';
          if(!rail.querySelector('.skeleton-block')) rail.innerHTML = Array.from({length: 8}, () => albumSkeleton).join('');
          return;
        }
        newReleasesKey = 'empty'; head.style.display = 'none'; rail.style.display = 'none'; rail.innerHTML = ''; return;
      }
      const albums = getAlbumGroups().filter((album) => {
        const year = Number((String(album.year || '').match(/(?:19|20)\d{2}/) || [])[0]);
        return year === 2026;
      });
      const songs = albums.length ? [] : state.songs.filter((song: any) => String(song.year || '').includes('2026') && !song.isWebResult);
      if(!albums.length && !songs.length){
        if(newReleasesKey === 'empty') return;
        newReleasesKey = 'empty'; head.style.display = 'none'; rail.style.display = 'none'; rail.innerHTML = ''; return;
      }
      const key = (albums.length
        ? albums.slice(0, 16).map(a => a.name + '|' + a.cover + '|' + a.songs.length).join('~')
        : songs.slice(0, 16).map((s: any) => s.id + '|' + s.img + '|' + s.title).join('~')) + '|n:' + (albums.length || songs.length);
      if(key === newReleasesKey) return;
      newReleasesKey = key;
      head.style.display = ''; rail.style.display = '';
      rail.innerHTML = albums.length
        ? albums.slice(0, 16).map(a => `
          <button type="button" class="album-card" data-open-album="${escapeHtml(a.name)}" title="${escapeHtml(a.name)}">
            <div class="album-card-art"><img src="${escapeHtml(a.cover || DEFAULT_COVER)}" alt="${escapeHtml(a.name)}" loading="lazy" decoding="async"><span class="album-card-play" aria-hidden="true"><i class="fa-solid fa-play"></i></span></div>
            <div class="album-card-name">${escapeHtml(a.name)}</div>
            <div class="album-card-sub">${escapeHtml(a.artist || 'Various artists')} · ${escapeHtml(a.year || '2026')}</div>
          </button>`).join('')
        : songs.slice(0, 16).map((song: any) => `
          <button type="button" class="album-card" data-play-song-id="${escapeHtml(song.id)}" title="${escapeHtml(song.title || '')}">
            <div class="album-card-art"><img src="${escapeHtml(song.img || DEFAULT_COVER)}" alt="${escapeHtml(song.title || '')}" loading="lazy" decoding="async"><span class="album-card-play" aria-hidden="true"><i class="fa-solid fa-play"></i></span></div>
            <div class="album-card-name">${escapeHtml(song.title || 'Untitled')}</div>
            <div class="album-card-sub">${escapeHtml(song.artist || 'Unknown artist')} · 2026</div>
          </button>`).join('');
    }

    /* Languages rail: one card per language playlist built from the library. */
    let languagesKey = '';
    export function renderHomeLanguages(){
      const rail = $('homeLanguagesRail');
      const head = $('homeLanguagesHead');
      if(!rail || !head) return;
      const languages = getSmartPlaylists().filter((playlist) => playlist.subtitle.startsWith('Language ·'));
      if(!languages.length){
        if(languagesKey === 'empty') return;
        languagesKey = 'empty'; head.style.display = 'none'; rail.style.display = 'none'; rail.innerHTML = ''; return;
      }
      const key = languages.map(p => p.id + '|' + p.songs.length + '|' + p.cover).join('~');
      if(key === languagesKey) return;
      languagesKey = key;
      head.style.display = ''; rail.style.display = '';
      rail.innerHTML = languages.map(p => `
        <button type="button" class="album-card language-card" data-smart-playlist="${escapeHtml(p.id)}" title="${escapeHtml(p.title)}">
          <div class="album-card-art"><img src="${escapeHtml(p.cover || p.covers[0] || DEFAULT_COVER)}" alt="${escapeHtml(p.title)}" loading="lazy" decoding="async"><span class="album-card-play" aria-hidden="true"><i class="fa-solid fa-play"></i></span></div>
          <div class="album-card-name">${escapeHtml(p.title)}</div>
          <div class="album-card-sub">Language · ${p.songs.length} song${p.songs.length === 1 ? '' : 's'}</div>
        </button>`).join('');
    }

    /* Music videos rail: YouTube music videos only, never library songs.
       Links picked in the admin panel come first; top language hits fill the
       rest. A card opens the video inside the Aura player in Video view. */
    let videosKey = '';
    interface VideoRailItem {
      key: string; videoId: string; title: string; artist: string; meta: string; image: string;
    }
    function videoRailItems(): VideoRailItem[] {
      const items: VideoRailItem[] = [];
      const seen = new Set<string>();
      const add = (videoId: string, title: string, artist: string, meta: string) => {
        const id = String(videoId || '').trim();
        if (!/^[A-Za-z0-9_-]{11}$/.test(id) || seen.has(id)) return;
        seen.add(id);
        const cleanArtist = String(artist || '').trim() || 'YouTube';
        items.push({
          key: 'yt:' + id,
          videoId: id,
          title: String(title || '').trim() || id,
          artist: cleanArtist,
          meta: meta || cleanArtist,
          image: videoThumbUrl(id),
        });
      };
      for (const picked of readFeaturedVideos()) {
        add(picked.id, picked.title, picked.artist, String(picked.artist || '').trim() || 'YouTube');
      }
      for (const video of TOP_LANGUAGE_VIDEOS) {
        add(video.id, video.title, video.artist, [video.artist, video.language, video.views].filter(Boolean).join(' · '));
      }
      return items.slice(0, 24);
    }

    let homeVideoQueue: VideoRailItem[] = [];
    let homeVideoQueueIndex = -1;
    function playHomeVideo(item: VideoRailItem, queue: VideoRailItem[], index: number): void {
      if (!/^[A-Za-z0-9_-]{11}$/.test(item.videoId)) return;
      homeVideoQueue = queue;
      homeVideoQueueIndex = index;
      const song = {
        id: `youtube-${item.videoId}`, videoId: item.videoId, title: item.title, artist: item.artist,
        img: item.image, url: '', favorite: false, isLocal: false, missing: false,
        isYouTube: true, isWebResult: true, duration: 0,
      };
      void playYouTubeInsideAura(item.videoId, item.title, item.image, false, true, song, 'video');
    }
    /* The player asks this hook when a web video ends, so Play all moves to
       the next home video. After the last one, library playback resumes. */
    (globalThis as any).__auraHomeVideoNext = () => {
      const current = homeVideoQueue[homeVideoQueueIndex];
      if (!current || auraYTVideoId !== current.videoId) {
        homeVideoQueue = [];
        homeVideoQueueIndex = -1;
        return false;
      }
      const next = homeVideoQueueIndex + 1;
      if (next >= homeVideoQueue.length) {
        homeVideoQueue = [];
        homeVideoQueueIndex = -1;
        return false;
      }
      playHomeVideo(homeVideoQueue[next], homeVideoQueue, next);
      return true;
    };
    export function renderHomeVideos(){
      const rail = $('homeVideosRail');
      const head = $('homeVideosHead');
      if(!rail || !head) return;
      const videos = videoRailItems();
      if(!videos.length){
        if(state.catalogLoading){
          if(videosKey === 'loading') return;
          videosKey = 'loading';
          head.style.display = ''; rail.style.display = '';
          if(!rail.querySelector('.skeleton-block')) rail.innerHTML = Array.from({length: 4}, () => `<div class="album-card video-card" aria-hidden="true"><div class="album-card-art skeleton-block"></div><div class="album-card-name skeleton-block skeleton-line" style="width:72%;margin-top:10px"></div><div class="album-card-sub skeleton-block skeleton-line short" style="width:40%;margin-top:6px"></div></div>`).join('');
          return;
        }
        if(videosKey === 'empty') return;
        videosKey = 'empty'; head.style.display = 'none'; rail.style.display = 'none'; rail.innerHTML = ''; return;
      }
      const key = videos.map(v => v.key + '|' + v.image + '|' + v.title + '|' + v.meta).join('~');
      if(key === videosKey) return;
      videosKey = key;
      head.style.display = ''; rail.style.display = '';
      rail.innerHTML = videos.map(v => `
        <button type="button" class="album-card video-card" data-play-video-id="${escapeHtml(v.videoId)}" data-video-title="${escapeHtml(v.title)}" data-video-artist="${escapeHtml(v.artist)}" data-video-image="${escapeHtml(v.image)}" title="${escapeHtml(v.title)}">
          <div class="album-card-art">
            <img src="${escapeHtml(v.image)}" alt="${escapeHtml(v.title)}" loading="lazy" decoding="async">
            <span class="video-card-play" aria-hidden="true"><i class="fa-solid fa-play"></i></span>
          </div>
          <div class="album-card-name">${escapeHtml(v.title)}</div>
          <div class="album-card-sub">${escapeHtml(v.meta)}</div>
        </button>`).join('');
    }

    export function scrollHomeFilms(direction: number){
      const rail = $('homeFilmsRail');
      if(!rail) return;
      rail.scrollBy({ left: direction * Math.max(rail.clientWidth * 0.8, 220), behavior: 'smooth' });
    }

    export function openHomeFilms(){
      goTab('tabLibrary');
      setLibView('films');
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    export function openFilmDetail(filmName: string){
      const film = getFilmGroups().find(f => f.name === filmName);
      if(!film) return;
      openFilmName = film.name;
      openAlbumName = '';
      filmsReturnScroll = window.scrollY;
      const mainView = $('homeMainView');
      const artistsView = $('homeArtistsView');
      const artistDetail = $('homeArtistDetailView');
      const albumDetail = $('homeAlbumDetailView');
      const collectionView = $('homeCollectionView');
      $('tabHome')?.classList.add('artist-detail-open', 'album-detail-open');
      if(mainView) mainView.style.display = 'none';
      if(artistsView) artistsView.style.display = 'none';
      if(artistDetail) artistDetail.style.display = 'none';
      if(collectionView) collectionView.style.display = 'none';
      if(albumDetail) albumDetail.style.display = 'block';
      if(albumDetail) renderAlbumPage(albumDetail, film, { prefix: 'film', onBack: closeFilmDetail, backLabel: 'Back' });
      goTab('tabHome');
      window.scrollTo({ top: 0, behavior: 'instant' });
      $('filmName')?.focus({ preventScroll: true });
    }

    export function closeFilmDetail(){
      openFilmName = '';
      const back = filmsReturnScroll;
      showDefaultHomeView();
      requestAnimationFrame(() => window.scrollTo({ top: back, behavior: 'instant' }));
    }

    export function scrollHomeAlbums(direction: number){
      const rail = $('homeAlbumsRail');
      if(!rail) return;
      rail.scrollBy({ left: direction * Math.max(rail.clientWidth * 0.8, 220), behavior: 'smooth' });
    }

    export function openHomeAlbums(){
      goTab('tabLibrary');
      setLibView('albums');
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    export function openLibraryTracks(){
      goTab('tabLibrary');
      setLibView('tracks');
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    /* Favorites and Recent used to filter Quick picks in place. Each pill is
       its own page now, with the full list, Play all and Shuffle. */
    export function openHomeCollection(kind: string){
      const view = $('homeCollectionView');
      if(!view) return;
      const isFavorites = kind === 'favorites';
      const songs = isFavorites
        ? state.songs.filter((song: any) => song.favorite && !song.isWebResult)
        : state.recentlyPlayed
          .map((recent: any) => state.songs.find((song: any) => String(song.id) === String(recent.id)))
          .filter((song: any) => song && !song.isWebResult);
      const title = isFavorites ? 'Favorites' : 'Recently played';
      const mainView = $('homeMainView');
      const artistsView = $('homeArtistsView');
      const detailView = $('homeArtistDetailView');
      const albumDetail = $('homeAlbumDetailView');
      $('tabHome')?.classList.remove('artist-detail-open', 'album-detail-open');
      if(mainView) mainView.style.display = 'none';
      if(artistsView) artistsView.style.display = 'none';
      if(detailView) detailView.style.display = 'none';
      if(albumDetail) albumDetail.style.display = 'none';
      view.style.display = 'block';
      view.innerHTML = `<div class="home-collection-head">
        <button type="button" class="app-back-btn home-collection-back" data-home-collection-back aria-label="Back to Home"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span>Back</span></button>
        <div class="home-collection-title-wrap"><h2 class="home-collection-title">${title}</h2><p class="home-collection-sub">${songs.length} song${songs.length === 1 ? '' : 's'}</p></div>
        <div class="home-collection-actions">
          <button type="button" class="ytm-play-all-btn" data-home-collection-play ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-play" aria-hidden="true"></i> Play all</button>
          <button type="button" class="ytm-play-all-btn" data-home-collection-shuffle ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-shuffle" aria-hidden="true"></i> Shuffle</button>
        </div>
      </div>
      ${songs.length
        ? `<div class="song-list">${songs.map((song: any) => songItemHTML(song, undefined, undefined, 'data-play-collection-song')).join('')}</div>`
        : `<p class="home-empty">${isFavorites ? 'No favorite songs yet. Tap the heart on a song to add it.' : 'No recently played songs yet.'}</p>`}`;
      view.querySelector('[data-home-collection-back]')?.addEventListener('click', () => {
        showDefaultHomeView();
        const allChip = $('homeAllChip');
        if(allChip){
          document.querySelectorAll('#ytmMoodChips .ytm-chip').forEach(c => c.classList.remove('active'));
          allChip.classList.add('active');
        }
        currentMood = 'all';
        currentQuickPage = 0;
        renderQuickPicks();
        syncHomeChipPill(false);
      });
      view.querySelector('[data-home-collection-play]')?.addEventListener('click', () => {
        if(songs.length) playTrackSequence(songs.map((song: any) => song.id), { source: 'library', label: title, startId: songs[0].id, shuffle: false });
      });
      view.querySelector('[data-home-collection-shuffle]')?.addEventListener('click', () => {
        if(!songs.length) return;
        const first = songs[Math.floor(Math.random() * songs.length)];
        playTrackSequence(songs.map((song: any) => song.id), { source: 'library', label: title, startId: first.id, shuffle: true });
      });
      view.querySelectorAll<HTMLElement>('[data-play-collection-song]').forEach((button) => {
        button.onclick = () => {
          const song = songs.find((item: any) => String(item.id) === String(button.dataset.playCollectionSong)) || songs[0];
          if(song) playTrackSequence(songs.map((item: any) => item.id), { source: 'library', label: title, startId: song.id, shuffle: false });
        };
      });
    }

    /* "Made for you": auto playlists (language hits, moods and top hits) live
       on Home. They are not saved, so each render reflects the library now. */
    let smartPlaylistsKey = '';
    export function renderHomeSmartPlaylists(){
      const host = $('homeSmartPlaylists');
      if(!host) return;
      const smart = getSmartPlaylists();
      const key = smart.map(p => p.id + ':' + p.songs.length + ':' + p.covers.join(',') + ':' + p.songs.slice(0, 3).map(s => s.id).join(',')).join('|');
      if(key === smartPlaylistsKey) return;
      smartPlaylistsKey = key;
      host.hidden = !smart.length;
      host.innerHTML = smart.length ? smartPlaylistsMarkup(smart) : '';
    }

    /* Open one auto playlist inside Home. Back returns to the Home feed. */
    export function openHomeSmartPlaylist(id: string){
      const view = $('homeCollectionView');
      const smart = findSmartPlaylist(id);
      if(!view || !smart) return;
      const songs = smart.songs;
      const mainView = $('homeMainView');
      const artistsView = $('homeArtistsView');
      const detailView = $('homeArtistDetailView');
      const albumDetail = $('homeAlbumDetailView');
      $('tabHome')?.classList.remove('artist-detail-open', 'album-detail-open');
      if(mainView) mainView.style.display = 'none';
      if(artistsView) artistsView.style.display = 'none';
      if(detailView) detailView.style.display = 'none';
      if(albumDetail) albumDetail.style.display = 'none';
      view.style.display = 'block';
      const smartCover = smart.cover || String(songs.find((song: any) => song?.img)?.img || '');
      view.innerHTML = `<div class="home-ambient" aria-hidden="true"></div><button type="button" class="app-back-btn home-collection-back" data-smart-back aria-label="Back to Home"><i class="fa-solid fa-arrow-left" aria-hidden="true"></i><span>Back</span></button>
        <div class="pl-hero home-smart-hero">
          ${smartCover ? `<div class="pl-hero-glow" aria-hidden="true"><img src="${escapeHtml(smartCover)}" alt="" loading="lazy" decoding="async"></div>` : ''}
          <div class="pl-cover pl-hero-cover playlist-cover-single playlist-cover-photo" aria-hidden="true">${smartCover
            ? `<img src="${escapeHtml(smartCover)}" alt="" loading="lazy" decoding="async">`
            : '<span><i class="fa-solid fa-music"></i></span>'}</div>
          <h2 class="pl-name">${escapeHtml(smart.title)}</h2>
          <p class="pl-pill">${escapeHtml(smartPlaylistMeta(smart))}</p>
          <div class="pl-actions">
            <button type="button" class="pl-action-save" data-save-home-smart aria-label="Save ${escapeHtml(smart.title)} to your playlists" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-floppy-disk" aria-hidden="true"></i><span>Save</span></button>
            <button type="button" class="pl-action-play" data-smart-play aria-label="Play ${escapeHtml(smart.title)}" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-play" aria-hidden="true"></i><span>Play</span></button>
            <button type="button" class="pl-action-round" data-smart-shuffle aria-label="Shuffle ${escapeHtml(smart.title)}" title="Shuffle" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-shuffle" aria-hidden="true"></i></button>
            <button type="button" class="pl-action-round" data-smart-share aria-label="Share ${escapeHtml(smart.title)}" title="Share" ${songs.length ? '' : 'disabled'}><i class="fa-solid fa-share-nodes" aria-hidden="true"></i></button>
          </div>
          <p class="pl-hero-desc">${escapeHtml(smart.description)}</p>
        </div>
        ${songs.length
          ? `<div class="song-list">${songs.map((song: any) => songItemHTML(song, undefined, undefined, 'data-play-smart-song')).join('')}</div>`
          : '<p class="home-empty">No songs match this playlist yet.</p>'}`;
      view.querySelector('[data-smart-back]')?.addEventListener('click', () => {
        showDefaultHomeView();
        const allChip = $('homeAllChip');
        if(allChip){
          document.querySelectorAll('#ytmMoodChips .ytm-chip').forEach(c => c.classList.remove('active'));
          allChip.classList.add('active');
        }
        currentMood = 'all';
        currentQuickPage = 0;
        renderQuickPicks();
        syncHomeChipPill(false);
      });
      view.querySelector('[data-smart-play]')?.addEventListener('click', () => {
        if(songs.length) playTrackSequence(songs.map((song: any) => song.id), { source: 'library', collectionId: smart.id, label: smart.title, startId: songs[0].id, shuffle: false });
      });
      view.querySelector('[data-smart-shuffle]')?.addEventListener('click', () => {
        if(!songs.length) return;
        const first = songs[Math.floor(Math.random() * songs.length)];
        playTrackSequence(songs.map((song: any) => song.id), { source: 'library', collectionId: smart.id, label: smart.title, startId: first.id, shuffle: true });
      });
      view.querySelector('[data-save-home-smart]')?.addEventListener('click', () => { void saveSmartPlaylist(smart.id); });
      view.querySelector('[data-smart-share]')?.addEventListener('click', () => shareSmartPlaylist(smart.id));
      view.querySelectorAll<HTMLElement>('[data-play-smart-song]').forEach((button) => {
        button.onclick = () => {
          const song = songs.find((item: any) => String(item.id) === String(button.dataset.playSmartSong)) || songs[0];
          if(song) playTrackSequence(songs.map((item: any) => item.id), { source: 'library', collectionId: smart.id, label: smart.title, startId: song.id, shuffle: false });
        };
      });
      window.scrollTo({ top: 0, behavior: 'instant' });
    }

    let openAlbumName = '';
    let openFilmName = '';
    let albumsReturnScroll = 0;
    let filmsReturnScroll = 0;
    function mountHomeAlbumDetail(album: AlbumEntry){
      const detailView = $('homeAlbumDetailView');
      if(detailView) renderAlbumPage(detailView, album, { prefix: 'album', onBack: closeAlbumDetail, backLabel: 'Back' });
    }

    /* Opening an album shows its sleeve and every track, like the artist page.
       Playing starts from the Play all / Shuffle buttons or any track row. */
    export function openAlbumDetail(albumName: string){
      const album = getAlbumGroups().find(a => a.name === albumName);
      if(!album) return;
      openAlbumName = album.name;
      openFilmName = '';
      albumsReturnScroll = window.scrollY;
      const mainView = $('homeMainView');
      const artistsView = $('homeArtistsView');
      const artistDetail = $('homeArtistDetailView');
      const albumDetail = $('homeAlbumDetailView');
      $('tabHome')?.classList.add('artist-detail-open', 'album-detail-open');
      if(mainView) mainView.style.display = 'none';
      if(artistsView) artistsView.style.display = 'none';
      if(artistDetail) artistDetail.style.display = 'none';
      const collectionView = $('homeCollectionView');
      if(collectionView) collectionView.style.display = 'none';
      if(albumDetail) albumDetail.style.display = 'block';
      mountHomeAlbumDetail(album);
      goTab('tabHome');
      window.scrollTo({ top: 0, behavior: 'instant' });
      $('albumName')?.focus({ preventScroll: true });
    }

    export function closeAlbumDetail(){
      openAlbumName = '';
      const back = albumsReturnScroll;
      showDefaultHomeView();
      requestAnimationFrame(() => window.scrollTo({ top: back, behavior: 'instant' }));
    }

    /* Actual library collections, not speculative mood recommendations. */
    let currentMood = 'all';
    let currentQuickPage = 0;

    /* Every play calls updateLibCount(), which rebuilds the home rails on the
       next frame. Re-creating ~30 <img> nodes for identical content made the
       page flash and re-decode artwork, so each rail compares a cheap
       signature first and only writes the DOM when something actually changed. */
    let quickPicksKey = '';
    let quickPickOrder: string[] = [];
    let artistsShelfKey = '';
    let spotlightKey = '';

    /* Quick picks shows one short page at a time, so the feed below stays
       close enough to reach without a long scroll. */
    const QUICK_PICKS_PAGE_SIZE = 5;
    /* Desktop shows a 4 x 3 grid: 11 songs plus the See all card. */
    function quickPageSize(): number {
      return typeof window !== 'undefined' && window.matchMedia('(min-width: 900px)').matches ? 11 : QUICK_PICKS_PAGE_SIZE;
    }

    /* A heart tap changes one boolean. Rebuilding the picks, the artist shelf
       and 493 library rows for it is what made favouriting feel sticky, so the
       visible hearts are patched in place (library.ts) and only the tiles whose
       text/count depends on favourites are refreshed here. */
    export function refreshFavoriteChrome(){
      updateDesktopHeroStats();
      const sub = document.querySelector<HTMLElement>('#quickGrid .quick-tile:first-child .qt-sub');
      if (sub) {
        const count = state.songs.filter(s => s.favorite).length;
        sub.textContent = `${count} track${count !== 1 ? 's' : ''}`;
      }
      if (currentMood === 'favorites') renderQuickPicks();
    }

    /* The ids on screen in Quick picks right now. Home's "From your library"
       preview uses this to show a different set of tracks instead of repeating
       the same tracks on the same page. */
    function quickPicksPool(): any[] {
      let pool = state.songs.filter((song) => !song.missing && !song.isWebResult);
      if (currentMood === 'favorites') pool = pool.filter((song) => song.favorite);
      if (currentMood === 'recent') pool = state.recentlyPlayed.map((recent) => pool.find((song) => String(song.id) === String(recent.id))).filter(Boolean);
      return arrangeQuickPool(pool);
    }

    /* The order is shuffled once per page load, so a reload gives a different
       Quick picks page while navigation inside the session stays stable. */
    function arrangeQuickPool(pool: any[]): any[] {
      if (!quickPickOrder.length) return pool;
      const byId = new Map(pool.map((song) => [String(song.id), song]));
      const arranged: any[] = [];
      const seen = new Set<string>();
      for (const id of quickPickOrder) {
        const song = byId.get(id);
        if (song && !seen.has(id)) { arranged.push(song); seen.add(id); }
      }
      for (const song of pool) {
        const id = String(song.id);
        if (!seen.has(id)) { arranged.push(song); seen.add(id); }
      }
      return arranged;
    }

    export function quickPicksIds(): Set<string> {
      if (!quickPickOrder.length && state.songs.length) {
        quickPickOrder = shuffle(state.songs.filter((song) => !song.missing && !song.isWebResult)).map((song) => String(song.id));
      }
      const pool = quickPicksPool();
      const pageSize = quickPageSize();
      const totalPages = Math.max(1, Math.ceil(pool.length / pageSize));
      const page = currentQuickPage >= totalPages ? 0 : currentQuickPage;
      return new Set(pool.slice(page * pageSize, page * pageSize + pageSize).map((song) => String(song.id)));
    }

    export function renderQuickPicks(page?: number){
      const container = $('ytmQuickGrid');
      if(!container) return;
      if(!state.songs || !state.songs.length){
        /* A cold visit has no catalogue yet. Saying "no tracks" there read as a
           broken library for the seconds before the first response, so paint
           the shape of the rail instead and let the real cards replace it. */
        if(state.catalogLoading){
          if(quickPicksKey === 'loading') return;
          quickPicksKey = 'loading';
          /* index.html ships the same skeleton markup so the rail is already
             on screen when the splash dissolves; only fill an empty rail. */
          if(container.querySelector('.skeleton-block')) return;
          container.innerHTML = Array.from({length: QUICK_PICKS_PAGE_SIZE}, () => `
            <div class="ytm-track-card" aria-hidden="true">
              <div class="ytm-track-art skeleton-block"></div>
              <div class="ytm-track-info">
                <div class="skeleton-block skeleton-line"></div>
                <div class="skeleton-block skeleton-line short"></div>
              </div>
            </div>`).join('');
          return;
        }
        if(quickPicksKey === 'empty') return;
        quickPicksKey = 'empty';
        container.innerHTML = '<p class="home-empty">No library tracks are available yet. Add local audio or check the catalogue connection.</p>';
        return;
      }

      let pool = state.songs.filter((song) => !song.missing && !song.isWebResult);
      if (currentMood === 'favorites') pool = pool.filter((song) => song.favorite);
      if (currentMood === 'recent') pool = state.recentlyPlayed.map((recent) => pool.find((song) => String(song.id) === String(recent.id))).filter(Boolean);
      if (!pool.length) {
        if(quickPicksKey === 'none') return;
        quickPicksKey = 'none';
        container.innerHTML = '<p class="home-empty">No tracks in this collection yet. Choose All or add a favorite from your library.</p>'; return;
      }

      /* First render of this page load picks a fresh random order; later
         renders keep it so the rail does not reshuffle under the listener. */
      if (!quickPickOrder.length) quickPickOrder = shuffle(pool).map((song) => String(song.id));
      pool = arrangeQuickPool(pool);

      const pageSize = quickPageSize();
      const totalPages = Math.max(1, Math.ceil(pool.length / pageSize));
      if(typeof page === 'number') currentQuickPage = ((page % totalPages) + totalPages) % totalPages;
      if(currentQuickPage >= totalPages) currentQuickPage = 0;

      const start = currentQuickPage * pageSize;
      const slice = pool.slice(start, start + pageSize);
      const nextKey = currentMood + '|' + currentQuickPage + '|' + state.currentIndex + '|' + (state.isPlaying ? 1 : 0) + '|' + pool.length + '|' + pageSize + '|' + slice.map(s => s.id).join(',');
      if (nextKey === quickPicksKey) return;
      quickPicksKey = nextKey;

      const html = slice.map(s => {
        const globalIdx = state.songs.findIndex(x => x.id === s.id);
        const isPlaying = state.currentIndex === globalIdx && state.isPlaying;
        return `
          <div class="ytm-track-card ${isPlaying ? 'is-playing' : ''}" role="button" tabindex="0" data-play-song-id="${escapeHtml(s.id)}" title="${escapeHtml(s.title || '')}">
            <div class="ytm-track-art">
              <img src="${escapeHtml(s.img || DEFAULT_COVER)}" alt="" loading="lazy" decoding="async">
              <div class="ytm-play-hover">
                <i class="fa-solid ${isPlaying ? 'fa-pause' : 'fa-play'}"></i>
              </div>
            </div>
            <div class="ytm-track-info">
              <div class="ytm-track-title">${escapeHtml(s.title || 'Untitled Track')}</div>
              <div class="ytm-track-artist">${escapeHtml(s.artist || 'Unknown Artist')}</div>
            </div>
          </div>
        `;
      }).join('');

      const seeAllTarget = currentMood === 'favorites' || currentMood === 'recent'
        ? `data-open-search-category="${currentMood}"`
        : 'data-open-library-tracks';
      container.innerHTML = html + `
        <button type="button" class="ytm-track-card ytm-track-card-more" ${seeAllTarget} title="See all songs">
          <div class="ytm-track-art ytm-track-more-art" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></div>
          <div class="ytm-track-info">
            <div class="ytm-track-title">See all</div>
            <div class="ytm-track-artist">${pool.length} song${pool.length !== 1 ? 's' : ''}</div>
          </div>
        </button>
      `;
    }

    /* The white pill behind the chosen Home chip: one element that slides and
       resizes from the old chip to the new one instead of repainting both. */
    export function syncHomeChipPill(animate = true){
      const bar = $('ytmMoodChips');
      const pill = $('homeChipPill');
      if(!bar || !pill) return;
      const active = bar.querySelector<HTMLElement>('.ytm-chip.active');
      if(!active || !active.offsetWidth){ pill.style.opacity = '0'; return; }
      pill.style.opacity = '1';
      pill.style.transition = animate
        ? 'left .26s cubic-bezier(.3,.9,.3,1), width .26s cubic-bezier(.3,.9,.3,1)'
        : 'none';
      pill.style.left = active.offsetLeft + 'px';
      pill.style.width = active.offsetWidth + 'px';
      if(animate && bar.scrollWidth > bar.clientWidth){
        bar.scrollTo({ left: active.offsetLeft - (bar.clientWidth - active.offsetWidth) / 2, behavior: 'smooth' });
      }
    }

    export function setupMoodChips(){
      const chips = document.querySelectorAll('#ytmMoodChips .ytm-chip');
      chips.forEach(chip => {
        chip.addEventListener('click', (e) => {
          const target = e.currentTarget as HTMLElement;
          /* Destination chips open another view. They are not moods, so they
             do not stay lit as the active filter. */
          if (target.dataset.destination === 'albums') { openHomeAlbums(); return; }
          if (target.dataset.destination === 'favorites' || target.dataset.destination === 'recent') {
            chips.forEach(c => c.classList.remove('active'));
            target.classList.add('active');
            syncHomeChipPill(true);
            openHomeCollection(target.dataset.destination);
            return;
          }
          chips.forEach(c => c.classList.remove('active'));
          target.classList.add('active');
          syncHomeChipPill(true);
          currentMood = target.dataset.mood || 'all';
          currentQuickPage = 0;
          if (currentMood === 'artists') {
            showArtistsView();
          } else {
            showDefaultHomeView();
            renderQuickPicks();
          }
        });
      });

      $('quickPrevBtn')?.addEventListener('click', () => {
        renderQuickPicks(currentQuickPage - 1);
      });
      $('quickNextBtn')?.addEventListener('click', () => {
        renderQuickPicks(currentQuickPage + 1);
      });

      const bar = $('ytmMoodChips');
      if(bar && typeof ResizeObserver !== 'undefined'){
        let pillRaf = 0;
        new ResizeObserver(() => {
          if(pillRaf) return;
          pillRaf = requestAnimationFrame(() => { pillRaf = 0; syncHomeChipPill(false); });
        }).observe(bar);
      }
      window.addEventListener('resize', () => syncHomeChipPill(false));
      const quickMq = window.matchMedia('(min-width: 900px)');
      quickMq.addEventListener('change', () => { currentQuickPage = 0; quickPicksKey = ''; renderQuickPicks(); });
      $('homePlusBtn')?.addEventListener('click', (event) => { event.preventDefault(); openHomePlusMenu(); });
      syncHomeChipPill(false);
      document.fonts?.ready.then(() => syncHomeChipPill(false));
    }

    /* The Home "+" button opens two clear choices instead of a bare modal. */
    function closeHomePlusMenu(){
      document.getElementById('homePlusMenu')?.remove();
      document.getElementById('homePlusBtn')?.setAttribute('aria-expanded', 'false');
      document.removeEventListener('click', onHomeMenuDocClick, true);
      document.removeEventListener('keydown', onHomeMenuKey);
      window.removeEventListener('scroll', closeHomePlusMenu, true);
    }
    function onHomeMenuKey(event: KeyboardEvent){ if(event.key === 'Escape') closeHomePlusMenu(); }
    function onHomeMenuDocClick(event: Event){ if(!(event.target as Element | null)?.closest('#homePlusMenu, #homePlusBtn')) closeHomePlusMenu(); }
    export function openHomePlusMenu(){
      const button = $('homePlusBtn');
      if(!button) return;
      if(document.getElementById('homePlusMenu')){ closeHomePlusMenu(); return; }
      const rect = button.getBoundingClientRect();
      const menu = document.createElement('div');
      menu.id = 'homePlusMenu';
      menu.className = 'home-plus-menu';
      menu.setAttribute('role', 'menu');
      menu.style.top = `${Math.round(rect.bottom + 8)}px`;
      menu.style.left = `${Math.round(Math.max(8, Math.min(rect.left, window.innerWidth - 252)))}px`;
      menu.innerHTML = `<a class="home-plus-item" role="menuitem" href="/rooms"><span class="home-plus-icon" aria-hidden="true"><i class="fa-solid fa-headphones"></i></span><span><b>Listen together</b><small>Share a room with friends</small></span></a>
        <button type="button" class="home-plus-item" role="menuitem" data-plus-create-playlist><span class="home-plus-icon" aria-hidden="true"><i class="fa-solid fa-bars-staggered"></i></span><span><b>Create playlist</b><small>Build a new collection</small></span></button>`;
      document.body.appendChild(menu);
      button.setAttribute('aria-expanded', 'true');
      menu.querySelector<HTMLElement>('[data-plus-create-playlist]')?.addEventListener('click', () => { closeHomePlusMenu(); (globalThis as any).openPlaylistModal?.(); });
      requestAnimationFrame(() => {
        document.addEventListener('click', onHomeMenuDocClick, true);
        document.addEventListener('keydown', onHomeMenuKey);
        window.addEventListener('scroll', closeHomePlusMenu, true);
      });
    }

    export interface ArtistDirectoryEntry extends ArtistPageEntry {
      count: number;
    }

    export async function getAllArtists(): Promise<ArtistDirectoryEntry[]> {
      const groups = getArtistGroups();
      return Promise.all(groups.map(async (group) => ({
        key: group.key, name: group.name, img: await artistPhotoFor(group.name, group.cover || DEFAULT_COVER),
        bio: group.bio, count: group.songs.length, songs: group.songs,
      })));
    }

    function artistForName(artists: ArtistDirectoryEntry[], name: string): ArtistDirectoryEntry | undefined {
      const match = artistMatchKey(name);
      return artists.find(artist => artist.name.toLowerCase() === name.toLowerCase()) ||
        artists.find(artist => match && (artistMatchKey(artist.key) === match || artistMatchKey(artist.name) === match));
    }

    export async function renderFeaturedArtistsShelf() {
      const shelf = $('homeFeaturedArtistsShelf');
      if (!shelf) return;
      const artists = await getAllArtists();
      if (!artists.length) {
        /* Same reasoning as the quick-picks rail: show the shelf's silhouette
           rather than a text placeholder that jumps when the data lands. */
        const stateKey = state.catalogLoading ? 'loading' : 'empty';
        if (artistsShelfKey === stateKey) return;
        artistsShelfKey = stateKey;
        if (stateKey === 'loading') {
          /* Already painted by the document; leave it alone. */
          if (shelf.querySelector('.skeleton-block')) return;
          shelf.innerHTML = Array.from({length: 8}, () => `
            <div class="ytm-artist-card" aria-hidden="true">
              <div class="ytm-artist-art-wrap skeleton-block"></div>
              <div class="ytm-artist-name skeleton-block skeleton-line" style="width:72%;margin-top:8px"></div>
              <div class="ytm-artist-sub skeleton-block skeleton-line short" style="width:40%;margin-top:6px"></div>
            </div>`).join('');
          return;
        }
        shelf.innerHTML = '<div style="color:var(--text-sub);padding:10px 0;font-size:13px">No artists yet.</div>';
        return;
      }

      const topArtists = artists.slice(0, 16);
      const key = topArtists.map(a => a.key + '|' + a.name + '|' + a.img + '|' + a.count).join('~') + '|all:' + artists.length;
      if (key === artistsShelfKey) return;
      artistsShelfKey = key;
      shelf.innerHTML = topArtists.map(a => `
        <button type="button" class="ytm-artist-card" data-open-artist="${escapeHtml(a.key)}" title="${escapeHtml(a.name)}">
          <div class="ytm-artist-art-wrap">
            <img class="ytm-artist-avatar" src="${escapeHtml(a.img)}" alt="${escapeHtml(a.name)}" loading="lazy" decoding="async">
            <div class="ytm-artist-play-overlay"><i class="fa-solid fa-play"></i></div>
          </div>
          <div class="ytm-artist-name">${escapeHtml(a.name)}</div>
          <div class="ytm-artist-sub">${a.count} song${a.count !== 1 ? 's' : ''}</div>
        </button>
      `).join('') + `
        <button type="button" class="ytm-artist-card ytm-artist-card-more" data-open-home-artists title="See all artists">
          <div class="ytm-artist-art-wrap ytm-artist-more-art" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></div>
          <div class="ytm-artist-name">See all</div>
          <div class="ytm-artist-sub">${artists.length} artist${artists.length !== 1 ? 's' : ''}</div>
        </button>
      `;
    }

    /* Songs by the artist favorites the listener chose. The section stays
       hidden while no artist is selected, so Home looks the same as before. */
    let favoriteArtistsKey = '';
    export function renderFavoriteArtistPicks() {
      const section = $('homeFavoriteArtistsSection');
      const rail = $('homeFavoriteArtistsRail');
      if (!section || !rail) return;
      const names = favoriteArtists();
      if (!names.length) {
        if (favoriteArtistsKey !== 'empty') {
          favoriteArtistsKey = 'empty';
          section.hidden = true;
          rail.innerHTML = '';
        }
        return;
      }
      const matches = new Set(names.map(artistMatchKey));
      const groups = getArtistGroups().filter((group) =>
        matches.has(artistMatchKey(group.name)) || [...group.names.keys()].some((name) => matches.has(artistMatchKey(name))));
      const seen = new Set<string>();
      const songs: any[] = [];
      for (const group of groups) {
        for (const song of group.songs) {
          if (!song || song.missing || song.isWebResult) continue;
          const id = String(song.id);
          if (seen.has(id)) continue;
          seen.add(id);
          songs.push(song);
        }
      }
      if (!songs.length) {
        favoriteArtistsKey = 'empty';
        section.hidden = true;
        rail.innerHTML = '';
        return;
      }
      songs.sort((a, b) => getPlayCount(b) - getPlayCount(a) || (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0));
      const shown = songs.slice(0, 24);
      const key = names.join('|') + '::' + shown.map((song) => song.id).join(',');
      if (key === favoriteArtistsKey) return;
      favoriteArtistsKey = key;
      section.hidden = false;
      const sub = $('homeFavoriteArtistsSub');
      if (sub) sub.textContent = names.length === 1
        ? `Songs by ${names[0]} from your library.`
        : `Songs by your ${names.length} favorite artists from your library.`;
      rail.innerHTML = shown.map((song) => `
        <button type="button" class="album-card" data-play-song-id="${escapeHtml(String(song.id))}" title="${escapeHtml(song.title || '')}">
          <div class="album-card-art"><img src="${escapeHtml(song.img || DEFAULT_COVER)}" alt="${escapeHtml(song.title || '')}" loading="lazy" decoding="async"><span class="album-card-play" aria-hidden="true"><i class="fa-solid fa-play"></i></span></div>
          <div class="album-card-name">${escapeHtml(song.title || 'Untitled')}</div>
          <div class="album-card-sub">${escapeHtml(song.artist || 'Unknown artist')}</div>
        </button>`).join('');
    }

    export async function renderArtistsFullGrid() {
      const grid = $('homeArtistsFullGrid');
      if (!grid) return;
      const artists = await getAllArtists();
      if (!artists.length) {
        grid.innerHTML = '<div style="color:var(--text-sub);padding:20px;font-size:14px">No artists found in library.</div>';
        return;
      }

      grid.innerHTML = artists.map(a => {
        const favorite = isFavoriteArtist(a.name);
        const label = `${favorite ? 'Remove' : 'Add'} ${a.name} ${favorite ? 'from' : 'to'} favorite artists`;
        return `<div class="ytm-artist-tile">
          <button type="button" class="ytm-artist-card grid-card" data-open-artist="${escapeHtml(a.key)}" title="${escapeHtml(a.name)}">
            <div class="ytm-artist-art-wrap">
              <img class="ytm-artist-avatar" src="${escapeHtml(a.img)}" alt="${escapeHtml(a.name)}" loading="lazy" decoding="async">
              <div class="ytm-artist-play-overlay"><i class="fa-solid fa-play"></i></div>
            </div>
            <div class="ytm-artist-name">${escapeHtml(a.name)}</div>
            <div class="ytm-artist-sub">${a.count} song${a.count !== 1 ? 's' : ''}</div>
          </button>
          <button type="button" class="artist-fav-btn${favorite ? ' active' : ''}" data-artist-fav="${escapeHtml(a.name)}" aria-pressed="${favorite}" aria-label="${label}" title="${favorite ? 'Remove from favorite artists' : 'Add to favorite artists'}"><i class="fa-${favorite ? 'solid' : 'regular'} fa-heart" aria-hidden="true"></i></button>
        </div>`;
      }).join('');
    }

    export function openHomeArtistsTab() {
      const chips = document.querySelectorAll('#ytmMoodChips .ytm-chip');
      chips.forEach(c => c.classList.remove('active'));
      const artistChip = $('homeArtistsChip');
      if (artistChip) artistChip.classList.add('active');
      syncHomeChipPill(true);
      showArtistsView();
    }

    export function showArtistsView() {
      const mainView = $('homeMainView');
      const artistsView = $('homeArtistsView');
      const detailView = $('homeArtistDetailView');
      const albumDetail = $('homeAlbumDetailView');
      const collectionView = $('homeCollectionView');
      $('tabHome')?.classList.remove('artist-detail-open', 'album-detail-open');
      if (mainView) mainView.style.display = 'none';
      if (detailView) detailView.style.display = 'none';
      if (albumDetail) albumDetail.style.display = 'none';
      if (collectionView) collectionView.style.display = 'none';
      if (artistsView) {
        artistsView.style.display = 'block';
        void renderArtistsFullGrid();
      }
    }

    export function showDefaultHomeView() {
      const mainView = $('homeMainView');
      const artistsView = $('homeArtistsView');
      const detailView = $('homeArtistDetailView');
      const albumDetail = $('homeAlbumDetailView');
      const collectionView = $('homeCollectionView');
      $('tabHome')?.classList.remove('artist-detail-open', 'album-detail-open');
      if (artistsView) artistsView.style.display = 'none';
      if (detailView) detailView.style.display = 'none';
      if (albumDetail) albumDetail.style.display = 'none';
      if (collectionView) collectionView.style.display = 'none';
      if (mainView) mainView.style.display = 'block';
    }

    export async function openArtistDetail(artistName: string) {
      const artists = await getAllArtists();
      const artist = artistForName(artists, artistName) || {
        key: artistName.toLowerCase().trim(),
        name: artistName,
        img: await artistPhotoFor(artistName, DEFAULT_COVER),
        count: 0,
        songs: state.songs.filter(s => (s.artist || '').toLowerCase().includes(artistName.toLowerCase()))
      };

      openAlbumName = '';
      const mainView = $('homeMainView');
      const artistsView = $('homeArtistsView');
      const detailView = $('homeArtistDetailView');
      const albumDetail = $('homeAlbumDetailView');
      $('tabHome')?.classList.remove('album-detail-open');
      $('tabHome')?.classList.add('artist-detail-open');
      const collectionView = $('homeCollectionView');
      if (mainView) mainView.style.display = 'none';
      if (artistsView) artistsView.style.display = 'none';
      if (albumDetail) albumDetail.style.display = 'none';
      if (collectionView) collectionView.style.display = 'none';
      if (detailView) detailView.style.display = 'block';

      if (detailView) renderArtistPage(detailView, artist, { prefix: 'artist', onBack: closeArtistDetail });
      goTab('tabHome');
      window.scrollTo({ top: 0, behavior: 'instant' });
      $('artistName')?.focus({ preventScroll: true });
    }

    export function closeArtistDetail() {
      openHomeArtistsTab();
      $('homeArtistsChip')?.focus({ preventScroll: true });
    }

    export async function playArtistSongs(artistName: string, shuffle = false, startId?: string) {
      const artists = await getAllArtists();
      const artist = artistForName(artists, artistName);
      if (!artist || !artist.songs.length) return;

      playArtistCollection(artist, shuffle, startId);
    }

    document.addEventListener('click', async (event) => {
      const target = event.target as Element;
      if (target.closest<HTMLElement>('[data-videos-play-all]')) {
        const items = videoRailItems();
        if (items.length) playHomeVideo(items[0], items, 0);
        return;
      }
      const videoButton = target.closest<HTMLElement>('[data-play-video-id]');
      if (videoButton) {
        const items = videoRailItems();
        const index = items.findIndex(item => item.videoId === videoButton.dataset.playVideoId);
        if (index >= 0) playHomeVideo(items[index], items, index);
        return;
      }
      const arrow = target.closest<HTMLElement>('[data-album-arrow]');
      if (arrow) { scrollHomeAlbums(Number(arrow.dataset.albumArrow) || 1); return; }
      const railArrow = target.closest<HTMLElement>('[data-rail-arrow]');
      if (railArrow) {
        const direction = Number(railArrow.dataset.railArrow) || 1;
        const targetId = railArrow.dataset.railTarget;
        const rail = targetId
          ? document.getElementById(targetId)
          : railArrow.closest<HTMLElement>('.artist-spotlight-block')?.querySelector<HTMLElement>('.recent-scroll');
        rail?.scrollBy({ left: direction * Math.max(rail.clientWidth * 0.8, 220), behavior: 'smooth' });
        return;
      }
      const smartButton = target.closest<HTMLElement>('[data-smart-playlist]');
      if (smartButton) { openHomeSmartPlaylist(smartButton.dataset.smartPlaylist || ''); return; }
      const albumButton = target.closest<HTMLElement>('[data-open-album]');
      if (albumButton) { openAlbumDetail(albumButton.dataset.openAlbum || ''); return; }
      if (target.closest<HTMLElement>('[data-open-home-albums]')) { openHomeAlbums(); return; }
      const filmButton = target.closest<HTMLElement>('[data-open-film]');
      if (filmButton) { openFilmDetail(filmButton.dataset.openFilm || ''); return; }
      if (target.closest<HTMLElement>('[data-open-home-films]')) { openHomeFilms(); return; }
      if (target.closest<HTMLElement>('[data-open-home-artists]')) { openHomeArtistsTab(); return; }
      if (target.closest<HTMLElement>('[data-open-library-tracks]')) { openLibraryTracks(); return; }
      const searchTarget = target.closest<HTMLElement>('[data-open-search-category]');
      if (searchTarget) { (globalThis as any).goToSearchCategory?.(searchTarget.dataset.openSearchCategory || 'all'); return; }
      const favoriteButton = target.closest<HTMLElement>('[data-artist-fav]');
      if (favoriteButton) { toggleFavoriteArtist(favoriteButton.dataset.artistFav || ''); return; }
      const button = target.closest<HTMLElement>('[data-open-artist]');
      if (!button) return;
      const artist = (await getAllArtists()).find(entry => entry.key === button.dataset.openArtist);
      if (artist) void openArtistDetail(artist.name);
    });

    window.addEventListener('aura:favorite-artists-changed', () => {
      favoriteArtistsKey = '';
      renderFavoriteArtistPicks();
    });

    window.addEventListener('aura:library-changed', async () => {
      const tab = $('tabHome');
      if (tab?.classList.contains('album-detail-open') && openFilmName) {
        const film = getFilmGroups().find(f => f.name === openFilmName);
        const albumDetail = $('homeAlbumDetailView');
        if (film && albumDetail) renderAlbumPage(albumDetail, film, { prefix: 'film', onBack: closeFilmDetail, backLabel: 'Back' });
        return;
      }
      if (tab?.classList.contains('album-detail-open') && openAlbumName) {
        const album = getAlbumGroups().find(a => a.name === openAlbumName);
        if (album) mountHomeAlbumDetail(album);
        return;
      }
      if (!tab?.classList.contains('artist-detail-open')) return;
      const name = $('artistName')?.textContent;
      const artist = (await getAllArtists()).find(entry => entry.name === name);
      if (artist) renderArtistPage($('homeArtistDetailView'), artist, { prefix: 'artist', onBack: closeArtistDetail });
    });

    if (typeof window !== 'undefined') {
      (window as any).openHomeArtistsTab = openHomeArtistsTab;
      (window as any).openArtistDetail = openArtistDetail;
      (window as any).closeArtistDetail = closeArtistDetail;
      (window as any).playArtistSongs = playArtistSongs;
      (window as any).openHomeAlbums = openHomeAlbums;
      (window as any).openAlbumDetail = openAlbumDetail;
      (window as any).closeAlbumDetail = closeAlbumDetail;
      (window as any).openHomeFilms = openHomeFilms;
      (window as any).openFilmDetail = openFilmDetail;
      (window as any).closeFilmDetail = closeFilmDetail;
      (window as any).openHomePlusMenu = openHomePlusMenu;
    }

    /* Spotlights use the same artist names and collections as the directory. */
    export function renderArtistSpotlight(){
      const artists = getArtistGroups().filter(group => group.songs.length >= 2);
      const container = $('artistSpotlightContainer');

      if(!artists.length){
        if(spotlightKey === 'empty') return;
        spotlightKey = 'empty';
        container.innerHTML=''; return;
      }

      // Each block is a horizontal rail that only ever shows the first few
      // cards before the user scrolls it. Rendering every song of every artist
      // built 334 <img> tags on a real library, and `loading="lazy"` does not
      // defer inside a horizontal scroller, so a phone fetched hundreds of
      // covers to show a rail it could only display ~3 cards of at a time.
      const RAIL_LIMIT = 10;
      const BLOCK_LIMIT = 6;

      const indexById = new Map<string, number>();
      state.songs.forEach((song, i) => indexById.set(String(song.id), i));
      const visible = artists.slice(0, BLOCK_LIMIT);
      const key = visible.map(g => g.key + '|' + g.cover + '|' + g.name + '|' + g.songs.length + '|' + g.songs.slice(0, RAIL_LIMIT).map(s => s.id).join(',')).join('~');
      if (key === spotlightKey) return;
      spotlightKey = key;
      container.innerHTML = visible.map((g:any)=>{
        const cards = g.songs.slice(0, RAIL_LIMIT).map(s=>{
          const idx = indexById.get(String(s.id)) ?? -1;
          if(idx < 0) return '';
          return `<div class="spotlight-card" role="button" tabindex="0" aria-label="Play ${escapeHtml(s.title||'')}${s.artist ? ' by ' + escapeHtml(s.artist) : ''}" data-play-song-id="${escapeHtml(s.id)}"><img src="${escapeHtml(s.img||DEFAULT_COVER)}" alt="" loading="lazy" decoding="async"><p class="sc-title">${escapeHtml(s.title)}</p><p class="sc-sub">${escapeHtml(s.artist)}</p></div>`;
        }).join('');
        const more = `<button type="button" class="spotlight-card spotlight-card-more" data-open-artist="${escapeHtml(g.key)}" title="See all songs by ${escapeHtml(g.name)}" aria-label="See all songs by ${escapeHtml(g.name)}">
          <span class="spotlight-card-more-art" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
          <p>See all</p>
          <p class="sc-sub">${g.songs.length} song${g.songs.length !== 1 ? 's' : ''}</p>
        </button>`;
        return `<div class="artist-spotlight-block" style="margin-bottom:24px">
          <div class="spotlight-header">
            <img class="spotlight-avatar" src="${escapeHtml(g.cover||DEFAULT_COVER)}" alt="" loading="lazy" decoding="async">
            <div class="spotlight-head-text"><p style="font-size:11px;color:var(--text-sub)">More from</p><p style="font-size:16px;font-weight:800">${escapeHtml(g.name)}</p></div>
            <div class="ytm-head-actions spotlight-actions">
              <button type="button" class="ytm-nav-chevron" data-rail-arrow="-1" title="Previous songs by ${escapeHtml(g.name)}" aria-label="Previous songs by ${escapeHtml(g.name)}"><i class="fa-solid fa-chevron-left" aria-hidden="true"></i></button>
              <button type="button" class="ytm-nav-chevron" data-rail-arrow="1" title="More songs by ${escapeHtml(g.name)}" aria-label="More songs by ${escapeHtml(g.name)}"><i class="fa-solid fa-chevron-right" aria-hidden="true"></i></button>
            </div>
          </div>
          <div class="recent-scroll">${cards}${more}</div>
        </div>`;
      }).join('');
    }

/* ===== 4646-4660 ===== */
    export let auraPickIds=[];
    export function renderAuraPicks(force?){
      const c=$('auraPicksScroll'); if(!c||typeof state.songs==='undefined') return;
      if(!state.songs.length && state.catalogLoading){
        /* index.html ships skeleton cards here too. */
        if(!c.querySelector('.skeleton-block')){
          c.innerHTML = Array.from({length: 8}, () => '<div class="aura-pick" aria-hidden="true"><div class="aura-pick-ph skeleton-block"></div></div>').join('');
        }
        return;
      }
      if(!state.songs.length){
        c.innerHTML = `<div class="aura-empty">
          <i class="fa-solid fa-compact-disc" aria-hidden="true"></i>
          <div><b>No picks yet</b><span>Your Aura library will appear here when the catalogue finishes loading.</span></div>
          <button type="button" class="aura-empty-btn" onclick="openSearch()">Find music</button>
        </div>`;
        return;
      }
      const valid=auraPickIds.filter(id=>state.songs.some(s=>s.id===id));
      /* Re-roll when the library grew (the rail is first painted with the
         cached/local tracks, before the remote catalogue arrives) or shrank. */
      const target = Math.min(8, state.songs.length);
      if(force || !valid.length || valid.length!==auraPickIds.length || auraPickIds.length < target){
        const pool=[...state.songs].sort(()=>Math.random()-.5).slice(0,8);
        auraPickIds=pool.map(s=>s.id);
      }
      c.innerHTML=auraPickIds.map(id=>{
        const i=state.songs.findIndex(s=>s.id===id), s=state.songs[i]; if(!s) return '';
        return `<div class="aura-pick" role="button" tabindex="0" aria-label="Play ${escapeHtml(s.title||'')}${s.artist ? ' by ' + escapeHtml(s.artist) : ''}" data-play-song-id="${escapeHtml(s.id)}"><img src="${escapeHtml(s.img||DEFAULT_COVER)}" alt="" loading="lazy" decoding="async"><span class="aura-pick-play"><i class="fa-solid fa-play"></i></span><div class="aura-pick-info"><b>${escapeHtml(s.title||'')}</b><span>${escapeHtml(s.artist||'')}</span></div></div>`;
      }).join('') + `<button type="button" class="aura-pick aura-pick-more" data-open-library-tracks title="See all songs">
        <span class="aura-pick-more-art" aria-hidden="true"><i class="fa-solid fa-chevron-right"></i></span>
        <b>See all</b>
        <span class="aura-pick-more-sub">${state.songs.length} song${state.songs.length !== 1 ? 's' : ''}</span>
      </button>`;
    }
    setTimeout(()=>renderAuraPicks(),0);

/* ===== 6288-6302 ===== */
    export function updateDesktopHeroStats(){
      const set=(id,val)=>{const el=document.getElementById(id);if(el)el.textContent=String(val);};
      set('desktopHeroTrackCount', Array.isArray(state.songs)?state.songs.length:0);
      set('desktopHeroFavCount', Array.isArray(state.songs)?state.songs.filter(s=>s.favorite).length:0);
      set('desktopHeroRecentCount', Array.isArray(state.recentlyPlayed)?state.recentlyPlayed.length:0);
    }
