import { confirmDialog, getSavedUserName, toast } from '../core/dom';
import {
  clearSession, getSession, isValidUsername, normalizeUsername,
  setProfileUsername, setSession,
} from '../core/session';
import { $, state } from '../core/state';
import { clearCloudSession } from '../core/user-account';
/* ===== 4216-4287 ===== */
    export async function resetApp() {
        if (await confirmDialog({
            title: 'Reset Aura Music?',
            message: 'This removes all added tracks and saved settings from this browser.',
            confirmLabel: 'Delete and reset', cancelLabel: 'Cancel', danger: true,
        })) {
            localStorage.clear();
            location.reload();
        }
    }

    export function logoutUser(){
      $('sideMenu').style.display = 'none';
      const overlay = $('logoutOverlay');
      overlay.classList.add('active');
      overlay.setAttribute('aria-hidden', 'false');
      setTimeout(() => {
        localStorage.removeItem('auraUserName');
        clearSession();
        clearCloudSession();
        try{ (window as any).google?.accounts?.id?.disableAutoSelect?.(); }catch(e){}
        location.reload();
      }, 1500);
    }

    /* Theme Toggle — persisted so a reload keeps the chosen theme. The tiny
       inline script at the top of <body> applies the class before first paint
       (no dark flash); this keeps both labels/icons in sync afterwards. */
    export const THEME_KEY = 'auraTheme';
    export function applyTheme(isLight, persist = true){
      document.body.classList.toggle('light-theme', !!isLight);
      const icon = isLight ? 'fa-solid fa-moon' : 'fa-solid fa-sun';
      const label = isLight ? 'Dark Mode' : 'Light Mode';
      const mi = $('themeIcon'), ml = $('themeLabel');
      if(mi) mi.className = icon;
      if(ml) ml.textContent = label;
      const dIcon = $('desktopThemeIcon'), dLabel = $('desktopThemeLabel');
      if(dIcon) dIcon.className = icon;
      if(dLabel) dLabel.textContent = label;
      $('themeToggleBtn')?.setAttribute('aria-pressed', isLight ? 'true' : 'false');
      if(persist){ try{ localStorage.setItem(THEME_KEY, isLight ? 'light' : 'dark'); }catch(e){} }
    }
    $('themeToggleBtn').onclick = () => applyTheme(!document.body.classList.contains('light-theme'));
    applyTheme(document.body.classList.contains('light-theme'), false);


    /* Full screen — request browser fullscreen on the whole document so the
       URL bar and the browser's top chrome disappear. The choice is persisted
       like "Light mode": it turns back on the next time you open Aura, and
       only an explicit toggle-off (or no longer being supported) turns it off. */
    const FS_KEY = 'auraFullscreen';
    const fsRoot = document.documentElement;
    function isFullscreen(){ return !!document.fullscreenElement; }
    function fullscreenSupported(){ return !!(document.fullscreenEnabled && fsRoot.requestFullscreen); }
    function fullscreenPref(){ try { return localStorage.getItem(FS_KEY)==='1'; } catch(e){ return false; } }
    function setFullscreenPref(on){ try { localStorage.setItem(FS_KEY, on ? '1' : '0'); } catch(e){} updateFullscreenUI(); }
    function updateFullscreenUI(){
      const on = fullscreenPref();
      const menu = $('fullscreenToggleBtn') as HTMLElement | null;
      const label = $('fullscreenLabel');
      if(menu) menu.setAttribute('aria-pressed', on ? 'true' : 'false');
      if(label) label.textContent = on ? 'Full screen on' : 'Full screen';
      const desktop = document.getElementById('fullscreenToggleBtnDesktop');
      const desktopLabel = document.getElementById('fullscreenDesktopLabel');
      if(desktop) desktop.setAttribute('aria-pressed', on ? 'true' : 'false');
      if(desktopLabel) desktopLabel.textContent = on ? 'Full screen on' : 'Full screen';
    }
    /* Browsers require a user gesture; attempt now and retry once on the next. */
    function restoreFullscreen(){ if(!fullscreenSupported() || !fullscreenPref() || isFullscreen()) return; fsRoot.requestFullscreen().catch(()=>{}); }
    const fullscreenBtn = $('fullscreenToggleBtn') as HTMLElement | null;
    if(fullscreenBtn){
      fullscreenBtn.setAttribute('aria-disabled', fullscreenSupported() ? 'false' : 'true');
      fullscreenBtn.onclick = async () => {
        if(!fullscreenSupported()){ toast('Full screen is not available in this browser.', 'triangle-exclamation'); return; }
        if(fullscreenPref()){ /* turn it off */
          try { if(isFullscreen()) await document.exitFullscreen(); } catch(e){}
          setFullscreenPref(false);
        } else { /* turn it on */
          try { await fsRoot.requestFullscreen(); setFullscreenPref(true); }
          catch(e){ toast('Could not enter full screen.', 'triangle-exclamation'); }
        }
      };
    }
    document.addEventListener('fullscreenchange', updateFullscreenUI);
    document.addEventListener('fullscreenerror', updateFullscreenUI);
    /* A saved "on" re-applies when you come back; the preference is not cleared
       if the browser blocks it, so it can still retry on interaction. */
    restoreFullscreen();
    if(fullscreenPref()){
      const once=()=>{ restoreFullscreen(); document.removeEventListener('click',once); document.removeEventListener('keydown',once); document.removeEventListener('touchstart',once); };
      document.addEventListener('click',once);
      document.addEventListener('keydown',once);
      document.addEventListener('touchstart',once);
    }
    updateFullscreenUI();


    /* Interactive Settings */
    export const AURA_SETTINGS_KEY='auraSettings_v1';
    export const defaultAuraSettings={autoplayNext:true,rememberVolume:true,reduceMotion:false};
    export let auraSettings={...defaultAuraSettings};
    try{ auraSettings={...defaultAuraSettings,...JSON.parse(localStorage.getItem(AURA_SETTINGS_KEY)||'{}')}; }catch(e){}
    export function saveAuraSettings(){ localStorage.setItem(AURA_SETTINGS_KEY,JSON.stringify(auraSettings)); }
    export function applyAuraSettings(){
      $('settingAutoplayNext').checked=!!auraSettings.autoplayNext;
      $('settingRememberVolume').checked=!!auraSettings.rememberVolume;
      $('settingReduceMotion').checked=!!auraSettings.reduceMotion;
      document.body.classList.toggle('aura-reduce-motion',!!auraSettings.reduceMotion);
    }
    export function openSettings(){ $('sideMenu').style.display='none'; $('settingsModal').classList.add('active'); $('settingsModal').setAttribute('aria-hidden','false'); applyAuraSettings(); }
    export function closeSettings(){ $('settingsModal').classList.remove('active'); $('settingsModal').setAttribute('aria-hidden','true'); }
    $('openSettingsBtn').onclick=openSettings;
    $('settingsCloseBtn').onclick=closeSettings;
    $('settingsModal').onclick=e=>{if(e.target===$('settingsModal'))closeSettings();};
    [['settingAutoplayNext','autoplayNext'],['settingRememberVolume','rememberVolume'],['settingReduceMotion','reduceMotion']].forEach(([id,key])=>{ $(id).onchange=e=>{auraSettings[key]=e.target.checked;saveAuraSettings();applyAuraSettings();toast(e.target.checked?'Setting enabled':'Setting disabled','circle-check');}; });
    $('resetPreferencesBtn').onclick=async()=>{if(await confirmDialog({title:'Reset preferences?',message:'Restore Aura\'s settings to their default values.',confirmLabel:'Reset'})){auraSettings={...defaultAuraSettings};saveAuraSettings();applyAuraSettings();toast('Preferences restored','circle-check');}};
    applyAuraSettings();

