import type { AudioVersion } from './audio-versions';
import { matchLevelToReference, measureLoudness, toAudioBuffer, type LoudnessStats } from './loudness';

export type VersionSources = Partial<Record<AudioVersion, string[]>>;
export type VersionLoadState = 'loading' | 'ready' | 'failed' | 'unavailable';
export const VERSION_FADE_SECONDS = .12;
/* Processed renditions ship roughly 9 dB below their Original. Without the
 * Original buffer there is no per-track reference to measure, so apply a fixed
 * compensated gain through Web Audio and let the compressor catch peaks. */
const VARIANT_GAIN_DB = 9;
interface Voice {
  source: AudioBufferSourceNode;
  gain: GainNode;
  level: GainNode;
  limiter?: DynamicsCompressorNode;
}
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
  private loudnessWorker: Worker | null = null;
  private workerRequests = new Map<number, {resolve: (value: any) => void; reject: (error: Error) => void}>();
  private workerId = 0;
  private prepTimers = new Map<AudioVersion, number>();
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
  private contextChanged = () => {
    if (!this.enabled) return;
    if (this.output.context.state !== 'running') this.stopVoices();
    else if (!this.running && !this.transport.paused) void this.activate();
  };

  get loaded(): boolean { return this.enabled; }
  hasVersion(version: AudioVersion): boolean { return this.buffers.has(version); }

  constructor(
    private transport: HTMLAudioElement,
    private getOutput: () => Output,
    private changed: (version: AudioVersion, message: string) => void,
  ) {
    transport.addEventListener('playing', () => { if (this.enabled) void this.activate(); });
    for (const event of ['pause', 'waiting', 'seeking', 'ended']) {
      transport.addEventListener(event, () => { this.activation++; this.stopVoices(); });
    }
    transport.addEventListener('seeked', () => { if (this.enabled && !transport.paused) void this.activate(); });
    transport.addEventListener('ratechange', () => {
      this.stopVoices(); if (this.enabled && !transport.paused) void this.activate();
    });
    transport.addEventListener('volumechange', () => {
      if (this.master) this.master.gain.setTargetAtTime(transport.volume, this.output.context.currentTime, .01);
    });
  }

  /** Loudness analysis is the only CPU-heavy step here: a five-minute stereo
   * rendition takes seconds of JS. Keep it in a worker so the audio thread and
   * the control thread never stall while a track is playing. */
  private ensureLoudnessWorker(): Worker | null {
    if (this.loudnessWorker) return this.loudnessWorker;
    if (typeof Worker === 'undefined') return null;
    try {
      const worker = new Worker(new URL('../workers/loudness.worker.ts', import.meta.url), { type: 'module' });
      worker.onmessage = (event) => {
        const pending = this.workerRequests.get(event.data.id);
        if (!pending) return;
        this.workerRequests.delete(event.data.id);
        if (event.data.error) pending.reject(new Error(event.data.error));
        else pending.resolve(event.data);
      };
      worker.onerror = () => {
        for (const pending of this.workerRequests.values()) pending.reject(new Error('Loudness worker failed'));
        this.workerRequests.clear();
        this.loudnessWorker?.terminate();
        this.loudnessWorker = null;
      };
      this.loudnessWorker = worker;
      return worker;
    } catch {
      return null;
    }
  }

  private callLoudnessWorker(message: Record<string, unknown>, transfer: ArrayBuffer[]): Promise<any> {
    const worker = this.ensureLoudnessWorker();
    if (!worker) return Promise.reject(new Error('Worker unavailable'));
    const id = ++this.workerId;
    return new Promise((resolve, reject) => {
      this.workerRequests.set(id, {resolve, reject});
      worker.postMessage({...message, id}, transfer);
    });
  }

  private channelCopies(buffer: AudioBuffer): Float32Array[] {
    const channels: Float32Array[] = [];
    for (let index = 0; index < buffer.numberOfChannels; index++) {
      channels.push(new Float32Array(buffer.getChannelData(index)));
    }
    return channels;
  }

  private async measureBuffer(buffer: AudioBuffer): Promise<LoudnessStats> {
    const channels = this.channelCopies(buffer);
    try {
      const result = await this.callLoudnessWorker(
        {type: 'measure', channels, sampleRate: buffer.sampleRate},
        channels.map((channel) => channel.buffer as ArrayBuffer),
      );
      return result.stats as LoudnessStats;
    } catch {
      // Worker unavailable only in old browsers: keep the feature working.
      return measureLoudness(channels, buffer.sampleRate);
    }
  }

  private async matchBuffer(version: AudioVersion, source: AudioBuffer): Promise<AudioBuffer | null> {
    if (!this.reference) return null;
    const channels = this.channelCopies(source);
    try {
      const result = await this.callLoudnessWorker(
        {type: 'match', channels, sampleRate: source.sampleRate, referenceLufs: this.reference.lufs},
        channels.map((channel) => channel.buffer as ArrayBuffer),
      );
      this.gains.set(version, result.gainDb || 0);
      return toAudioBuffer(source, result.channels as Float32Array[]);
    } catch {
      const result = matchLevelToReference(channels, source.sampleRate, this.reference.lufs);
      if (!result) return source;
      this.gains.set(version, result.gainDb);
      return toAudioBuffer(source, result.channels);
    }
  }

  private async publishPendingVariants(generation: number): Promise<void> {
    for (const [version, source] of [...this.sourceBuffers]) {
      if (generation !== this.generation) return;
      const matched = await this.matchBuffer(version, source);
      if (generation !== this.generation) return;
      if (!matched) continue;
      this.buffers.set(version, matched);
      this.sourceBuffers.delete(version);
      this.states[version] = 'ready';
      this.notify();
      void this.activate();
    }
  }

  private clearPrepTimers(): void {
    for (const timer of this.prepTimers.values()) clearTimeout(timer);
    this.prepTimers.clear();
  }

  private startPreparation(version: AudioVersion, urls: string[], generation: number): void {
    const pending = this.prepTimers.get(version);
    if (pending !== undefined) {
      clearTimeout(pending);
      this.prepTimers.delete(version);
    }
    void this.prepare(version, urls, generation);
  }

  load(sources: VersionSources, preferred: AudioVersion): void {
    this.dispose();
    this.enabled = true;
    this.sources = sources;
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
    this.clearPrepTimers();
    for (const version of ['original', 'bass', 'bass-reverb'] as AudioVersion[]) {
      this.states[version] = sources[version] ? 'loading' : 'unavailable';
    }
    // The remembered choice owns the connection first: the native element is
    // already range-streaming it. The Original reference and the other lanes
    // follow shortly after, so their full-file fetches cannot delay first audio.
    const order = [preferred, ...(Object.keys(sources) as AudioVersion[])]
      .filter((version, index, list) => list.indexOf(version) === index && sources[version]);
    order.forEach((version, index) => {
      const urls = sources[version]!;
      if (index === 0) {
        this.startPreparation(version, urls, generation);
        return;
      }
      const delay = version === 'original' ? 1200 : 2200;
      const timer = window.setTimeout(() => {
        this.prepTimers.delete(version);
        if (generation === this.generation) this.startPreparation(version, urls, generation);
      }, delay);
      this.prepTimers.set(version, timer);
    });
    this.notify();
  }

  select(version: AudioVersion): void {
    if (!this.enabled) return;
    this.requested = version;
    this.activation++;
    // A version chosen by the listener jumps ahead of any staged preparation.
    if (this.prepTimers.has(version) && this.sources[version]) {
      this.startPreparation(version, this.sources[version], this.generation);
    }
    if (this.states[version] === 'failed' && this.sources[version]) {
      this.states[version] = 'loading';
      void this.prepare(version, this.sources[version], this.generation);
    }
    this.notify();
    void this.activate();
  }

  private async prepare(version: AudioVersion, urls: string[], generation: number): Promise<void> {
    const signal = this.abort.signal;
    const context = this.output.context;
    for (const url of [...new Set(urls)]) {
      if (generation !== this.generation) return;
      // A hung source must not keep its direct-HF fallback pending forever.
      const attempt = new AbortController();
      const cancel = () => attempt.abort();
      signal.addEventListener('abort', cancel, {once: true});
      const timer = setTimeout(cancel, 30_000);
      try {
        const response = await fetch(url, {signal: attempt.signal});
        if (!response.ok) throw new Error('Audio unavailable');
        const bytes = await response.arrayBuffer();
        if (generation !== this.generation) return;
        const buffer = await context.decodeAudioData(bytes);
        if (generation !== this.generation) return;
        await this.acceptDecoded(version, buffer, generation);
        if (generation !== this.generation) return;
        if (this.states[version] === 'ready') {
          this.notify();
          void this.activate();
        }
        return;
      } catch {
        if (generation !== this.generation || signal.aborted) return;
      } finally {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
      }
    }
    if (generation !== this.generation) return;
    if (version === 'original') {
      // No reference is available. Publish the stashed renditions unmatched so
      // they remain switchable rather than being stuck in "Preparing" forever.
      for (const [other, source] of this.sourceBuffers) {
        if (this.buffers.has(other)) continue;
        this.buffers.set(other, source);
        this.states[other] = 'ready';
      }
    }
    this.states[version] = 'failed';
    const requested = this.requested === version;
    if (requested) this.requested = this.active;
    this.notify(!requested || version === 'original' ? '' : `This sound couldn't load. Keeping ${this.active === 'original' ? 'Original' : 'your current sound'}.`);
    void this.activate();
  }

  private notify(message = ''): void {
    const pending = this.requested !== this.active && this.states[this.requested] === 'loading';
    this.changed(this.active, message || (pending ? 'Preparing your sound. Music keeps playing…' : ''));
  }

  /**
   * Publish a decoded buffer only when it is safe to play. The Original is the
   * loudness reference; a rendition stays unpublished until it has been matched
   * to that reference, so no stale, quiet buffer can ever be engaged.
   */
  private async acceptDecoded(version: AudioVersion, buffer: AudioBuffer, generation: number): Promise<void> {
    if (version === 'original') {
      this.reference = await this.measureBuffer(buffer);
      if (generation !== this.generation) return;
      this.buffers.set(version, buffer);
      this.states[version] = 'ready';
      await this.publishPendingVariants(generation);
      return;
    }
    if (!this.reference) {
      // Only the selected lane is in this load. Publish it with a safe fixed
      // gain instead of waiting for an Original download that will never come.
      if (!this.sources.original) {
        this.gains.set(version, VARIANT_GAIN_DB);
        this.buffers.set(version, buffer);
        this.states[version] = 'ready';
        return;
      }
      this.sourceBuffers.set(version, buffer);
      return;
    }
    const matched = await this.matchBuffer(version, buffer);
    if (generation !== this.generation) return;
    this.buffers.set(version, matched || buffer);
    this.states[version] = 'ready';
  }

  private async activate(): Promise<void> {
    if (!this.enabled) return;
    if (this.requested === 'original' && this.states.original === 'failed' && this.engaged) {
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
    const handoff = !this.engaged;
    if (!handoff && this.running && target === this.active && this.voices.has(target)) {
      // A rendition finishing in the background must not restart an identical
      // fade that is already settling on the selected sound.
      this.notify();
      return;
    }
    const rearm = !this.running;
    const generation = this.generation, activation = ++this.activation;
    const {context} = this.output;
    try { if (context.state !== 'running') await context.resume(); } catch { return; }
    if (generation !== this.generation || activation !== this.activation || this.transport.paused ||
        this.transport.seeking || context.state !== 'running') return;
    if (!this.running) {
      this.startTime = context.currentTime;
      this.startOffset = this.transport.currentTime;
      this.running = true;
    }
    // A variant published after the first handoff still needs its own source.
    this.addVoice(target);
    if (!this.voices.has(target)) return;
    if (!this.ownsMute) {
      this.previousMute = this.transport.muted;
      this.ownsMute = true;
      this.transport.muted = true;
    }
    this.engaged = true;
    const when = Math.max(context.currentTime, this.startTime);
    // Linear complementary gains avoid boosting correlated versions at the
    // midpoint. Retargeting a fade holds its actual instantaneous gain.
    for (const [version, voice] of this.voices) {
      const gain = voice.gain.gain;
      // The first handoff replaces the native stream at the same playhead.
      // Starting at full level avoids a 120 ms dip into near-silence.
      if (handoff && version === target) gain.setValueAtTime(1, when);
      if (typeof gain.cancelAndHoldAtTime === 'function') gain.cancelAndHoldAtTime(when);
      else { const value = gain.value; gain.cancelScheduledValues(when); gain.setValueAtTime(value, when); }
      // After a waiting/pause/seek the element was muted with no voices. Reach
      // the final level quickly instead of fading up from silence for 120 ms.
      const fade = rearm ? .005 : VERSION_FADE_SECONDS;
      gain.linearRampToValueAtTime(version === target ? 1 : 0, when + fade);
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
    const source = context.createBufferSource(), gain = context.createGain(), level = context.createGain();
    source.buffer = buffer;
    source.playbackRate.value = this.transport.playbackRate;
    level.gain.value = Math.pow(10, (this.gains.get(version) || 0) / 20);
    gain.gain.value = 0;
    let limiter: DynamicsCompressorNode | undefined;
    if (level.gain.value > 1.01) {
      limiter = context.createDynamicsCompressor();
      limiter.threshold.value = -3; limiter.knee.value = 0; limiter.ratio.value = 20;
      limiter.attack.value = .003; limiter.release.value = .1;
      source.connect(level).connect(limiter).connect(gain);
    } else {
      source.connect(level).connect(gain);
    }
    gain.connect(this.master);
    source.start(when, Math.max(0, offset));
    this.voices.set(version, {source, gain, level, limiter});
  }

  private stopVoices(): void {
    for (const {source, gain, level, limiter} of this.voices.values()) {
      try { source.stop(); } catch { /* already ended */ }
      source.disconnect(); level.disconnect(); limiter?.disconnect(); gain.disconnect();
    }
    this.voices.clear();
    this.running = false;
  }

  private useNativeOriginal(message = ''): void {
    this.stopVoices();
    if (this.ownsMute) this.transport.muted = this.previousMute;
    this.ownsMute = this.engaged = false;
    this.active = this.requested = 'original';
    this.notify(message);
  }

  dispose(): void {
    this.generation++;
    this.activation++;
    this.enabled = false;
    this.clearPrepTimers();
    for (const pending of this.workerRequests.values()) pending.reject(new Error('Track changed'));
    this.workerRequests.clear();
    this.abort?.abort();
    this.abort = null;
    this.stopVoices();
    this.buffers.clear();
    this.sourceBuffers.clear();
    this.gains.clear();
    this.reference = null;
    this.sources = {};
    this.master?.disconnect();
    this.master = null;
    if (this.ownsMute) this.transport.muted = this.previousMute;
    this.ownsMute = this.engaged = false;
    this.active = this.requested = 'original';
    for (const key of Object.keys(this.states)) delete this.states[key];
  }
}
