import { renderLibraryIfStale, flushPlaybackHomeRefresh } from '../features/library';
import { loadRadioStations } from '../features/radio';
import { $ } from '../core/state';
/* ===== 3073-3074 ===== */
    /* Set while a tab switch is a side effect of opening search, so activating
       Home does not immediately close the panel it is about to open. */
    let keepSearchOnHome = false;
    export function goTab(tabId: string, keepSearch = false){
      /* "Search" is no longer a tab. Deep links and older call sites still ask
         for it, so route them to the Home search panel instead of a dead id. */
      if(tabId === 'tabSearch'){
        (globalThis as any).openSearch?.(true);
        return;
      }
      const desktop = document.querySelector(`.desktop-nav-btn[data-tab="${tabId}"]`);
      const mobile = document.querySelector(`.nav-bar .nav-btn[onclick*="'${tabId}'"]`);
      const b = window.matchMedia('(max-width:899px)').matches ? (mobile || desktop) : (desktop || mobile);
      keepSearchOnHome = keepSearch;
      navClick(b, tabId);
      keepSearchOnHome = false;
    }

/* Playlist pseudo-tab — activates a generated tab without touching nav highlight */
    export function showPlaylistTab(tabId: string){
      const tab=$(tabId);
      if(!tab) return;
      (globalThis as any).closeSearch?.(true);
      document.querySelectorAll('.tab-content').forEach(t=>t.classList.remove('active'));
      tab.classList.add('active');
      resetPageScroll();
      document.querySelectorAll('.desktop-nav-btn[data-tab], .nav-bar .nav-btn, .nav-fab').forEach(b=>{
        const on = (b as HTMLElement).dataset.tab === 'tabPlaylists' || (b as HTMLElement).id === 'navPlaylistsBtn';
        b.classList.toggle('active', on);
        if(on) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
      });
      const mobilePlaylists = document.getElementById('navPlaylistsBtn');
      const indicator = document.getElementById('navIndicator');
      if(indicator) indicator.style.opacity = '1';
      if(mobilePlaylists && window.matchMedia('(max-width:899px)').matches) moveNavIndicator(mobilePlaylists, true);
    }