/* ===== 4695-4705 ===== */

    /* Sidebar collapse + Help */
    (function(){
      const K='auraSidebarCollapsed';
      try{ if(localStorage.getItem(K)!=='0') document.body.classList.add('sb-collapsed'); }catch(e){}
      const t=document.getElementById('sidebarToggle');
      if(t){
        t.setAttribute('aria-expanded', String(!document.body.classList.contains('sb-collapsed')));
        t.addEventListener('click',()=>{
          const c=document.body.classList.toggle('sb-collapsed');
          t.setAttribute('aria-expanded', String(!c));
          try{localStorage.setItem(K,c?'1':'0');}catch(e){}
        });
      }
      const sideMenu = document.getElementById('sideMenu');
      const closeBtn = document.getElementById('sideMenuCloseBtn');
      if(closeBtn && sideMenu) closeBtn.addEventListener('click',()=>{ sideMenu.style.display='none'; });
      /* The drawer is opened from inline handlers in several places; watching
         its style keeps the page scroll lock in sync with every open/close. */
      if(sideMenu){
        const syncMenuLock=()=>document.body.classList.toggle('menu-open', getComputedStyle(sideMenu).display!=='none');
        new MutationObserver(syncMenuLock).observe(sideMenu,{attributes:true,attributeFilter:['style']});
        syncMenuLock();
      }
      document.addEventListener('keydown',e=>{ if(e.key==='Escape') closeHelp(); });
    })();
    export function openHelp(){ const h=document.getElementById('helpOverlay'); if(!h) return; h.classList.add('open'); h.setAttribute('aria-hidden','false'); }
    export function closeHelp(){ const h=document.getElementById('helpOverlay'); if(!h) return; h.classList.remove('open'); h.setAttribute('aria-hidden','true'); }
