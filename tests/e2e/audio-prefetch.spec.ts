import { expect, test, type Route } from '@playwright/test';
import { openPlaylist, seedAura, silentAudio } from './fixtures';

/**
 * Streaming is warmed before it is needed, so the play button never waits for
 * a cold edge. These tests pin the two signals the client sends:
 *
 *   - intent (pointer-down / hover / focus) resolves the stream at the edge
 *   - the lead track is filled in the edge while the page is idle
 *   - once a track is playing, the *real* next track in playback order is
 *     warmed too, so a skip is a hit rather than a cold fetch
 *
 * They assert the request shape only; the server's half of the contract lives
 * in tooling/tests/audio-cache.spec.ts.
 */

function serveAudio(route: Route) {
  const audio = silentAudio();
  const range = /bytes=(\d+)-(\d*)/.exec(route.request().headers().range || '');
  if (range) {
    const start = Number(range[1]);
    const end = range[2] ? Math.min(Number(range[2]), audio.length - 1) : audio.length - 1;
    return route.fulfill({status:206, contentType:'audio/wav', headers:{
      'accept-ranges':'bytes', 'content-range':`bytes ${start}-${end}/${audio.length}`,
    }, body:audio.subarray(start,end + 1)});
  }
  return route.fulfill({contentType:'audio/wav', headers:{'accept-ranges':'bytes'}, body:audio});
}

const warmed = (requests: string[], mode: string, path: string) =>
  requests.some(url => url.includes(`warm=${mode}`) && url.includes(encodeURIComponent(path)));

test('pointer-down on a play target warms stream metadata before the click lands', async ({ page }) => {
  await seedAura(page);
  const requests: string[] = [];
  await page.context().route('**/api/audio?*', (route) => {
    requests.push(route.request().url());
    return serveAudio(route);
  });
  await page.evaluate(() => {
    const state = (globalThis as any).state;
    for (const id of [1, 2, 3]) {
      const song = state.songs.find((track: any) => track.id === id);
      song.isHf = true;
      song.hfPath = `originals/${id}.opus`;
    }
  });

  // A real element, delegated the same way every play button is.
  await page.evaluate(() => {
    const target = document.createElement('button');
    target.dataset.playSongId = '1';
    document.body.appendChild(target);
    target.dispatchEvent(new PointerEvent('pointerdown', {bubbles:true}));
    target.remove();
  });

  await expect.poll(() => warmed(requests, 'meta', 'originals/1.opus')).toBe(true);
  // Only a small metadata warm-up occurs here; the media element requests audio
  // ranges after selection rather than draining a possibly-unplayed track.
  const warm = requests.find(url => url.includes('warm=meta') && url.includes(encodeURIComponent('originals/1.opus')));
  expect(warm).toContain('cache=2');
});

test('the next track in playback order gets metadata warmed once the current one plays', async ({ page }) => {
  await seedAura(page);
  const requests: string[] = [];
  await page.context().route('**/api/audio?*', (route) => {
    requests.push(route.request().url());
    return serveAudio(route);
  });
  await page.evaluate(() => {
    const state = (globalThis as any).state;
    for (const id of [1, 2, 3]) {
      const song = state.songs.find((track: any) => track.id === id);
      song.isHf = true;
      song.hfPath = `originals/${id}.opus`;
    }
  });
  await openPlaylist(page);
  await page.locator('[data-play-playlist]').click();
  await expect.poll(() => page.evaluate(() => (globalThis as any).state.audio.readyState)).toBeGreaterThan(0);

  // Playlist p1 is [gamma, alpha]: gamma starts, so alpha is what a skip will
  // start — not simply the next row of the library.
  await expect.poll(() => warmed(requests, 'meta', 'originals/1.opus')).toBe(true);
  const played = await page.evaluate(() => (globalThis as any).state.activeTrack?.hfPath);
  expect(played).toBe('originals/3.opus');
});
