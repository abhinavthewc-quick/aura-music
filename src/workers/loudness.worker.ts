/// <reference lib="webworker" />
import { matchLevelToReference, measureLoudness, type LoudnessStats } from '../core/loudness';

type MeasureRequest = { id: number; type: 'measure'; channels: Float32Array[]; sampleRate: number };
type MatchRequest = {
  id: number;
  type: 'match';
  channels: Float32Array[];
  sampleRate: number;
  referenceLufs: number;
  stats?: LoudnessStats;
};
type Request = MeasureRequest | MatchRequest;

self.onmessage = (event: MessageEvent<Request>) => {
  const request = event.data;
  try {
    if (request.type === 'measure') {
      const stats = measureLoudness(request.channels, request.sampleRate);
      (self as unknown as Worker).postMessage({ id: request.id, stats });
      return;
    }
    const result = matchLevelToReference(
      request.channels,
      request.sampleRate,
      request.referenceLufs,
      request.stats,
    );
    (self as unknown as Worker).postMessage({
      id: request.id,
      channels: result ? result.channels : request.channels,
      gainDb: result?.gainDb ?? 0,
      stats: result
        ? {lufs: result.lufs, peak: result.peak} as LoudnessStats
        : request.stats ?? null,
    }, result ? result.channels.map((channel) => channel.buffer as ArrayBuffer) : []);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id: request.id, error: String(error) });
  }
};