/* ===== 4748-4812 ===== */
    export function formatLoginDate(value){
      if(!value) return 'Not available';
      const d=new Date(value);
      if(isNaN(d.getTime())) return 'Not available';
      return d.toLocaleString([], {dateStyle:'medium', timeStyle:'short'});
    }

    /* Show the signed-in Google account picture instead of the letter avatar.
       The URL comes from the ID token; if it is missing or fails to load we
       quietly fall back to the initial so the button is never blank. */
    function pictureFromToken(token: string): string {
      /* The Google ID token carries the `picture` claim, so sessions created
         before avatars were stored still show the right picture — no re-login. */
      try {
        const part = (token || '').split('.')[1];
        if (!part) return '';
        const b64 = part.replace(/-/g, '+').replace(/_/g, '/');
        const json = decodeURIComponent(
          atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4))
            .split('')
            .map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
            .join(''),
        );
        const pic = JSON.parse(json)?.picture;
        return typeof pic === 'string' ? pic : '';
      } catch {
        return '';
      }
    }

    export function applyProfilePhoto(){
      const sess = getSession();
      const pic = (sess?.picture || pictureFromToken(sess?.token || '')).trim();
      [['profilePhoto','profileInitial'],['popupPhoto','popupInitial']].forEach(([imgId, initialId]) => {
        const img = $(imgId);
        const letter = $(initialId);
        if (!img) return;
        if (!pic) { img.hidden = true; img.removeAttribute('src'); if (letter) letter.hidden = false; return; }
        img.hidden = false;
        img.referrerPolicy = 'no-referrer';
        img.onerror = () => { img.hidden = true; if (letter) letter.hidden = false; };
        if (img.getAttribute('src') !== pic) img.setAttribute('src', pic);
        if (letter) letter.hidden = true;
      });
    }

    export function updateProfilePopup(){
      const name = getSavedUserName() || $('displayUserName')?.textContent || 'User';
      const firstLogin = localStorage.getItem('auraFirstLogin');
      const lastLogin = localStorage.getItem('auraLastLogin');
      $('popupProfileName').textContent = name;
      const initial = (Array.from(name.trim())[0] || 'U').toLocaleUpperCase();
      ['profileInitial','popupInitial'].forEach(id => { const el = $(id); if(el) el.textContent = initial; });
      applyProfilePhoto();
      $('profileFirstLogin').textContent = formatLoginDate(firstLogin);
      $('profileLastLogin').textContent = formatLoginDate(lastLogin);
      $('profileTrackCount').textContent = `${state.songs.length} ${state.songs.length===1?'track':'tracks'}`;
      const favs = state.songs.filter(s=>s.favorite).length;
      $('profileFavoriteCount').textContent = `${favs} ${favs===1?'song':'songs'}`;
    }

    export function openNameModal(){
      const currentName = getSavedUserName() || $('displayUserName')?.textContent || '';
      $('nameModalInput').value = currentName;
      $('nameModal').classList.add('active');
      $('nameModal').setAttribute('aria-hidden','false');
      setTimeout(()=>{ $('nameModalInput').focus(); $('nameModalInput').select(); }, 60);
    }

    export function closeNameModal(){
      $('nameModal').classList.remove('active');
      $('nameModal').setAttribute('aria-hidden','true');
    }

    export function changeProfileName(){
      // Open the custom Aura Music modal instead of the browser prompt.
      $('profilePopover').classList.remove('active');
      $('profileBtn').setAttribute('aria-expanded', 'false');
      openNameModal();
    }

    $('nameModalCancel').onclick = closeNameModal;
    $('nameModal').onclick = (e) => { if(e.target === $('nameModal')) closeNameModal(); };
    $('nameModalInput').addEventListener('keydown', (e) => {
      if(e.key === 'Enter') $('nameModalSave').click();
      if(e.key === 'Escape') closeNameModal();
    });
    $('nameModalSave').onclick = () => {
      const n = normalizeUsername($('nameModalInput').value);
      if(!isValidUsername(n)){
        $('nameModalInput').focus();
        toast('3–20 characters — letters, numbers, spaces, _ or -, starting with a letter or number.', 'circle-exclamation');
        return;
      }

      // Change the profile name and re-tie it to the signed-in Google account.
      localStorage.setItem('auraUserName', n);
      const s = getSession();
      if(s){
        s.name = n;
        setSession(s);
        setProfileUsername(s.email, n);
      }
      $('displayUserName').textContent = n;
      $('popupProfileName').textContent = n;
      updateProfilePopup();
      closeNameModal();
      toast('Username updated', 'circle-check');
    };
