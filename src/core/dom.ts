import { $ } from './state';
import { DEFAULT_COVER, normalizeHfArtworkUrl } from './catalog';
export { artistKey, artistMergeKey } from './artist-names';
/* ===== 2942-2954 ===== */
    export function fmt(sec){
      if(!sec || !isFinite(sec) || sec < 0) return '0:00';
      const m = Math.floor(sec / 60);
      const s = Math.floor(sec % 60);
      return `${m}:${s < 10 ? '0' : ''}${s}`;
    }

    /** Escape text before it is interpolated into an HTML string. Track and
        artist names come from uploads and YouTube metadata, so they must never
        be treated as markup. */
    export function escapeHtml(value){
      return String(value ?? '').replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c]));
    }

    /* ---------- Adaptive player color (from cover art) ----------
       Samples the current track's cover image on a small canvas and washes
       the full-player background with that color, Spotify/Apple-Music
       style. Best-effort: if the image host doesn't allow canvas pixel
       reads (no CORS headers), it just quietly falls back to the app's
       normal background — nothing breaks either way. */
/* ---------- Failed artwork fallback ----------
   One delegated listener covers every <img> in the app (home cards, library,
   search results, player…). The load "error" event doesn't bubble, so this
   runs in the capture phase. Anything that fails — or was saved with an
   empty/missing URL — gets swapped for the app's vinyl placeholder so no
   browser broken-image glyph is ever visible. Legacy bucket images retry their
   migrated cover location first, including saved artist/playlist artwork.
   Valid new uploads at the bucket root retain their working URLs. */
    export function installCoverFallback(){
      document.addEventListener('error',(e:any)=>{
        const el=e.target;
        if(!el || el.tagName!=='IMG') return;
        const source = el.getAttribute('src') || '';
        if(source === DEFAULT_COVER) return;
        const migrated = normalizeHfArtworkUrl(source);
        if(migrated !== source){
          delete el.dataset.coverFallback;
          el.src = migrated;
          return;
        }
        // Covers already under covers/ do not remap, so a failed retry reaches
        // the placeholder exactly once. A reused player image can retry again
        // when its src changes to a different song.
        el.dataset.coverFallback='1';
        el.src=DEFAULT_COVER;
      },true);
    }

/* ===== 2995-3005 ===== */
    /* Toast Notifications */
    export function toast(msg, icon='circle-check'){
      const c = $('toastContainer'); if(!c) return;
      const t = document.createElement('div');
      t.className='toast';
      t.innerHTML=`<i class="fa-solid fa-${icon}" aria-hidden="true"></i><span>${escapeHtml(msg)}</span>`;
      c.appendChild(t);
      requestAnimationFrame(()=>t.classList.add('show'));
      setTimeout(()=>{ t.classList.remove('show'); setTimeout(()=>t.remove(),300); },2500);
    }

