import { expect, test } from '@playwright/test';
import { onRequestGet as audio } from '../../functions/api/audio';
import { normalizeHlsFile, parseAudioVersionsIndex } from '../../src/core/audio-versions';
import { compileCatalog, tracksFromCatalogResponse } from '../../src/core/catalog';
// @ts-ignore - plain ESM script, no declarations
import { HLS_VARIANTS, hlsArgs, hlsRevision, masterPlaylist } from '../../scripts/build-streams.mjs';

const REF = 'video:prXvpLr8WIs';
const MASTER = 'stream-hls/prXvpLr8WIs/0123456789abcdef/master.m3u8';

class FakeCache {
  store = new Map<string, Response>();
  async put(request: Request, response: Response): Promise<void> { this.store.set(request.url, response.clone()); }
  async match(request: Request): Promise<Response | undefined> { return this.store.get(request.url)?.clone(); }
}

function installFetch(body: string, status = 200) {
  const original = globalThis.fetch;
  const calls: string[] = [];
  globalThis.fetch = (async (input: any) => {
    calls.push(String(input?.url || input));
    return new Response(body, { status, headers: { 'content-length': String(body.length) } });
  }) as typeof fetch;
  return { calls, restore: () => { globalThis.fetch = original; } };
}

test('segmented encodes are validated, carried through the index and attached only when listed', () => {
  expect(normalizeHlsFile({ path: MASTER, revision: '0123456789abcdef' }))
    .toEqual({ path: MASTER, revision: '0123456789abcdef' });
  for (const path of [
    'https://evil.example/master.m3u8', 'stream-hls/prXvpLr8WIs/master.m3u8',
    'stream-hls/prXvpLr8WIs/0123456789abcdef/v160/index.m3u8',
    'stream-hls/prXvpLr8WIs/0123456789abcdef/../master.m3u8',
    'stream-hls/prXvpLr8WIs/XYZ/master.m3u8',
  ]) expect(normalizeHlsFile({ path })).toBeNull();

  const parsed = parseAudioVersionsIndex({ v: 1, tracks: {}, hls: { [REF]: { path: MASTER, revision: '0123456789abcdef' } } });
  expect(parsed.hls?.[REF]).toEqual({ path: MASTER, revision: '0123456789abcdef' });

  const original = 'originals/Artist - Song [prXvpLr8WIs].opus';
  const versions = { v: 1, tracks: {}, hls: { [REF]: { path: MASTER, revision: '0123456789abcdef' } } };
  const listed = compileCatalog([{ type: 'file', path: original, size: 100 }, { type: 'file', path: MASTER, size: 10 }], {}, versions);
  expect(listed[0].hls).toEqual({ path: MASTER, revision: '0123456789abcdef' });
  expect(tracksFromCatalogResponse({ v: 1, tracks: listed })[0].hls.path).toBe(MASTER);

  const unlisted = compileCatalog([{ type: 'file', path: original, size: 100 }], {}, versions);
  expect(unlisted[0].hls).toBeUndefined();
});

test('the audio Function serves immutable rewritten HLS playlists and cached segments', async () => {
  const cache = new FakeCache();
  (globalThis as any).caches = { default: cache };
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=176000\nv160/index.m3u8\n';
  const stub = installFetch(master);
  try {
    const response = await audio({
      request: new Request(`https://aura.test/api/audio?hls=1&path=${encodeURIComponent(MASTER)}`),
      env: {},
      waitUntil: () => {},
    } as any);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/vnd.apple.mpegurl');
    expect(response.headers.get('cache-control')).toContain('immutable');
    const body = await response.text();
    expect(body).toContain('/api/audio?hls=1&path=stream-hls%2FprXvpLr8WIs%2F0123456789abcdef%2Fv160%2Findex.m3u8');
    expect(body).not.toContain('v160/index.m3u8');
    expect(cache.store.size).toBe(1);
  } finally { stub.restore(); delete (globalThis as any).caches; }
});

test('media playlists rewrite their URI map and segments are audio/mp4', async () => {
  const cache = new FakeCache();
  (globalThis as any).caches = { default: cache };
  const media = '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:6,\nseg000.m4s\n#EXT-X-ENDLIST\n';
  const stub = installFetch(media);
  try {
    const mediaPath = 'stream-hls/prXvpLr8WIs/0123456789abcdef/v160/index.m3u8';
    const response = await audio({
      request: new Request(`https://aura.test/api/audio?hls=1&path=${encodeURIComponent(mediaPath)}`),
      env: {},
      waitUntil: () => {},
    } as any);
    const body = await response.text();
    expect(body).toContain('URI="/api/audio?hls=1&path=stream-hls%2FprXvpLr8WIs%2F0123456789abcdef%2Fv160%2Finit.mp4"');
    expect(body).toContain('/api/audio?hls=1&path=stream-hls%2FprXvpLr8WIs%2F0123456789abcdef%2Fv160%2Fseg000.m4s');

    const segment = await audio({
      request: new Request('https://aura.test/api/audio?hls=1&path=' + encodeURIComponent('stream-hls/prXvpLr8WIs/0123456789abcdef/v160/seg000.m4s')),
      env: {},
      waitUntil: () => {},
    } as any);
    expect(segment.headers.get('content-type')).toBe('audio/mp4');
    expect(segment.headers.get('cache-control')).toContain('immutable');
    expect(await segment.text()).toBe(media);
  } finally { stub.restore(); delete (globalThis as any).caches; }
});

test('HLS paths reject traversal and unknown files, and missing assets answer 404', async () => {
  const stub = installFetch('nope', 404);
  try {
    const invalid = await audio({
      request: new Request('https://aura.test/api/audio?hls=1&path=' + encodeURIComponent('stream-hls/prXvpLr8WIs/0123456789abcdef/../master.m3u8')),
      env: {},
      waitUntil: () => {},
    } as any);
    expect(invalid.status).toBe(400);
    const missing = await audio({
      request: new Request(`https://aura.test/api/audio?hls=1&path=${encodeURIComponent(MASTER)}`),
      env: {},
      waitUntil: () => {},
    } as any);
    expect(missing.status).toBe(404);
  } finally { stub.restore(); }
});

test('encoder writes a segmented ladder and content-addressed revision', () => {
  const args = hlsArgs('in.opus', HLS_VARIANTS[0], -2.5, false);
  expect(args.join(' ')).toContain('-f hls');
  expect(args.join(' ')).toContain('-hls_segment_type fmp4');
  expect(args.join(' ')).toContain('-hls_fmp4_init_filename init.mp4');
  expect(args.join(' ')).toContain('-hls_segment_filename seg%03d.m4s');
  expect(args.join(' ')).not.toContain(process.cwd());

  const master = masterPlaylist();
  expect(master).toContain('#EXT-X-STREAM-INF:BANDWIDTH=176000,CODECS="mp4a.40.2"');
  expect(master).toContain('v160/index.m3u8');
  expect(master).toContain('v96/index.m3u8');
  expect(master.indexOf('v160/index.m3u8')).toBeLessThan(master.indexOf('v96/index.m3u8'));

  const revision = hlsRevision('source-hash');
  expect(revision).toMatch(/^[a-f0-9]{16}$/);
  expect(hlsRevision('source-hash')).toBe(revision);
  expect(hlsRevision('other-hash')).not.toBe(revision);
});
