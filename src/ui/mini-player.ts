import { toast } from '../core/dom';
import { toggleFavorite } from '../features/library';
import { auraYTPlayer, auraYTPlayerReady, openPlayerSheet, refreshPlayerLyrics } from '../features/player';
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
      /* Warm lyrics on desktop too, so the Lyrics button reacts at once. */
      try{ refreshPlayerLyrics(); }catch(e){}
      const selected = $('upNextSheet')?.dataset.tab;
      openPlayerSheet(selected === 'queue' || selected === 'related' ? selected : 'related');
    }
    if (trackOpen && !mq.matches && (!wasTrackOpen || wasDesktop)) {
      /* Phones do not open the side sheet, so the image-area lyrics load here. */
      try{ refreshPlayerLyrics(); }catch(e){}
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
  /* Shuffle also switches on or off from a play action (a library pick turns
     it on, a playlist, album or film turns it off) with no notification. */
  window.addEventListener('aura:playback-changed', () => { try{ syncModes(); }catch(e){} });
  window.addEventListener('aura:shuffle-changed', () => { try{ syncModes(); }catch(e){} });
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
  /* The full player now uses the same SVG structure as the uploaded wave code:
     a resting line for the unplayed part, an animated wave path for the played
     part, and a vertical playhead thumb. It updates from the real audio state
     each frame, so the bar stays in sync with playback and with seeking. */
  const fullWave = $('fullWave'), fullWaveSvg = $('fullWaveSvg');
  const fullWaveRest = $('fullWaveRest'), fullWavePath = $('fullWavePath'), fullWaveThumb = $('fullWaveThumb');
  const fullCurrentTime = $('fullCurrentTime'), fullDurationTime = $('fullDurationTime');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  let fullPhase = 0, fullLastTs = performance.now();
  let fullWidth = 100;
  let fullDragging = false;
  let fullIsPlaying = state.isPlaying;

  function fullWaveFmt(sec){
    const s = Math.max(0, Math.floor(sec || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  /* Playback clock: the YouTube iframe when it owns playback, otherwise the
     audio element. Both the wave and seeking use this one source. */
  function playbackClock(){
    const yt = auraYTPlayer;
    if(yt && auraYTPlayerReady){
      try{
        const t = Number(yt.getCurrentTime()) || 0;
        let d = Number(yt.getDuration()) || 0;
        if(!isFinite(d) || d <= 0){
          const song = state.songs[state.currentIndex];
          d = Number(song?.duration) || 0;
        }
        return { t: isFinite(t) && t > 0 ? t : 0, d: isFinite(d) && d > 0 ? d : 0, yt: true };
      }catch(e){}
    }
    const audio = state.audio;
    const d = isFinite(audio?.duration) && audio.duration > 0 ? audio.duration : 0;
    const t = isFinite(audio?.currentTime) && audio.currentTime > 0 ? audio.currentTime : 0;
    return { t, d, yt: false };
  }
  function seekPlayback(seconds){
    const yt = auraYTPlayer;
    if(yt && auraYTPlayerReady){
      try{ yt.seekTo(Math.max(0, seconds), true); return true; }catch(e){}
    }
    const audio = state.audio;
    if(audio && isFinite(audio.duration) && audio.duration > 0){
      audio.currentTime = Math.max(0, Math.min(audio.duration, seconds));
      return true;
    }
    return false;
  }

  function fullWaveRender(now){
    const dt = (now - fullLastTs) / 1000;
    fullLastTs = now;
    if(fullIsPlaying && !reduceMotion.matches) fullPhase += dt * 3.6;

    if(fullWaveSvg){
      const barW = fullWave.clientWidth || 320;
      if(barW > 0 && Math.abs(barW - fullWidth) > 1) fullWidth = barW;
      fullWaveSvg.setAttribute('viewBox', `0 0 ${fullWidth} 28`);
    }

    const { t, d: dur } = playbackClock();
    const p = dur > 0 ? Math.min(1, Math.max(0, t / dur)) : 0;
    const x = Math.max(3, p * fullWidth);
    const W = fullWidth;

    if(fullWavePath){
      let d = 'M0 14';
      for(let i = 0; i <= x; i += 3){
        const y = 14 + Math.sin(i / 9 - fullPhase) * 4;
        d += ` L${i} ${y.toFixed(1)}`;
      }
      fullWavePath.setAttribute('d', d);
    }
    if(fullWaveRest){
      fullWaveRest.setAttribute('x1', String(x));
      fullWaveRest.setAttribute('x2', String(W));
    }
    if(fullWaveThumb){
      fullWaveThumb.setAttribute('x1', String(x));
      fullWaveThumb.setAttribute('x2', String(x));
    }

    if(fullCurrentTime) fullCurrentTime.textContent = fullWaveFmt(t);
    if(fullDurationTime) fullDurationTime.textContent = fullWaveFmt(dur);
    if(fullWave){
      fullWave.setAttribute('aria-valuemax', String(Math.floor(dur)));
      fullWave.setAttribute('aria-valuenow', String(Math.floor(t)));
    }

    requestAnimationFrame(fullWaveRender);
  }

  function fullWaveSeekAt(clientX){
    const rect = fullWave.getBoundingClientRect();
    const { d: dur } = playbackClock();
    if(rect.width <= 0 || dur <= 0) return;
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    seekPlayback(ratio * dur);
  }

  if(fullWave){
    fullWave.addEventListener('pointerdown', (e) => {
      if(playbackClock().d <= 0) return;
      fullDragging = true;
      fullWave.setPointerCapture(e.pointerId);
      fullWaveSeekAt(e.clientX);
    });
    fullWave.addEventListener('pointermove', (e) => { if(fullDragging) fullWaveSeekAt(e.clientX); });
    fullWave.addEventListener('pointerup', () => { fullDragging = false; });
    fullWave.addEventListener('pointercancel', () => { fullDragging = false; });
    fullWave.addEventListener('keydown', (e) => {
      const { t, d: dur } = playbackClock();
      if(dur <= 0) return;
      const step = e.shiftKey ? 60 : 5;
      if(e.key === 'ArrowLeft'){ e.preventDefault(); seekPlayback(Math.max(0, t - step)); }
      else if(e.key === 'ArrowRight'){ e.preventDefault(); seekPlayback(Math.min(dur, t + step)); }
    });
    requestAnimationFrame(fullWaveRender);
  }

  /* Keep the full player and the mini bar on the same playing flag. */
  function syncFullPlaying(){
    if(auraYTPlayer && auraYTPlayerReady){ fullIsPlaying = !!state.isPlaying; return; }
    const audio = state.audio;
    fullIsPlaying = !!(audio && isFinite(audio.duration) && audio.duration > 0 && !audio.paused && !audio.ended);
  }
  const playingSync = new MutationObserver(() => { try{ syncFullPlaying(); }catch(_){} });
  playingSync.observe($('fullTitle'), {childList:true, characterData:true, subtree:true});
  const audioPlayingSync = state.audio?.addEventListener.bind(state.audio);
  if(audioPlayingSync && state.audio){
    state.audio.addEventListener('play', syncFullPlaying, false);
    state.audio.addEventListener('pause', syncFullPlaying, false);
    state.audio.addEventListener('ended', syncFullPlaying, false);
    state.audio.addEventListener('durationchange', syncFullPlaying, false);
  }
  syncFullPlaying();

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
    if(!miniProgressDash) return;
    const { d: dur } = playbackClock();
    if(dur <= 0) return;
    const rect = miniProgressDash.getBoundingClientRect();
    if(rect.width <= 0) return;
    const x = Math.max(0, Math.min(rect.width, (e.clientX || 0) - rect.left));
    const pct = Math.max(0, Math.min(100, (x / rect.width) * 100));
    seekPlayback((pct / 100) * dur);
  }
  /* Optional: tap/drag the bottom-edge progress line to seek. stopPropagation
     on every event keeps the taps from opening the full player or touching the
     pause/next buttons above the line. */
  if(edgeHost){
    const edgeSeek = e => {
      const { d: dur } = playbackClock();
      if(dur <= 0) return;
      const rect = edgeHost.getBoundingClientRect();
      if(rect.width <= 0) return;
      const x = Math.max(0, Math.min(rect.width, (e.clientX || 0) - rect.left));
      const pct = Math.max(0, Math.min(100, (x / rect.width) * 100));
      if(edgeFill){
        edgeFill.style.transition = 'none';
        edgeFill.style.transform = `scaleX(${pct / 100})`;
      }
      seekPlayback((pct / 100) * dur);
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
