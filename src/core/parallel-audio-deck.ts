import type { AudioVersion } from './audio-versions';
import { bufferChannels, matchLevelToReference, measureAudioBuffer, toAudioBuffer, type LoudnessStats } from './loudness';

export type VersionSources = Partial<Record<AudioVersion, string[]>>;
/** Loudness an encoder already baked into a rendition, in LUFS. */
export type VersionLoudness = Partial<Record<AudioVersion, number>>;
export type VersionLoadState = 'loading' | 'ready' | 'failed';
export const VERSION_FADE_SECONDS = .12;
/** How long the first note may wait for the sound the listener chose. */
export const PREFERRED_HOLD_MS = 900;
interface Voice { source: AudioBufferSourceNode; gain: GainNode }
interface Output { context: AudioContext; destination: AudioNode }

/** The native element remains the transport/Media Session clock. Prepared
 * renditions share one Web Audio clock; switching only moves their gains.
 * No file is processed, and no transport source is replaced during a switch. */
export class ParallelAudioDeck {
  readonly states: Partial<Record<AudioVersion, VersionLoadState>> = {};
  requested: AudioVersion = 'original';
  active: AudioVersion = 'original';
  private buffers = new Map<AudioVersion, AudioBuffer>();
  private sourceBuffers = new Map<AudioVersion, AudioBuffer>();
  private gains = new Map<AudioVersion, number>();
  private reference: LoudnessStats | null = null;
  /** Loudness published by the encoder for each rendition, when it has one. */
  private expectedLufs: VersionLoudness = {};
  private voices = new Map<AudioVersion, Voice>();
  private abort: AbortController | null = null;
  private generation = 0;
  private activation = 0;
  private output: Output | null = null;
  private master: GainNode | null = null;
  private engaged = false;
  private ownsMute = false;
  private previousMute = false;
  private startTime = 0;
  private startOffset = 0;
  private running = false;
  private enabled = false;
  private sources: VersionSources = {};
  private observedContext: AudioContext | null = null;
  private deferred: AudioVersion | null = null;
  private kicked = false;
  /** The transport is silent while a chosen rendition finishes decoding. */
  private holding = false;
  private holdStart = 0;
  private holdTimer: ReturnType<typeof setTimeout> | null = null;
  private rewound = false;
  /** Low-priority warm-ups that a real tap is allowed to pre-empt. */
  private warming = new Map<AudioVersion, AbortController>();
  /** Versions with a download actually in flight (as opposed to merely idle). */
  private preparing = new Set<AudioVersion>();
  private contextChanged = () => {
    if (!this.enabled) return;
    if (this.output.context.state !== 'running') this.stopVoices();
    else if (!this.running && !this.transport.paused) void this.activate();
  };

  get loaded(): boolean { return this.enabled; }

  constructor(
    private transport: HTMLAudioElement,
    private getOutput: () => Output,
    private changed: (version: AudioVersion, message: string) => void,
    /** Whether this link can spare bytes for renditions nobody asked for. */
    private canBackgroundWarm: () => boolean = () => false,
  ) {
    transport.addEventListener('playing', () => {
      if (!this.enabled) return;
      this.kick();
      void this.activate();
    });
    /* The original is streamed by the transport itself, so its rendition is
       ready the moment the element can play — no buffer, no second download.
       Reporting it honestly keeps the sound picker from showing "loading" for
       the track the listener is already hearing. */
    const originalReady = () => {
      if (!this.enabled || this.states.original === 'ready') return;
      this.states.original = 'ready';
      this.notify();
    };
    transport.addEventListener('loadedmetadata', originalReady);
    transport.addEventListener('canplay', originalReady);
    for (const event of ['pause', 'waiting', 'seeking', 'ended']) {
      transport.addEventListener(event, () => { this.activation++; this.stopVoices(); });
    }
    transport.addEventListener('seeked', () => { if (this.enabled && !transport.paused) void this.activate(); });
    /* Play has been asked for; if the chosen sound is not in memory yet, start
       the transport silently rather than playing the wrong sound first. */
    transport.addEventListener('play', () => this.holdForPreferred());
    transport.addEventListener('ratechange', () => {
      this.stopVoices(); if (this.enabled && !transport.paused) void this.activate();
    });
    transport.addEventListener('volumechange', () => {
      if (this.master) this.master.gain.setTargetAtTime(transport.volume, this.output.context.currentTime, .01);
    });
  }

