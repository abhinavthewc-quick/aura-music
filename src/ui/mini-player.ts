import { toast } from '../core/dom';
import { toggleFavorite } from '../features/library';
import { auraYTPlayer, auraYTPlayerReady, openPlayerSheet } from '../features/player';
import { playPrevious, renderUpNext, syncPlaybackShuffle } from '../features/queue';
import { auraSettings } from '../features/settings';
import { state } from '../core/state';
(function(){
  const $ = id => document.getElementById(id);
  const mq = window.matchMedia('(min-width:900px)');
  const overlay = $('fullPlayerOverlay'), radioOverlay = $('radioFullPlayerOverlay');
  const mini = $('miniPlayer'), radioMini = $('radioMiniPlayer');
  const isOn = el => el && el.classList.contains('active');

  /* ---- body state classes (drive the CSS) ---- */
  let wasTrackOpen = false, wasDesktop = mq.matches;
  function syncBody(){
    [overlay,radioOverlay,$('upNextSheet')].forEach((panel) => panel?.setAttribute('aria-modal',mq.matches ? 'false' : 'true'));
    document.body.classList.toggle('np-track-open', isOn(overlay));
    document.body.classList.toggle('np-open', isOn(overlay) || isOn(radioOverlay));
    document.body.classList.toggle('has-mini', isOn(mini) || isOn(radioMini));
    const ex = $('miniExpandBtn'); if(ex) ex.classList.toggle('open', isOn(overlay));
    const trackOpen = !!isOn(overlay);
    if (trackOpen && mq.matches && (!wasTrackOpen || !wasDesktop)) {
      const selected = $('upNextSheet')?.dataset.tab;
      openPlayerSheet(selected === 'queue' || selected === 'related' ? selected : 'lyrics');
    }
    wasTrackOpen = trackOpen; wasDesktop = mq.matches;
    if(trackOpen && mq.matches){ try{ renderUpNext(); }catch(e){} }
  }
  const mo = new MutationObserver(syncBody);
  [overlay, radioOverlay, mini, radioMini, $('upNextSheet')].forEach(el => el && mo.observe(el, {attributes:true, attributeFilter:['class']}));
  mq.addEventListener('change',syncBody);
  syncBody();

  /* keep the docked queue fresh when the track changes */
  let qRaf = 0;
  new MutationObserver(()=>{
    if(!isOn(overlay) || !mq.matches) return;
    cancelAnimationFrame(qRaf); qRaf = requestAnimationFrame(()=>{ try{ renderUpNext(); }catch(e){} });
  }).observe($('fullTitle'), {childList:true, characterData:true, subtree:true});

  /* ---- big-player buttons that had no handler at all ---- */
  function syncModes(){
    const repeatOn = state.repeatMode !== 'off';
    const repeatOne = state.repeatMode === 'one';
    [['shuffleBtn','mode-active',state.isShuffle],['repeatBtn','mode-active',repeatOn],['repeatBtn','repeat-one',repeatOne]].forEach(([id,cls,on])=>{
      const el=$(id as string); if(el) el.classList.toggle(cls as string, !!on);
    });
    $('miniShuffleBtn').classList.toggle('active', state.isShuffle);
    $('miniRepeatBtn').classList.toggle('active', repeatOn);
    $('miniRepeatBtn').classList.toggle('repeat-one', repeatOne);
    const repeatLabel=repeatOne?'Repeat one':repeatOn?'Repeat all':'Repeat off';
    $('repeatBtn')?.setAttribute('aria-label',repeatLabel);
    $('miniRepeatBtn')?.setAttribute('aria-label',repeatLabel);
  }
  function toggleShuffle(e){
    if(e) e.stopPropagation();
    state.isShuffle = !state.isShuffle;
    syncPlaybackShuffle(state.isShuffle);
    syncModes();
    toast(state.isShuffle ? 'Shuffle on' : 'Shuffle off', 'shuffle');
  }
  function toggleRepeat(e){
    if(e) e.stopPropagation();
    state.repeatMode = state.repeatMode === 'off' ? 'all' : state.repeatMode === 'all' ? 'one' : 'off';
    syncModes();
    renderUpNext();
    const message=state.repeatMode==='one'?'Repeating this track':state.repeatMode==='all'?'Repeating this collection':'Repeat off';
    toast(message, 'repeat');
  }
  function likeCurrent(e){
    if(e) e.stopPropagation();
    const s = state.songs[state.currentIndex];
    if(!s){ toast('Nothing playing right now', 'circle-info'); return; }
    toggleFavorite(null, s.id);
    syncLike(true);
  }
  $('shuffleBtn').onclick = toggleShuffle;
  $('repeatBtn').onclick = toggleRepeat;
  $('fullLikeBtn').onclick = likeCurrent;

  /* ---- bar buttons ---- */
  $('miniShuffleBtn').onclick = toggleShuffle;
  $('miniRepeatBtn').onclick = toggleRepeat;
  $('miniLikeBtn').onclick = likeCurrent;
  $('miniPrevBtn').onclick = e => { e.stopPropagation(); playPrevious(); };
  $('miniExpandBtn').onclick = e => {
    e.stopPropagation();
    if(isOn(overlay)) $('closeFullPlayerBtn').click();
    else { overlay.classList.add('active'); try{ renderUpNext(); }catch(_){} }
  };

  /* ---- waveform seek line ---- */
  /* A smooth sine-like path spans the whole rail. Progress only decides how
     much of it is revealed, so the wave keeps a stable shape while playing. */
  const wave = $('fullWave'), wavePlayed = $('fullWavePlayed');
  (function buildWave(){
    if(!wavePlayed) return;
    /* The path runs past both ends of the rail. CSS then slides it left by
       exactly three wave cycles, a whole number, so the loop has no seam and
       the played part drifts like water while the rest stays a flat rail.
       The clip rect is in user units (0-100), so the extra path stays hidden. */
    const cycles = 20, cycle = 100 / cycles, step = cycle / 2, pad = cycle * 3;
    let d = `M${-pad.toFixed(2)} 10`;
    let i = 0;
    for(let x = -pad; x < 100 + pad - 0.01; x += step){
      const mid = x + step / 2, end = x + step;
      d += ` Q ${mid.toFixed(2)} ${i % 2 ? 16 : 4} ${end.toFixed(2)} 10`;
      i++;
    }
    wavePlayed.setAttribute('d', d);
    wavePlayed.setAttribute('vector-effect', 'non-scaling-stroke');
    wavePlayed.style.clipPath = `inset(0 calc(100% - ${pad.toFixed(3)}px) 0 0)`;
    if(wave) wave.style.setProperty('--wave-shift', `-${pad.toFixed(2)}px`);
  })();

  /* ---- seek line ---- */
  const seek = $('miniSeek'), fullSeek = $('fullSeekSlider');
  /* Same drag guard as the big player: the 250ms sync below must not overwrite
     the thumb the user is currently dragging. */
  let miniSeekDragging = false;
  seek.addEventListener('pointerdown', () => { miniSeekDragging = true; });
  seek.addEventListener('change', () => { miniSeekDragging = false; });
  window.addEventListener('pointerup', () => { miniSeekDragging = false; });
  window.addEventListener('pointercancel', () => { miniSeekDragging = false; });
  const miniProgressFill = $('progressFill'), miniProgressTrack = $('miniProgressTrack');
  const miniProgressDash = $('miniProgressTap');
  const edgeHost = $('miniEdgeProgress');
  const edgeFill = $('miniEdgeFill');
  let edgeDragActive = false;
  function applyMiniProgress(pct, animate=true){
    if(wave) wave.style.setProperty('--wave-pct', pct + '%');
    if(miniProgressFill && miniProgressTrack){
      miniProgressFill.style.transition = animate ? 'transform .1s linear' : 'none';
      miniProgressFill.style.transform = `scaleX(${pct / 100})`;
      miniProgressTrack.style.transform = `scaleX(${pct / 100})`;
    }
    if(miniProgressDash){
        miniProgressDash.style.transform = `scaleX(${pct / 100})`;
    }
    if(edgeFill){
      edgeFill.style.transition = animate ? 'transform .1s linear' : 'none';
      edgeFill.style.transform = `scaleX(${pct / 100})`;
    }
  }
  function resetMiniProgress(animate=false){
    applyMiniProgress(0, animate);
  }
  /* Exposed for player.ts: loadSong() resets the line on song change and the
     state.audio 'timeupdate' listener keeps it in sync with the full player. */
  (window as any).__auraMiniProgress = { apply: applyMiniProgress, reset: resetMiniProgress };
  seek.addEventListener('input', () => {
    seek.style.setProperty('--seek-pct', seek.value + '%');
    fullSeek.value = seek.value;
    fullSeek.dispatchEvent(new Event('input'));   // reuses the existing seek logic (state.audio + YouTube)
  });
  if(miniProgressDash){
    miniProgressDash.addEventListener('pointerdown', e => {
      e.stopPropagation();
      e.preventDefault();
      miniProgressDash.setPointerCapture?(miniProgressDash.setPointerCapture(e.pointerId)):(miniProgressDash.addEventListener('pointermove', onMiniProgressDrag));
      updateMiniProgressFromPointer(e);
    });
    miniProgressDash.addEventListener('pointermove', onMiniProgressDrag);
    miniProgressDash.addEventListener('pointerup', e => {
      e.stopPropagation();
      e.preventDefault();
      miniProgressDash.releasePointerCapture?.(e.pointerId);
    });
    miniProgressDash.addEventListener('pointercancel', e => {
      e.stopPropagation();
      miniProgressDash.removeEventListener('pointermove', onMiniProgressDrag);
    });
  }
  function onMiniProgressDrag(e){
    if(!miniProgressDash) return;
    updateMiniProgressFromPointer(e);
  }
  function updateMiniProgressFromPointer(e){
    if(!miniProgressDash || !state.audio || !isFinite(state.audio.duration) || state.audio.duration <= 0) return;
    const rect = miniProgressDash.getBoundingClientRect();
    if(rect.width <= 0) return;
    const x = Math.max(0, Math.min(rect.width, (e.clientX || 0) - rect.left));
    const pct = Math.max(0, Math.min(100, (x / rect.width) * 100));
    if(state.audio.duration){
      state.audio.currentTime = (pct / 100) * state.audio.duration;
    }
  }
  /* Optional: tap/drag the bottom-edge progress line to seek. stopPropagation
     on every event keeps the taps from opening the full player or touching the
     pause/next buttons above the line. */
  if(edgeHost){
    const edgeSeek = e => {
      if(!state.audio || !isFinite(state.audio.duration) || state.audio.duration <= 0) return;
      const rect = edgeHost.getBoundingClientRect();
      if(rect.width <= 0) return;
      const x = Math.max(0, Math.min(rect.width, (e.clientX || 0) - rect.left));
      const pct = Math.max(0, Math.min(100, (x / rect.width) * 100));
      if(edgeFill){
        edgeFill.style.transition = 'none';
        edgeFill.style.transform = `scaleX(${pct / 100})`;
      }
      state.audio.currentTime = (pct / 100) * state.audio.duration;
    };
    edgeHost.addEventListener('pointerdown', e => {
      e.stopPropagation(); e.preventDefault();
      edgeDragActive = true;
      edgeHost.setPointerCapture?.(e.pointerId);
      edgeSeek(e);
    });
    edgeHost.addEventListener('pointermove', e => { if(edgeDragActive){ e.preventDefault(); edgeSeek(e); } });
    edgeHost.addEventListener('pointerup', e => {
      e.stopPropagation();
      edgeDragActive = false;
      edgeHost.releasePointerCapture?.(e.pointerId);
    });
    edgeHost.addEventListener('pointercancel', () => { edgeDragActive = false; });
    edgeHost.addEventListener('click', e => e.stopPropagation());
  }

  /* ---- volume (also finally makes the "Remember volume" setting meaningful) ---- */
  const vol = $('miniVolume'), volIcon = $('miniVolIcon');
  let volume = 0.8, lastNonZero = 0.8, ytSeen = null;
  try{
    const saved = parseFloat(localStorage.getItem('auraVolume'));
    const remember = (typeof auraSettings === 'undefined') || auraSettings.rememberVolume;
    if(remember && isFinite(saved) && saved >= 0 && saved <= 1) volume = saved;
  }catch(e){}
  if(volume > 0) lastNonZero = volume;
  function applyVolume(persist){
    state.audio.volume = volume;
    try{ if(auraYTPlayer && auraYTPlayerReady){ auraYTPlayer.setVolume(Math.round(volume*100)); ytSeen = auraYTPlayer; } }catch(e){}
    vol.value = Math.round(volume*100);
    vol.style.setProperty('--vol-pct', vol.value + '%');
    volIcon.className = 'fa-solid ' + (volume === 0 ? 'fa-volume-xmark' : volume < .5 ? 'fa-volume-low' : 'fa-volume-high');
    if(persist){ try{ if(typeof auraSettings === 'undefined' || auraSettings.rememberVolume) localStorage.setItem('auraVolume', String(volume)); }catch(e){} }
  }
  vol.addEventListener('input', () => { volume = vol.value/100; if(volume > 0) lastNonZero = volume; applyVolume(true); });
  $('miniVolBtn').onclick = e => { e.stopPropagation(); volume = volume === 0 ? (lastNonZero || .8) : 0; applyVolume(true); };
  applyVolume(false);

  /* ---- mirror state into the bar (works for library state.audio and the YouTube player alike) ---- */
  function syncLike(force){
    const liked = $('fullLikeBtn').classList.contains('active');
    const ml = $('miniLikeBtn');
    if(force || ml.classList.contains('active') !== liked){
      ml.classList.toggle('active', liked);
      ml.setAttribute('aria-pressed', liked ? 'true' : 'false');
      ml.setAttribute('aria-label', liked ? 'Unlike' : 'Like');
      ml.innerHTML = '<i class="fa-' + (liked ? 'solid' : 'regular') + ' fa-heart"></i>';
      if(liked){ ml.classList.remove('mini-heart-pop'); void ml.offsetWidth; ml.classList.add('mini-heart-pop'); }
    }
  }
  let lastMiniPct = -1, lastMiniTime = '';
  /* Mobile-friendly: use timeupdate event instead of polling interval.
     The player.ts timeupdate handler calls __auraMiniProgress.apply() which
     keeps the mini player progress in sync. This interval only needs to
     sync volume for newly-created YouTube players and update time display. */
  let miniSyncTimer: number;
  function startMiniSync() {
    if (miniSyncTimer) return;
    miniSyncTimer = window.setInterval(() => {
      try{ if(auraYTPlayer && auraYTPlayerReady && auraYTPlayer !== ytSeen) applyVolume(false); }catch(e){}
      if(!mq.matches || (!isOn(overlay) && !isOn(mini))) return;
      if(!miniSeekDragging && document.activeElement !== seek){ seek.value = fullSeek.value; seek.style.setProperty('--seek-pct', (parseFloat(fullSeek.value)||0) + '%'); }
      const timeText = $('fullCurrentTime').textContent + ' / ' + $('fullDurationTime').textContent;
      if(timeText !== lastMiniTime){ lastMiniTime = timeText; $('miniTime').textContent = timeText; }
      syncLike(false); syncModes();
      const pct = Number(fullSeek.value)||0;
      if(pct !== lastMiniPct){
        lastMiniPct = pct;
        if(edgeFill && !edgeDragActive){
          edgeFill.style.transition = 'transform .1s linear';
          edgeFill.style.transform = `scaleX(${pct / 100})`;
        }
      }
    }, 500); // Reduced from 250ms to 500ms for mobile performance
  }
  function stopMiniSync() {
    if (miniSyncTimer) { clearInterval(miniSyncTimer); miniSyncTimer = 0; }
  }
  /* Start/stop based on player visibility to save battery/CPU on mobile */
  new MutationObserver(() => {
    const visible = isOn(mini) || isOn(overlay);
    if (visible) startMiniSync(); else stopMiniSync();
  }).observe(mini, {attributes: true, attributeFilter: ['class']});
  new MutationObserver(() => {
    const visible = isOn(mini) || isOn(overlay);
    if (visible) startMiniSync(); else stopMiniSync();
  }).observe(overlay, {attributes: true, attributeFilter: ['class']});
  // Initial check
  if (isOn(mini) || isOn(overlay)) startMiniSync();


  /* ---- keyboard: Esc closes the big player ---- */
  document.addEventListener('keydown', e => {
    if(e.key !== 'Escape' || !mq.matches) return;
    const t = e.target && e.target.tagName;
    if(t === 'INPUT' || t === 'TEXTAREA' || t === 'SELECT') return;
    if(document.querySelector('.modal-overlay.active, .track-sheet-overlay.active')) return;
    if(isOn(overlay)) $('closeFullPlayerBtn').click();
    else if(isOn(radioOverlay)) $('closeRadioFullPlayerBtn').click();
  });
})();
