import { expect, test } from '@playwright/test';
import { onRequestGet as audio } from '../../functions/api/audio';
import { onRequestGet as catalog } from '../../functions/api/catalog';
import { onRequestGet as versions } from '../../functions/api/versions';
import { mergeVersions, parseStreamIndex, publishedRevision, resetStreamIndexCache } from '../../functions/lib/stream-index';
import { tracksFromCatalogResponse } from '../../src/core/catalog';

/* The streaming index is an overlay published by the encoder, not by D1. These
   tests pin the rules that make it safe: it can only move bytes for renditions
   the registry already says are ready, and a missing or broken index leaves
   today's playback untouched. */

const REF = 'video:prXvpLr8WIs';
const AUDIO = 'Artist - Song [prXvpLr8WIs].opus';

const base = {
  v: 1 as const,
  source: 'database',
  tracks: {
    [REF]: {
      bass: {path: 'versions/prXvpLr8WIs/bass.mp3', revision: 'old-1', duration: 180},
      'bass-reverb': {path: 'versions/prXvpLr8WIs/bass-reverb.mp3', revision: 'old-2', duration: 180},
    },
  },
};

const overlay = {
  v: 1 as const,
  tracks: {
    [REF]: {
      stream: {path: 'stream/prXvpLr8WIs.m4a', revision: 'new-3', duration: 180, loudness: -14, peak: -1},
      bass: {path: 'versions/prXvpLr8WIs/bass.m4a', revision: 'new-4', loudness: -14, peak: -1},
      'bass-reverb': {path: 'versions/prXvpLr8WIs/bass-reverb.m4a', revision: 'new-5'},
    },
    'video:zzzzzzzzzzz': {stream: {path: 'stream/zzzzzzzzzzz.m4a', revision: 'new-6'}},
  },
};

const db = {
  prepare: () => ({
    all: async () => ({results: [
      {track_ref: REF, mode: 'bass', path: 'versions/prXvpLr8WIs/bass.mp3', duration: 180, revision: 'old-1'},
      {track_ref: REF, mode: 'bass-reverb', path: 'versions/prXvpLr8WIs/bass-reverb.mp3', duration: 180, revision: 'old-2'},
    ]}),
  }),
};

class FakeCache {
  store = new Map<string, Response>();
  async put(request: Request, response: Response): Promise<void> { this.store.set(request.url, response.clone()); }
  async match(request: Request): Promise<Response | undefined> { return this.store.get(request.url)?.clone(); }
}

function stubFetch(index: unknown = overlay) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url || input);
    if (url.includes('catalog/streams.json')) return index ? Response.json(index) : new Response('not found', {status: 404});
    if (url.includes('/tree?')) return Response.json([
      {type: 'file', path: AUDIO, size: 4_000_000},
      {type: 'file', path: 'stream/prXvpLr8WIs.m4a', size: 2_000_000},
    ]);
    if (url.includes('manifest.json')) return Response.json({});
    return new Response('{}', {status: 404});
  }) as typeof fetch;
  return () => { globalThis.fetch = original; };
}

test.beforeEach(() => { resetStreamIndexCache(); });

test('the overlay moves renditions and adds streams without inventing any', () => {
  expect(mergeVersions(base, null)).toBe(base);

  const withStreams = mergeVersions(base, parseStreamIndex(overlay)!);
  expect(withStreams.source).toBe('database');
  expect(withStreams.tracks[REF].bass).toEqual({
    path: 'versions/prXvpLr8WIs/bass.m4a', revision: 'new-4', duration: 180, loudness: -14, peak: -1,
  });
  expect(withStreams.tracks[REF]['bass-reverb'].path).toBe('versions/prXvpLr8WIs/bass-reverb.m4a');
  expect(withStreams.streams?.[REF]?.path).toBe('stream/prXvpLr8WIs.m4a');
  expect(withStreams.streams?.['video:zzzzzzzzzzz']?.path).toBe('stream/zzzzzzzzzzz.m4a');
  // The registry's own payload is never mutated.
  expect(base.tracks[REF].bass.path).toBe('versions/prXvpLr8WIs/bass.mp3');
});

test('a rendition the registry has not published stays unpublished', () => {
  const merged = mergeVersions({...base, tracks: {}}, parseStreamIndex(overlay)!);
  expect(merged.tracks).toEqual({});
  expect(merged.streams?.[REF]?.path).toBe('stream/prXvpLr8WIs.m4a');
});