  load(sources: VersionSources, preferred: AudioVersion, loudness: VersionLoudness = {}): void {
    this.dispose();
    this.enabled = true;
    this.sources = sources;
    this.expectedLufs = loudness;
    this.requested = preferred;
    this.abort = new AbortController();
    const generation = this.generation;
    try {
      this.output = this.getOutput();
      if (this.observedContext !== this.output.context) {
        this.observedContext?.removeEventListener('statechange', this.contextChanged);
        this.observedContext = this.output.context;
        this.observedContext.addEventListener('statechange', this.contextChanged);
      }
      this.master = this.output.context.createGain();
      this.master.gain.value = this.transport.volume;
      this.master.connect(this.output.destination);
      // Unlock in the selecting gesture, before downloads finish.
      void this.output.context.resume().catch(() => {});
    } catch {
      this.enabled = false;
      this.changed('original', 'Sound switching is unavailable in this browser. Using Original.');
      return;
    }
    for (const version of Object.keys(sources) as AudioVersion[]) this.states[version] = 'loading';
    if (this.transport.readyState >= 1) this.states.original = 'ready';
    // Only the version the listener asked for is prepared, and only once the
    // first note is actually playing.
    //
    // This used to start all three at once. On a real library that meant every
    // play pulled the original, bass and bass-reverb in full — roughly 3x the
    // bytes of the track, competing with the stream the <audio> element was
    // already fetching for the first note. The other renditions are prepared
    // lazily by select() the moment the listener actually asks for one, which
    // is the only time their bytes are worth spending.
    //
    // The original is never prepared here: the native element streams it, and
    // downloading it a second time to build a Web Audio buffer would double the
    // cost of the one version that must start instantly. Its loudness reference
    // is fetched only when a rendition actually needs it (see prepare()).
    this.deferred = preferred !== 'original' && sources[preferred] ? preferred : null;
    this.kicked = false;
    this.holding = false;
    this.rewound = false;
    if (this.holdTimer) { clearTimeout(this.holdTimer); this.holdTimer = null; }
    // The listener already chose this sound: its bytes can start moving now, so
    // that pressing play and the first note are the same sound. Waiting for the
    // 'playing' event instead meant the original had to be audible first.
    const early = this.deferred;
    if (early && sources[early]) void this.prepare(early, sources[early] as string[], this.generation, 'low');
    if (this.transport.readyState >= 3 && !this.transport.paused) this.kick();
    this.notify();
  }

  /** Release the deferred rendition. Called when the transport starts playing
   *  so a background download can never delay the first note. */
  kick(): void {
    if (!this.enabled || this.kicked) return;
    this.kicked = true;
    const version = this.deferred;
    this.deferred = null;
    if (version && this.sources[version] && this.states[version] !== 'ready') {
      void this.prepare(version, this.sources[version], this.generation, 'low');
    }
    // The remaining sounds follow once the opening seconds are safely buffered,
    // and only when the link can spare the bytes.
    const generation = this.generation;
    setTimeout(() => {
      if (generation !== this.generation || !this.canBackgroundWarm()) return;
      this.warmRemaining();
    }, 1500);
  }

  /** Prepare the sounds this listener did not ask for, after the first note.
   *
   * Only worth doing when the transport already has the whole track buffered
   * or the link is clearly fast: those bytes are spare, and they make the next
   * tap on a sound instant. Callers gate this; a slow link keeps them lazy so
   * a background download can never starve the music that is playing. */
  warmRemaining(): void {
    if (!this.enabled) return;
    const pending = (Object.keys(this.sources) as AudioVersion[])
      .filter(version => version !== 'original' && version !== this.deferred
        && this.states[version] === 'loading' && this.sources[version]);
    if (!pending.length) return;
    const generation = this.generation;
    void (async () => {
      for (const version of pending) {
        // Re-checked every lap: the buffer can drain while these run, and the
        // bytes that matter are the ones feeding the track already playing.
        if (generation !== this.generation || !this.spareCapacity()) return;
        const cancel = new AbortController();
        this.warming.set(version, cancel);
        await this.prepare(version, this.sources[version] as string[], generation, 'low', cancel.signal);
        if (this.warming.get(version) === cancel) this.warming.delete(version);
      }
    })();
  }