/* ===== 4872-4924 ===== */
    setTimeout(()=>{
      const initial=document.querySelector('.nav-bar .nav-btn.active');
      if(initial) moveNavIndicator(initial,true);
      document.querySelectorAll('.nav-bar .nav-btn.active, .desktop-nav-btn.active[data-tab]').forEach(b => b.setAttribute('aria-current','page'));
    }, 0);

    export function moveNavIndicator(el, instant=false){
      const bar=$('mainNavBar'), indicator=$('navIndicator');
      if(!bar || !indicator || !el) return;
      /* The folded dock hides the indicator; measuring now would queue a wrong
         position for the next unfolding animation. */
      if(bar.closest('.mobile-dock')?.classList.contains('compact')) return;

      // Position the indicator relative to the actual tab button.
      // The indicator is anchored at top:0, so the measured button offset
      // is used directly. This prevents the previous double vertical offset.
      const br=bar.getBoundingClientRect();
      const er=el.getBoundingClientRect();
      const x=er.left-br.left;
      const y=er.top-br.top;
      const w=er.width;
      const h=er.height;

      const iw=Math.min(80, Math.max(58, w-6));
      const ih=Math.min(60, h);
      const xCentered=x + (w-iw)/2;
      const yCentered=y + (h-ih)/2;

      indicator.style.width=`${iw}px`;
      indicator.style.height=`${ih}px`;

      if(instant){
        indicator.style.transition='none';
        indicator.style.setProperty('--nav-indicator-x', `${xCentered}px`);
        indicator.style.setProperty('--nav-indicator-y', `${yCentered}px`);
        indicator.offsetHeight;
        indicator.style.transition='';
      }else{
        indicator.style.setProperty('--nav-indicator-x', `${xCentered}px`);
        indicator.style.setProperty('--nav-indicator-y', `${yCentered}px`);
      }
    }

    function resetPageScroll(){ try{ window.scrollTo(0, 0); }catch(_){} document.documentElement.scrollTop = 0; document.body.scrollTop = 0; }

    export function navClick(el,tabId){
      document.querySelectorAll('.nav-bar .nav-btn, .nav-fab').forEach(b=>{ b.classList.remove('active'); b.removeAttribute('aria-current'); });
      if(el && el.classList){ el.classList.add('active'); el.setAttribute('aria-current','page'); }
      const ind=document.getElementById('navIndicator'); if(ind) ind.style.opacity = '1';
      if(el && el.classList && el.classList.contains('nav-btn')) moveNavIndicator(el);
      document.querySelectorAll('.desktop-nav-btn[data-tab]').forEach(b=>{
        const on = b.dataset.tab===tabId;
        b.classList.toggle('active', on);
        if(on) b.setAttribute('aria-current','page'); else b.removeAttribute('aria-current');
      });
      document.querySelectorAll('.tab-content').forEach(t=>t.classList.remove('active'));
      $(tabId).classList.add('active');
      /* Each tab starts at its own top: the previous tab's scroll offset must
         not carry over to the next page. */
      resetPageScroll();
      /* A new tab starts at its top, so the dock must be open there. */
      setDockCompact(false);
      dockLastY = 0;
      /* Tapping Home from the nav returns to the feed; leaving Home closes the
         panel too, so coming back never lands on a stale query. */
      if(tabId !== 'tabHome' || !keepSearchOnHome) (globalThis as any).closeSearch?.(true);
      if(tabId==='tabLibrary')renderLibraryIfStale();
      if(tabId==='tabPlaylists') (globalThis as any).renderPlaylistsPage?.();
      if(tabId==='tabHome')flushPlaybackHomeRefresh();
      if(tabId==='tabRadio' && !$('radioStationList').dataset.loaded){ $('radioStationList').dataset.loaded='1'; loadRadioStations('top'); }
    }

    let navResizeRaf = 0;
    window.addEventListener('resize',()=>{
      if(navResizeRaf) return;
      navResizeRaf = requestAnimationFrame(()=>{
        navResizeRaf = 0;
        const active=document.querySelector('.nav-bar .nav-btn.active');
        if(active) moveNavIndicator(active,true);
      });
    });

    /* A pointer click leaves its nav button focused, and the browser then paints
       the keyboard focus ring around whichever pill is *active* — a stray white
       outline that reads as a broken border on the selected tab. Hand focus back
       to the page for pointer activation; keyboard activation keeps it, ring and
       all, because it never passes through pointerdown. */
    let navPointerDown = false;
    document.addEventListener('pointerdown',(e)=>{
      navPointerDown = !!(e.target as Element | null)?.closest('.desktop-nav-btn, .nav-bar .nav-btn, .nav-fab');
    },true);
    document.addEventListener('click',()=>{
      if(!navPointerDown) return;
      navPointerDown = false;
      const focused = document.activeElement as HTMLElement | null;
      if(focused && focused.closest?.('.desktop-nav-btn, .nav-bar .nav-btn, .nav-fab')) focused.blur();
    },true);

    /* ===== Phone dock that folds while scrolling =====
       Going down the page folds the dock into one small rounded pill: the
       active tab, the playing track and Search. The first upward scroll, or
       a return to the top, opens it again. Desktop keeps its own bar. */
    let dockLastY = window.scrollY;
    let dockTicking = false;
    function dockRoot(): HTMLElement | null { return document.querySelector<HTMLElement>('.mobile-dock'); }
    function syncDockNow(){
      const dock = dockRoot();
      if(!dock) return;
      const live = !!document.getElementById('miniPlayer')?.classList.contains('active');
      dock.classList.toggle('has-track', live);
      const panel = document.getElementById('dockNow') as HTMLElement | null;
      if(panel) panel.hidden = !live;
      if(!live) return;
      const art = document.getElementById('dockNowImg') as HTMLImageElement | null;
      const liveArt = document.getElementById('currentImg') as HTMLImageElement | null;
      if(art && liveArt && art.getAttribute('src') !== liveArt.getAttribute('src')) art.src = liveArt.src;
      const title = document.getElementById('dockNowTitle');
      const liveTitle = document.getElementById('currentTitle')?.textContent || '';
      if(title && title.textContent !== liveTitle) title.textContent = liveTitle;
      const artist = document.getElementById('dockNowArtist');
      const liveArtist = document.getElementById('currentArtist')?.textContent || '';
      if(artist && artist.textContent !== liveArtist) artist.textContent = liveArtist;
      const icon = document.getElementById('dockNowPlayIcon');
      const liveIcon = document.getElementById('playIcon');
      if(icon && liveIcon) icon.className = liveIcon.className;
      const label = document.getElementById('dockNowPlayBtn');
      const liveLabel = document.getElementById('playPauseBtn')?.getAttribute('aria-label');
      if(label && liveLabel) label.setAttribute('aria-label', liveLabel);
    }
    let dockCompact = false;
    function setDockCompact(compact: boolean){
      const dock = dockRoot();
      if(!dock) return;
      if(dockCompact === compact && dock.classList.contains('compact') === compact){ if(compact) syncDockNow(); return; }
      dockCompact = compact;
      dock.classList.toggle('compact', compact);
      document.body.classList.toggle('dock-compact', compact);
      syncDockNow();
      if(!compact){
        /* Realign the pill with the active tab once the dock has unfolded. */
        const active = document.querySelector('.nav-bar .nav-btn.active');
        if(active) requestAnimationFrame(() => moveNavIndicator(active, true));
      }
    }
    /* Hysteresis keeps the fold stable: a small scroll down folds the dock,
       a larger scroll up opens it, and the top of the page always opens it.
       The handler only reads scrollY; DOM writes happen when the state flips. */
    window.addEventListener('scroll', () => {
      if(dockTicking) return;
      dockTicking = true;
      requestAnimationFrame(() => {
        dockTicking = false;
        if(window.matchMedia('(min-width: 900px)').matches){ setDockCompact(false); return; }
        const y = Math.max(0, window.scrollY);
        if(y < 24){
          if(dockCompact) setDockCompact(false);
        } else if(dockCompact){
          if(dockLastY - y > 8) setDockCompact(false);
        } else if(y - dockLastY > 12){
          setDockCompact(true);
        }
        dockLastY = y;
      });
    }, { passive: true });
    window.addEventListener('resize', () => { if(window.matchMedia('(min-width: 900px)').matches) setDockCompact(false); });
    document.getElementById('dockNowOpenBtn')?.addEventListener('click', () => document.getElementById('miniTrackOpenBtn')?.click());
    document.getElementById('dockNowPlayBtn')?.addEventListener('click', () => document.getElementById('playPauseBtn')?.click());
    const dockPlayIcon = document.getElementById('playIcon');
    if(dockPlayIcon) new MutationObserver(syncDockNow).observe(dockPlayIcon, { attributes: true, attributeFilter: ['class'] });
    const dockPlayer = document.getElementById('miniPlayer');
    if(dockPlayer) new MutationObserver(syncDockNow).observe(dockPlayer, { attributes: true, attributeFilter: ['class'] });

