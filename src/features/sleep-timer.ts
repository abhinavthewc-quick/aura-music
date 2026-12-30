import { $ } from '../core/state';
import { toast } from '../core/dom';
import { pausePlayback } from './player';

/* Sleep timer: pauses playback after a chosen number of minutes, or when the
   current song ends. The dialog matches the player's bottom-bar moon button:
   a minute slider, an "End of song" pill and Reset / Cancel / OK. */

export type SleepTimerMode = 'off' | 'duration' | 'end-of-song';

interface SleepTimerState {
  mode: SleepTimerMode;
  minutes: number;
  endsAt: number;
}

const STORE_KEY = 'auraSleepTimer';
const DEFAULT_MINUTES = 30;
const MIN_MINUTES = 5;
const MAX_MINUTES = 120;
const STEP_MINUTES = 5;

let timerId = 0;
let tickId = 0;
let draftMode: 'duration' | 'end-of-song' = 'duration';
let draftMinutes = DEFAULT_MINUTES;
let current: SleepTimerState = loadState();
let initialized = false;

function clampMinutes(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_MINUTES;
  const stepped = Math.round(value / STEP_MINUTES) * STEP_MINUTES;
  return Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, stepped));
}

function loadState(): SleepTimerState {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.mode === 'duration' || parsed.mode === 'end-of-song')) {
        const endsAt = Number(parsed.endsAt) || 0;
        if (parsed.mode === 'duration' && endsAt <= Date.now()) {
          localStorage.removeItem(STORE_KEY);
          return { mode: 'off', minutes: DEFAULT_MINUTES, endsAt: 0 };
        }
        return {
          mode: parsed.mode,
          minutes: clampMinutes(Number(parsed.minutes) || DEFAULT_MINUTES),
          endsAt: parsed.mode === 'duration' ? endsAt : 0,
        };
      }
    }
  } catch (_) {}
  return { mode: 'off', minutes: DEFAULT_MINUTES, endsAt: 0 };
}

function saveState(): void {
  try {
    if (current.mode === 'off') localStorage.removeItem(STORE_KEY);
    else localStorage.setItem(STORE_KEY, JSON.stringify(current));
  } catch (_) {}
}

function minutesLeft(): number {
  return Math.max(0, Math.ceil((current.endsAt - Date.now()) / 60000));
}

function labelFor(minutes: number): string {
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
  const hours = Math.floor(minutes / 60), rest = minutes % 60;
  return `${hours} hour${hours === 1 ? '' : 's'}${rest ? ` ${rest} minute${rest === 1 ? '' : 's'}` : ''}`;
}

/* The running timer replaces the clock icon with a live countdown, so the
   listener can see the time left without opening the dialog. */