  /** Whether the current track is buffered far enough ahead that a rendition
   *  download can only use bandwidth the music is not about to need. */
  private spareCapacity(): boolean {
    const audio = this.transport;
    if (audio.readyState < 3) return false;
    const ranges = audio.buffered;
    if (!ranges.length) return false;
    const ahead = ranges.end(ranges.length - 1) - audio.currentTime;
    return audio.readyState === 4 || ahead >= 20;
  }

  select(version: AudioVersion): void {
    if (!this.enabled) return;
    // Asking for the original must not leave a held play silent.
    if (version === 'original') this.releaseHold();
    this.requested = version;
    this.activation++;
    // Prepare on first request. Previously only a 'failed' state re-triggered a
    // download, so a version that had never been prepared (because load() no
    // longer prefetches them all) would never load at all.
    if (this.sources[version] && this.states[version] !== 'ready') {
      // A tap outranks a background warm-up: drop that download and restart it
      // at high priority so the switch gets the whole link.
      const lingering = this.warming.get(version);
      if (lingering) {
        this.warming.delete(version);
        this.preparing.delete(version);
        lingering.abort();
      }
      // 'loading' on its own means nothing is in flight: load() marks every
      // rendition that way and the warm-up may have been skipped for want of
      // spare bandwidth. A tap must always be able to start the download.
      if (lingering || !this.preparing.has(version)) {
        this.states[version] = 'loading';
        void this.prepare(version, this.sources[version], this.generation, 'high');
      }
    }
    this.notify();
    void this.activate();
  }

  private async prepare(version: AudioVersion, urls: string[], generation: number, priority: 'high' | 'low' = 'low', preempt?: AbortSignal): Promise<void> {
    // One download per sound: load(), the play kick and a background warm-up can
    // all ask for the same rendition within the same second.
    if (this.preparing.has(version)) return;
    this.preparing.add(version);
    try {
      await this.prepareSources(version, urls, generation, priority, preempt);
    } finally {
      if (generation === this.generation) this.preparing.delete(version);
    }
  }

  private async prepareSources(version: AudioVersion, urls: string[], generation: number, priority: 'high' | 'low', preempt?: AbortSignal): Promise<void> {
    const signal = this.abort.signal;
    const context = this.output.context;
    // A rendition is level-matched against the song's original, so preparing one
    // needs a loudness reference. The encoder bakes the match into every file it
    // publishes and reports the result, so when that number exists the original
    // is never fetched: the reference is metadata, not 4 MB of audio. Without it
    // (older renditions) the original is still measured — lazily, once, at the
    // moment the listener actually asks for a different sound.
    if (version !== 'original' && !this.reference && !this.expectedLufs[version] && this.sources.original) {
      void this.prepare('original', this.sources.original, generation, priority);
    }
    for (const url of [...new Set(urls)]) {
      if (generation !== this.generation) return;
      // A hung source must not keep its direct-HF fallback pending forever.
      const attempt = new AbortController();
      let timedOut = false;
      const cancel = () => attempt.abort();
      signal.addEventListener('abort', cancel, {once: true});
      if (preempt) {
        if (preempt.aborted) return;
        preempt.addEventListener('abort', cancel, {once: true});
      }
      const timer = setTimeout(() => { timedOut = true; cancel(); }, 30_000);
      try {
        const response = await fetch(url, {signal: attempt.signal, priority} as RequestInit);
        if (!response.ok) throw new Error('Audio unavailable');
        const bytes = await response.arrayBuffer();
        if (generation !== this.generation) return;
        const buffer = await context.decodeAudioData(bytes);
        if (generation !== this.generation) return;
        const ready = this.levelMatch(version, buffer);
        this.buffers.set(version, ready.buffer);
        this.states[version] = 'ready';
        if (this.running) this.addVoice(version);
        this.notify();
        void this.activate();
        return;
      } catch {
        // A newer request owns this version now; it will report the outcome.
        if (generation !== this.generation || signal.aborted || (attempt.signal.aborted && !timedOut)) return;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        preempt?.removeEventListener('abort', cancel);
      }
    }
    if (generation !== this.generation) return;
    this.states[version] = 'failed';
    if (this.requested === version) this.releaseHold();
    const requested = this.requested === version;
    if (requested) this.requested = this.active;
    this.notify(!requested || version === 'original' ? '' : `This sound couldn't load. Keeping ${this.active === 'original' ? 'Original' : 'your current sound'}.`);
    void this.activate();
  }