test('malformed indexes are ignored rather than half-applied', () => {
  expect(parseStreamIndex(null)).toBeNull();
  expect(parseStreamIndex({v: 2, tracks: {}})).toBeNull();
  expect(parseStreamIndex({v: 1, tracks: []})).toBeNull();
  expect(parseStreamIndex({v: 1, tracks: {}})).toBeNull();
  expect(parseStreamIndex({v: 1, tracks: {
    [REF]: {stream: {path: 'https://evil.example/a.m4a'}},
    'not-a-ref': {stream: {path: 'stream/prXvpLr8WIs.m4a'}},
  }})).toBeNull();
  // A rendition entry may not be served from the stream directory, and vice versa.
  expect(parseStreamIndex({v: 1, tracks: {[REF]: {bass: {path: 'stream/prXvpLr8WIs.m4a'}}}})).toBeNull();
  expect(parseStreamIndex({v: 1, tracks: {[REF]: {stream: {path: 'versions/prXvpLr8WIs/bass.m4a'}}}})).toBeNull();
});

test('/api/versions serves the overlay so one request carries both answers', async () => {
  const restore = stubFetch();
  try {
    const response = await versions({env: {VERSION_DB: db}, request: new Request('https://aura.test/api/versions')} as any);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toContain('max-age=300');
    const body = await response.json() as any;
    expect(body.streams[REF].path).toBe('stream/prXvpLr8WIs.m4a');
    expect(body.tracks[REF].bass.path).toBe('versions/prXvpLr8WIs/bass.m4a');
  } finally { restore(); }
});

test('/api/versions still answers when the index cannot be read', async () => {
  const restore = stubFetch(null);
  try {
    const response = await versions({env: {VERSION_DB: db}, request: new Request('https://aura.test/api/versions')} as any);
    const body = await response.json() as any;
    expect(body.streams).toBeUndefined();
    expect(body.tracks[REF].bass.path).toBe('versions/prXvpLr8WIs/bass.mp3');
  } finally { restore(); }
});

test('/api/catalog plays the stream even when the registry is unreachable', async () => {
  const restore = stubFetch();
  (globalThis as any).caches = {default: new FakeCache()};
  try {
    const response = await catalog({env: {}, request: new Request('https://aura.test/api/catalog')} as any);
    expect(response.status).toBe(200);
    const body = await response.json() as any;
    const track = body.tracks.find((item: any) => item.videoId === 'prXvpLr8WIs');
    expect(track.stream.path).toBe('stream/prXvpLr8WIs.m4a');
    // The wire payload stays compact; the client rebuilds the same tuning URL.
    expect(track.url).toBeUndefined();
    const [rebuilt] = tracksFromCatalogResponse(body);
    expect(decodeURIComponent(rebuilt.url)).toContain('path=stream/prXvpLr8WIs.m4a');
    expect(rebuilt.hfPath).toBe(AUDIO);
  } finally { restore(); }
});

test('the published revision is what makes a stream immutable and edge-cacheable', async () => {
  const originalFetch = globalThis.fetch;
  const cache = new FakeCache();
  (globalThis as any).caches = {default: cache};
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url || input);
    if (url.includes('catalog/streams.json')) return Response.json(overlay);
    return new Response(new Uint8Array(2048).fill(7), {status: 200});
  }) as typeof fetch;
  try {
    expect(await publishedRevision('Angelrider/sonora', 'stream/prXvpLr8WIs.m4a')).toBe('new-3');
    expect(await publishedRevision('Angelrider/sonora', 'stream/unknown.m4a')).toBe('');

    const request = () => new Request('https://aura.test/api/audio?path=stream%2FprXvpLr8WIs.m4a&cache=2&v=new-3');
    const first = await audio({request: request(), env: {}, waitUntil: () => {}} as any);
    expect(first.status).toBe(200);
    expect(first.headers.get('x-aura-revision')).toBe('new-3');
    // Immutable only when the caller pinned the same revision the encoder published.
    expect(first.headers.get('cache-control')).toContain('immutable');
    await first.arrayBuffer();

    const second = await audio({request: request(), env: {}, waitUntil: () => {}} as any);
    expect(second.headers.get('x-aura-cache')).toBe('HIT-EDGE');
    await second.arrayBuffer();

    const stale = await audio({request: new Request('https://aura.test/api/audio?path=stream%2FprXvpLr8WIs.m4a&v=old'), env: {}, waitUntil: () => {}} as any);
    expect(stale.headers.get('cache-control')).toContain('must-revalidate');
    await stale.arrayBuffer();
  } finally {
    globalThis.fetch = originalFetch;
    delete (globalThis as any).caches;
  }
});