/* ===== 3038-3056 ===== */
    /* Aura's own confirmation card. Native dialogs show the website name and
       browser Cancel/OK labels, which break the app's look. */
    export function confirmDialog(options: { title: string; message?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean }): Promise<boolean> {
      return new Promise((resolve) => {
        document.getElementById('auraConfirm')?.remove();
        const overlay = document.createElement('div');
        overlay.id = 'auraConfirm';
        overlay.className = 'aura-confirm';
        overlay.setAttribute('role', 'dialog');
        overlay.setAttribute('aria-modal', 'true');
        overlay.setAttribute('aria-labelledby', 'auraConfirmTitle');
        overlay.setAttribute('aria-hidden', 'false');
        overlay.innerHTML = `<div class="aura-confirm-card">
          <div class="aura-confirm-icon${options.danger ? ' is-danger' : ''}" aria-hidden="true"><i class="fa-solid ${options.danger ? 'fa-triangle-exclamation' : 'fa-circle-question'}"></i></div>
          <h3 class="aura-confirm-title" id="auraConfirmTitle">${escapeHtml(options.title)}</h3>
          ${options.message ? `<p class="aura-confirm-message">${escapeHtml(options.message)}</p>` : ''}
          <div class="aura-confirm-actions">
            <button type="button" class="aura-confirm-btn cancel" data-confirm-cancel>${escapeHtml(options.cancelLabel || 'Cancel')}</button>
            <button type="button" class="aura-confirm-btn ok${options.danger ? ' danger' : ''}" data-confirm-ok>${escapeHtml(options.confirmLabel || 'OK')}</button>
          </div>
        </div>`;
        document.body.appendChild(overlay);
        const okBtn = overlay.querySelector<HTMLButtonElement>('[data-confirm-ok]')!;
        const cancelBtn = overlay.querySelector<HTMLButtonElement>('[data-confirm-cancel]')!;
        let done = false;
        const onKey = (event: KeyboardEvent) => {
          if (event.key === 'Escape') { event.preventDefault(); finish(false); }
          else if (event.key === 'Enter') { event.preventDefault(); finish(true); }
        };
        const finish = (value: boolean) => {
          if (done) return;
          done = true;
          document.removeEventListener('keydown', onKey, true);
          overlay.remove();
          resolve(value);
        };
        okBtn.addEventListener('click', () => finish(true));
        cancelBtn.addEventListener('click', () => finish(false));
        overlay.addEventListener('click', (event) => { if (event.target === overlay) finish(false); });
        document.addEventListener('keydown', onKey, true);
        requestAnimationFrame(() => { overlay.classList.add('active'); okBtn.focus({ preventScroll: true }); });
      });
    }

    /* Time-of-day greeting */

    /* ===== Shared helpers (consolidated) ===== */
    export function timeGreeting(){ const h=new Date().getHours(); return h<12?'Good morning':h<18?'Good afternoon':'Good evening'; }
    export function getSavedUserName(){ try{ return (localStorage.getItem('auraUserName')||'').trim(); }catch(e){ return ''; } }
    export async function fetchYouTubeMeta(videoId){
      let title='YouTube Track', artist='YouTube Music';
      try{
        const res=await fetch('https://www.youtube.com/oembed?format=json&url='+encodeURIComponent('https://www.youtube.com/watch?v='+videoId));
        if(res.ok){ const d=await res.json(); title=d.title||title; artist=d.author_name||artist; }
      }catch(e){ /* keep defaults */ }
      return {title,artist};
    }
    export function copyToClipboard(text,okMsg){
      const ok=()=>toast(okMsg||'Copied','circle-check'), fail=()=>toast('Could not copy','triangle-exclamation');
      if(navigator.clipboard&&navigator.clipboard.writeText) return navigator.clipboard.writeText(text).then(ok).catch(fail);
      try{ const t=document.createElement('textarea'); t.value=text; document.body.appendChild(t); t.select(); const done=document.execCommand('copy'); t.remove(); done?ok():fail(); }catch(e){ fail(); }
      return Promise.resolve();
    }
/* ===== 3058-3072 ===== */
    export function showTrackSheet({img,title,artist,rowsHtml}){
      const im=$('trackSheetImg'); im.onerror=function(){ this.removeAttribute('src'); };
      if(img) im.src=img; else im.removeAttribute('src');
      $('trackSheetTitle').textContent=title||''; $('trackSheetArtist').textContent=artist||'';
      $('trackSheetRows').innerHTML=rowsHtml; $('trackSheetOverlay').classList.add('active');
    }
    /* One consistent design for every state: empty / loading / error / offline / slow / no results / denied / success */
    export function stateHTML(kind,title,sub?,btnLabel?,btnJs?){
      const icons={empty:'fa-music',loading:'fa-spinner fa-spin',error:'fa-triangle-exclamation',offline:'fa-wifi',slow:'fa-hourglass-half',noresults:'fa-magnifying-glass',denied:'fa-lock',success:'fa-circle-check'};
      const iconHtml = kind==='loading'
        ? '<div class="aura-state-orb"><canvas class="aura-orb-mini" aria-hidden="true"></canvas></div>'
        : `<div class="aura-state-icon"><i class="fa-solid ${icons[kind]||icons.empty}"></i></div>`;
      if(kind==='loading' && window.AuraOrb) requestAnimationFrame(()=>window.AuraOrb.mountAll());
      return `<div class="aura-state aura-state-${kind}" role="status">${iconHtml}<b>${escapeHtml(title)}</b>${sub?`<p>${escapeHtml(sub)}</p>`:''}${btnLabel?`<button type="button" class="aura-state-btn" onclick="${btnJs}">${escapeHtml(btnLabel)}</button>`:''}</div>`;
    }