  private notify(message = ''): void {
    const pending = this.requested !== this.active && this.states[this.requested] === 'loading';
    const hint = pending ? (this.holding ? 'Starting your sound…' : 'Preparing your sound. Music keeps playing…') : '';
    this.changed(this.active, message || hint);
  }

  /** Keep the first note silent while the sound the listener chose decodes.
   *
   * Playback is never blocked: the transport starts immediately, so the tap's
   * autoplay permission is kept and the position advances normally — it is only
   * muted. The moment the rendition is ready it takes over from the song's own
   * start. If it takes longer than PREFERRED_HOLD_MS the original simply starts,
   * which is exactly the old behaviour. */
  private holdForPreferred(): void {
    if (!this.enabled || this.engaged || this.holding) return;
    const version = this.requested;
    if (version === 'original' || !this.sources[version] || this.buffers.has(version)) return;
    if (this.states[version] === 'failed' || this.transport.muted) return;
    this.previousMute = this.transport.muted;
    this.ownsMute = true;
    this.holding = true;
    this.holdStart = this.transport.currentTime;
    this.transport.muted = true;
    this.holdTimer = setTimeout(() => this.releaseHold(), PREFERRED_HOLD_MS);
  }

  /** Undo a hold that never handed off. An engaged deck keeps the mute. */
  private releaseHold(): void {
    if (this.holdTimer) { clearTimeout(this.holdTimer); this.holdTimer = null; }
    if (!this.holding) return;
    this.holding = false;
    if (this.engaged) return;
    this.transport.muted = this.previousMute;
    this.ownsMute = false;
  }

  /**
   * Level-match a decoded rendition to the song's original.
   *
   * Prepared renditions ship ~8.5 LU quieter than the original they belong to,
   * so switching variants jumped in loudness. Renditions are lifted to the
   * original's measured loudness (never the other way around) under a peak
   * ceiling. The original itself is only measured; it is never touched.
   *
   * A rendition can finish decoding before the original, so it is kept aside
   * untouched and matched as soon as the reference exists.
   */
  private levelMatch(version: AudioVersion, buffer: AudioBuffer): {buffer: AudioBuffer} {
    const stats = measureAudioBuffer(buffer);
    if (version === 'original') {
      this.reference = stats;
      // Re-match renditions that finished before the reference existed.
      for (const [other, source] of this.sourceBuffers) {
        if (other === 'original') continue;
        if (this.reference) this.buffers.set(other, this.matchedBuffer(other, source));
      }
      return {buffer};
    }
    if (!this.reference && !this.expectedLufs[version]) {
      this.sourceBuffers.set(version, buffer);
      return {buffer};
    }
    return {buffer: this.matchedBuffer(version, buffer, stats)};
  }

  /** Apply the reference correction to a rendition's untouched source buffer. */
  private matchedBuffer(version: AudioVersion, source: AudioBuffer, precomputed?: LoudnessStats): AudioBuffer {
    // A measured original wins; an encoder's published figure is the fallback
    // for renditions that were matched before they left the encoder.
    const referenceLufs = this.reference?.lufs ?? this.expectedLufs[version];
    if (referenceLufs === undefined || version === 'original') return source;
    const result = matchLevelToReference(bufferChannels(source), source.sampleRate, referenceLufs, precomputed);
    const applied = result?.gainDb ?? 0;
    this.gains.set(version, applied);
    return result ? toAudioBuffer(source, result.channels) : source;
  }

