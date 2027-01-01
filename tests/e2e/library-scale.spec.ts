import { expect, test, type Page } from '@playwright/test';
import { seedAura } from './fixtures';

/* The library is the screen that has to survive a catalogue much larger than
   the 500 tracks it was built against. These tests pin the two properties that
   make that survivable: the collection stays complete in `state.songs` while
   the DOM only paints a chunk of it, and every row keeps working by identity
   after the list has been extended. They seed `state.songs` directly so the
   scale is exact and the suite stays offline. */

const TOTAL = 5000;
const CHUNK = 60;
const ALBUM_COUNT = 50;

async function seedSyntheticLibrary(page: Page) {
  const fixture = await seedAura(page);
  await page.evaluate(({ total, albumCount }) => {
    const app = globalThis as any;
    const songs: any[] = [];
    for (let index = 0; index < total; index += 1) {
      const videoId = 'v' + String(index).padStart(10, '0');
      songs.push({
        id: `hf:Artist ${index % 60} - Track ${index} [${videoId}].opus`,
        title: `Track ${index}`,
        artist: `Artist ${index % 60}`,
        album: `Album ${index % albumCount}`,
        year: '2024',
        duration: 180,
        videoId,
        url: '/__test__/audio/1.wav',
        img: '/aura-logo.png',
        isHf: true,
        size: 4_000_000,
      });
    }
    app.state.songs = songs;
    app.state.hfSongs = songs.slice();
    app.setLibView('tracks');
    app.goTab('tabLibrary');
  }, { total: TOTAL, albumCount: ALBUM_COUNT });
  return fixture;
}

const paintedRows = (page: Page) => page.locator('#librarySongList > .song-item').count();

test('a five-thousand-track library paints one chunk at a time instead of every row', async ({ page }) => {
  const fixture = await seedSyntheticLibrary(page);

  /* The collection is complete, so search, playlists and the queue still see
     every track — only the DOM is windowed. */
  await expect.poll(() => page.evaluate(() => (globalThis as any).state.songs.length)).toBe(TOTAL);
  await expect.poll(() => paintedRows(page)).toBe(CHUNK);

  /* One cover image per painted row, not one per track. This is the failure
     the Home preview already fixed for its own rail: 5,000 <img> tags are a
     cover-image storm on a phone. */
  expect(await page.locator('#librarySongList img').count()).toBeLessThanOrEqual(CHUNK + 1);

  /* A late track stays reachable while most of the list has never been
     painted: search reads the collection, not the DOM. */
  await page.evaluate(() => (globalThis as any).goTab('tabSearch'));
  await page.locator('#searchTabInput').fill('Track 4999');
  await expect(page.locator('#searchResultsLabel')).toHaveText('1 result');
  await expect(page.locator('#searchResultsList .song-item')).toHaveCount(1);

  expect(fixture.pageErrors).toEqual([]);
});

test('the library extends by chunks and keeps every appended row addressable', async ({ page }) => {
  await seedSyntheticLibrary(page);
  await expect.poll(() => paintedRows(page)).toBe(CHUNK);

  /* Scrolling to the sentinel (or pressing it) appends the next chunk. The
     observer can legitimately paint more than one further chunk once the
     sentinel is on screen, so the assertion is "it grew, and it is still a
     small fraction of the library" rather than one exact count. */
  await page.locator('[data-lib-more]').first().click();
  await expect.poll(() => paintedRows(page)).toBeGreaterThan(CHUNK);
  expect(await paintedRows(page)).toBeLessThanOrEqual(CHUNK * 4);

  /* Rows appended after the first paint still carry their identity, which is
     what the delegated handlers and the player resolve against. */
  const lateRow = page.locator('#librarySongList > .song-item').nth(70);
  await expect(lateRow.locator('[data-play-song-id]')).toHaveAttribute('data-play-song-id', /^hf:/);
  await expect(lateRow.locator('[data-like-song-id]')).toHaveCount(1);

  /* No orphan sentinel: the list ends cleanly once the last chunk lands. */
  await page.evaluate((chunk) => {
    const app = globalThis as any;
    app.state.songs = app.state.songs.slice(0, chunk);
    app.setLibView('tracks');
    app.goTab('tabLibrary');
  }, CHUNK);
  await expect.poll(() => paintedRows(page)).toBe(CHUNK);
  await expect(page.locator('#libMore')).toHaveCount(0);
});

test('album groups are chunked and a busy album expands in place', async ({ page }) => {
  await seedSyntheticLibrary(page);
  await page.evaluate(() => {
    const app = globalThis as any;
    app.goTab('tabLibrary');
    app.setLibView('albums');
  });

  /* 50 albums of 100 tracks: the group list itself is windowed, so a large
     library does not paint 5,000 rows just because the reader opened Albums. */
  await expect.poll(() => page.locator('#librarySongList .lib-group').count()).toBe(20);
  const firstGroupRows = page.locator('#librarySongList .lib-group').first().locator('.song-item');
  await expect.poll(() => firstGroupRows.count()).toBe(40);

  /* The remainder is one explicit, labelled action rather than a silent cap. */
  const firstGroup = page.locator('#librarySongList .lib-group').first();
  const expand = firstGroup.locator('[data-gexpand]');
  await expect(expand).toHaveText(/Show all 100 tracks/);
  await expand.click();
  await expect.poll(() => firstGroupRows.count()).toBe(100);
  await expect(firstGroup.locator('[data-gexpand]')).toHaveCount(0);
});