function countdownText(): string {
  const total = Math.max(0, Math.ceil((current.endsAt - Date.now()) / 1000));
  const hours = Math.floor(total / 3600), minutes = Math.floor((total % 3600) / 60), seconds = total % 60;
  const pad = (value: number) => String(value).padStart(2, '0');
  return hours ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${minutes}:${pad(seconds)}`;
}

function syncButton(): void {
  const active = current.mode !== 'off';
  const counting = current.mode === 'duration' && current.endsAt > Date.now();
  const text = current.mode === 'end-of-song'
    ? 'Sleep timer: end of song'
    : current.mode === 'duration'
      ? `Sleep timer: ${labelFor(minutesLeft())} left`
      : 'Sleep timer';
  for (const id of ['sleepTimerBtn', 'miniSleepBtn']) {
    const button = $(id);
    if (!button) continue;
    button.classList.toggle('mode-active', active);
    button.classList.toggle('active', active);
    button.classList.toggle('is-counting', counting);
    button.setAttribute('aria-pressed', String(active));
    button.setAttribute('aria-label', text);
    button.setAttribute('title', text);
  }
  const countdown = counting ? countdownText() : '';
  const pill = $('sleepCountdown');
  if (pill) pill.textContent = countdown;
  const pop = $('miniSleepPop');
  if (pop) pop.textContent = countdown;
}

function clearTimer(): void {
  if (timerId) { clearTimeout(timerId); timerId = 0; }
}

function stopTicker(): void {
  if (tickId) { clearInterval(tickId); tickId = 0; }
}

function expire(): void {
  clearTimer();
  stopTicker();
  current = { mode: 'off', minutes: current.minutes || DEFAULT_MINUTES, endsAt: 0 };
  saveState();
  syncButton();
  try { pausePlayback(); } catch (_) {}
  toast('Sleep timer ended. Music paused.', 'clock');
}

function arm(): void {
  clearTimer();
  stopTicker();
  if (current.mode === 'duration') {
    const ms = current.endsAt - Date.now();
    if (ms <= 0) { expire(); return; }
    timerId = window.setTimeout(expire, ms);
    tickId = window.setInterval(syncButton, 1000);
  }
  syncButton();
}

function renderDialog(): void {
  const endSelected = draftMode === 'end-of-song';
  const label = $('sleepTimerValue');
  const range = $('sleepTimerRange') as HTMLInputElement | null;
  const endButton = $('sleepTimerEndSongBtn');
  if (range) {
    range.value = String(draftMinutes);
    range.disabled = endSelected;
  }
  const wrap = document.querySelector<HTMLElement>('.sleep-slider-wrap');
  if (wrap) {
    const progress = ((clampMinutes(draftMinutes) - MIN_MINUTES) / (MAX_MINUTES - MIN_MINUTES)) * 100;
    wrap.style.setProperty('--sleep-progress', `${Math.max(0, Math.min(100, progress))}%`);
  }
  if (label) label.textContent = endSelected ? 'End of song' : labelFor(draftMinutes);
  if (endButton) {
    endButton.setAttribute('aria-pressed', String(endSelected));
    endButton.classList.toggle('active', endSelected);
  }
  document.querySelector('.sleep-slider-wrap')?.classList.toggle('is-disabled', endSelected);
}

let closeTimer = 0;

export function openSleepTimer(): void {
  if (current.mode === 'duration') {
    draftMode = 'duration';
    draftMinutes = clampMinutes(Math.max(STEP_MINUTES, minutesLeft()));
  } else if (current.mode === 'end-of-song') {
    draftMode = 'end-of-song';
    draftMinutes = current.minutes || DEFAULT_MINUTES;
  } else {
    draftMode = 'duration';
    draftMinutes = DEFAULT_MINUTES;
  }
  renderDialog();
  const modal = $('sleepTimerModal');
  if (modal) {
    if (closeTimer) { window.clearTimeout(closeTimer); closeTimer = 0; }
    modal.hidden = false;
    modal.setAttribute('aria-hidden', 'false');
    requestAnimationFrame(() => modal.classList.add('active'));
  }
}

export function closeSleepTimer(): void {
  const modal = $('sleepTimerModal');
  if (!modal) return;
  modal.classList.remove('active');
  modal.setAttribute('aria-hidden', 'true');
  if (closeTimer) window.clearTimeout(closeTimer);
  closeTimer = window.setTimeout(() => {
    closeTimer = 0;
    if (!modal.classList.contains('active')) modal.hidden = true;
  }, 240);
}

export function sleepTimerReset(): void {
  clearTimer();
  stopTicker();
  current = { mode: 'off', minutes: DEFAULT_MINUTES, endsAt: 0 };
  saveState();
  syncButton();
  draftMode = 'duration';
  draftMinutes = DEFAULT_MINUTES;
  renderDialog();
}

export function sleepTimerOk(): void {
  if (draftMode === 'end-of-song') {
    clearTimer();
    stopTicker();
    current = { mode: 'end-of-song', minutes: 0, endsAt: 0 };
    toast('Sleep timer: playback stops at the end of this song.', 'clock');
  } else {
    const minutes = clampMinutes(draftMinutes);
    current = { mode: 'duration', minutes, endsAt: Date.now() + minutes * 60000 };
    arm();
    toast(`Sleep timer set for ${labelFor(minutes)}.`, 'clock');
  }
  saveState();
  syncButton();
  closeSleepTimer();
}

/* Called by the player when a track ends. Consumes the end-of-song timer once. */
export function sleepTimerShouldStopAfterTrack(): boolean {
  if (current.mode !== 'end-of-song') return false;
  current = { mode: 'off', minutes: DEFAULT_MINUTES, endsAt: 0 };
  saveState();
  syncButton();
  toast('Sleep timer: end of song reached. Playback stopped.', 'clock');
  return true;
}

function init(): void {
  if (initialized || typeof document === 'undefined') return;
  initialized = true;
  const modal = $('sleepTimerModal');
  const range = $('sleepTimerRange') as HTMLInputElement | null;
  const endButton = $('sleepTimerEndSongBtn');
  $('sleepTimerBtn')?.addEventListener('click', openSleepTimer);
  $('miniSleepBtn')?.addEventListener('click', (event) => {
    event.stopPropagation();
    openSleepTimer();
  });
  range?.addEventListener('input', () => {
    draftMinutes = clampMinutes(Number(range.value) || DEFAULT_MINUTES);
    draftMode = 'duration';
    renderDialog();
  });
  endButton?.addEventListener('click', () => {
    draftMode = draftMode === 'end-of-song' ? 'duration' : 'end-of-song';
    renderDialog();
  });
  modal?.addEventListener('click', (event) => {
    if (event.target === modal) closeSleepTimer();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && modal?.classList.contains('active')) closeSleepTimer();
  });
  if (current.mode === 'duration') arm();
  else syncButton();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
