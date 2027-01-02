import { expect, test } from '@playwright/test';
import { onRequestPost as adminPost } from '../../functions/api/admin';
import { compileCatalog, filterCatalogFiles } from '../../src/core/catalog';

const MAIN = 'originals/Artist - Song Title [prXvpLr8WIs].opus';
const OTHER = 'originals/Other - Track [abcdefghijk].opus';
const LOCAL = 'Artist - Local.mp3';
const PRUNED = 'originals/Michael Jackson - Thriller [34Na4j8AVgA].opus';
const MANIFEST_HIDDEN = 'originals/Some Artist - Track [zzzzzzzzzzz].opus';
const STREAM = 'stream/prXvpLr8WIs.m4a';
const VERSION = 'versions/prXvpLr8WIs/bass.mp3';
const HLS = 'stream-hls/prXvpLr8WIs/abcdef0123456789/master.m3u8';

const files = [
  { type: 'file', path: MAIN, size: 4_200_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: STREAM, size: 2_000_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: VERSION, size: 2_100_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: HLS, size: 1_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: 'covers/Artist - Song Title [prXvpLr8WIs].webp', size: 43_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: 'Artist - Song Title.mp3', size: 3_000_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: OTHER, size: 3_500_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: 'Other - Track [abcdefghijk].opus', size: 3_500_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: LOCAL, size: 2_500_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: PRUNED, size: 5_000_000, mtime: '2026-01-01T00:00:00Z' },
  { type: 'file', path: MANIFEST_HIDDEN, size: 3_000_000, mtime: '2026-01-01T00:00:00Z' },
];

const manifest = {
  tracks: {
    prXvpLr8WIs: { t: 'Song Title', a: 'Artist' },
    zzzzzzzzzzz: { t: 'Track', a: 'The Weeknd' },
  },
  artists: {},
};

test('admin library omits derived audio, duplicates and hidden tracks so counts match the public catalogue', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url || input);
    if (url.includes('/tree?')) {
      return new Response(JSON.stringify(files), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    if (url.includes('manifest.json')) {
      return new Response(JSON.stringify(manifest), { status: 200, headers: { 'content-type': 'application/json' } });
    }
    return new Response('{}', { status: 404 });
  }) as typeof fetch;

  try {
    const env = {
      GH_TOKEN: 'offline-github-signing-key',
      GOOGLE_CLIENT_ID: '',
      ADMIN_PASSWORD: 'offline-password',
    };
    const call = (action: string, payload: Record<string, unknown> = {}, credential = '') =>
      adminPost({
        env: env as any,
        request: new Request('https://aura.test/api/admin', {
          method: 'POST',
          body: JSON.stringify({ action, ...payload, credential }),
        }),
      });

    const login = await call('login', { email: 'abhinavthewc@gmail.com', password: env.ADMIN_PASSWORD });
    const { token } = await login.json();
    const response = await call('library', {}, token);
    expect(response.status).toBe(200);
    const body = await response.json();
    const paths: string[] = body.files.map((file: any) => file.path);

    const visibleAudio = paths.filter((path) => /\.(opus|mp3|ogg|m4a|webm)$/i.test(path)).sort();
    expect(visibleAudio).toEqual([LOCAL, MAIN, OTHER].sort());
    expect(paths).not.toContain(STREAM);
    expect(paths).not.toContain(VERSION);
    expect(paths).not.toContain(HLS);
    expect(paths).not.toContain(PRUNED);
    expect(paths).not.toContain(MANIFEST_HIDDEN);
    expect(paths).toContain('covers/Artist - Song Title [prXvpLr8WIs].webp');
    expect(body.videoIds.sort()).toEqual(['abcdefghijk', 'prXvpLr8WIs']);

    const catalog = compileCatalog(
      files.map((file) => ({ ...file, contentType: file.path.endsWith('.webp') ? 'image/webp' : '' })),
      manifest,
      null,
    );
    expect(catalog.map((track) => track.hfPath).sort()).toEqual(visibleAudio);
    expect(filterCatalogFiles(files, manifest).map((file) => file.path)).toEqual(paths);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