  private async activate(): Promise<void> {
    if (!this.enabled) return;
    if (this.requested === 'original' && this.states.original === 'failed' && this.engaged) {
      this.useNativeOriginal();
      return;
    }
    // The original is never a prepared buffer in the general case: the native
    // element streams it. Asking for it back must return to that stream, not
    // silently keep the current rendition just because no original buffer
    // exists in `buffers`. Without this a bass / reverb switch cannot be
    // undone — the requested sound has no buffer to fall back from.
    if (this.requested === 'original' && !this.buffers.has('original')) {
      this.useNativeOriginal();
      return;
    }
    const target = this.buffers.has(this.requested) ? this.requested : this.active;
    const buffer = this.buffers.get(target);
    // The original native stream is already available while preparations run.
    if (!buffer) {
      if (target === 'original' && !this.engaged) { this.active = 'original'; this.notify(); }
      return;
    }
    if (buffer.duration <= this.transport.currentTime && !this.transport.ended) {
      this.useNativeOriginal('This sound has ended. Continuing with Original.');
      return;
    }
    if (this.transport.paused || this.transport.ended) {
      this.active = target;
      this.notify();
      return;
    }
    const generation = this.generation, activation = ++this.activation;
    const {context} = this.output;
    try { if (context.state !== 'running') await context.resume(); } catch { return; }
    if (generation !== this.generation || activation !== this.activation || this.transport.paused ||
        this.transport.seeking || context.state !== 'running') return;
    // Nothing has been heard yet: the hold kept the transport silent while the
    // chosen sound decoded. Rewind to where play was pressed, so the song starts
    // with the chosen sound instead of joining it a beat late.
    if (this.holding && !this.engaged && !this.rewound) {
      this.rewound = true;
      if (this.transport.currentTime - this.holdStart > .08) {
        try { this.transport.currentTime = this.holdStart; } catch { /* not seekable yet */ }
        // A seek the element refuses must not stall the handoff behind an event
        // that never comes.
        setTimeout(() => { if (this.holding && !this.engaged) void this.activate(); }, 150);
        return;
      }
    }
    if (!this.running) {
      this.startTime = context.currentTime;
      this.startOffset = this.transport.currentTime;
      this.running = true;
      for (const version of this.buffers.keys()) this.addVoice(version);
    }
    if (!this.voices.has(target)) return;
    const handoff = !this.engaged;
    if (!this.ownsMute) {
      this.previousMute = this.transport.muted;
      this.ownsMute = true;
      this.transport.muted = true;
    }
    this.engaged = true;
    // From here the handoff owns the transport's silence, not the hold.
    this.releaseHold();
    const when = Math.max(context.currentTime, this.startTime);
    // Linear complementary gains avoid boosting correlated versions at the
    // midpoint. Retargeting a fade holds its actual instantaneous gain.
    for (const [version, voice] of this.voices) {
      const gain = voice.gain.gain;
      // The first handoff replaces the same original at the same level. It
      // must not introduce a fade-in dip while downloads finish in the background.
      if (handoff && target === 'original' && version === target) gain.setValueAtTime(1, when);
      if (typeof gain.cancelAndHoldAtTime === 'function') gain.cancelAndHoldAtTime(when);
      else { const value = gain.value; gain.cancelScheduledValues(when); gain.setValueAtTime(value, when); }
      gain.linearRampToValueAtTime(version === target ? 1 : 0, when + VERSION_FADE_SECONDS);
    }
    this.active = target;
    this.notify();
  }

  private addVoice(version: AudioVersion): void {
    if (this.voices.has(version) || !this.running) return;
    const {context} = this.output, buffer = this.buffers.get(version);
    const when = Math.max(context.currentTime, this.startTime);
    const offset = this.startOffset + (when - this.startTime) * this.transport.playbackRate;
    if (!buffer || offset >= buffer.duration) return;
    const source = context.createBufferSource(), gain = context.createGain();
    source.buffer = buffer;
    source.playbackRate.value = this.transport.playbackRate;
    gain.gain.value = 0;
    source.connect(gain).connect(this.master);
    source.start(when, Math.max(0, offset));
    this.voices.set(version, {source, gain});
  }

  private stopVoices(): void {
    for (const {source, gain} of this.voices.values()) {
      try { source.stop(); } catch { /* already ended */ }
      source.disconnect(); gain.disconnect();
    }
    this.voices.clear();
    this.running = false;
  }

  private useNativeOriginal(message = ''): void {
    this.releaseHold();
    this.stopVoices();
    if (this.ownsMute) this.transport.muted = this.previousMute;
    this.ownsMute = this.engaged = false;
    this.active = this.requested = 'original';
    this.notify(message);
  }

  dispose(): void {
    this.releaseHold();
    this.generation++;
    this.activation++;
    this.enabled = false;
    this.abort?.abort();
    this.abort = null;
    this.stopVoices();
    this.buffers.clear();
    this.sourceBuffers.clear();
    this.gains.clear();
    this.reference = null;
    this.expectedLufs = {};
    this.sources = {};
    this.deferred = null;
    this.kicked = false;
    this.rewound = false;
    for (const controller of this.warming.values()) controller.abort();
    this.warming.clear();
    this.preparing.clear();
    this.master?.disconnect();
    this.master = null;
    if (this.ownsMute) this.transport.muted = this.previousMute;
    this.ownsMute = this.engaged = false;
    this.active = this.requested = 'original';
    for (const key of Object.keys(this.states)) delete this.states[key];
  }
}
