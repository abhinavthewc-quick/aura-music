import { expect, test, type Page } from '@playwright/test';
import { currentTitle, openPlaylist, seedAura } from './fixtures';

/* The room light: the artwork is the only lamp. These tests pin the light to
   the cover colour instead of to a screenshot, so a quieter palette cannot
   silently turn the ambient layer off again. */

const viewports = [
  { label: 'phone', width: 320, height: 800 },
  { label: 'mobile', width: 390, height: 844 },
  { label: 'tablet', width: 768, height: 1024 },
  { label: 'desktop', width: 1440, height: 900 },
];

/** Give every seeded song a vivid cover so the artwork scan yields a colour. */
async function paintVividCover(page: Page) {
  await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    const gradient = ctx.createLinearGradient(0, 0, 64, 64);
    gradient.addColorStop(0, '#ff2d55');
    gradient.addColorStop(0.5, '#ff9500');
    gradient.addColorStop(1, '#5856d6');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, 64, 64);
    const url = canvas.toDataURL();
    for (const song of (globalThis as any).state.songs) song.img = url;
  });
}

async function openPlayer(page: Page, width: number) {
  await openPlaylist(page);
  await page.locator('[data-play-playlist]').click();
  await expect.poll(() => currentTitle(page)).toBe('Gamma');
  if (width >= 900) await page.locator('#miniExpandBtn').click();
  else await page.locator('#miniPlayer .song-info').click();
  await expect(page.locator('#fullPlayerOverlay')).toHaveClass(/active/);
  await expect(page.locator('#fullPlayerOverlay')).toHaveCSS('opacity', '1');
}

const ambient = (page: Page) => page.evaluate(() => ({
  neutral: getComputedStyle(document.documentElement).getPropertyValue('--ambient-rgb').trim(),
  cover: document.documentElement.classList.contains('has-dyn-color'),
  glow: getComputedStyle(document.querySelector('.fp-bg') as HTMLElement, '::before').backgroundImage,
  wash: [...document.querySelectorAll<HTMLElement>('.fp-bg-layer.fp-bg-on')]
    .map((layer) => layer.style.background).join('|'),
  halo: getComputedStyle(document.querySelector('#fullPlayerArt') as HTMLElement).getPropertyValue('--art-shadow').trim(),
  home: document.querySelector('.home-ambient')
    ? getComputedStyle(document.querySelector('.home-ambient') as HTMLElement).backgroundImage : '',
  overflow: document.documentElement.scrollWidth - window.innerWidth,
}));

test.describe('ambient light', () => {
  for (const { label, width, height } of viewports) {
    test(`the home shelf is lit from the top on ${label}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await seedAura(page);
      const before = await ambient(page);
      expect(before.home).toContain('radial-gradient');
      expect(before.overflow, 'the room light must not widen the page').toBeLessThanOrEqual(1);

      await paintVividCover(page);
      await openPlaylist(page);
      await page.locator('[data-play-playlist]').click();
      await expect.poll(() => currentTitle(page)).toBe('Gamma');
      const after = await ambient(page);
      expect(after.cover, 'the cover must switch the room light on').toBe(true);
      expect(after.neutral).not.toBe('150, 150, 150');
      expect(after.overflow).toBeLessThanOrEqual(1);
    });

    test(`the full player's light follows its cover on ${label}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await seedAura(page);
      await paintVividCover(page);
      await openPlayer(page, width);
      await expect.poll(async () => (await ambient(page)).cover).toBe(true);
      const room = await ambient(page);
      expect(room.glow, 'the room needs a painted bloom').toContain('radial-gradient');
      expect(room.glow).toContain('rgba(');
      expect(room.wash, 'the crossfading wash must have a gradient on screen').toContain('linear-gradient');
      expect(room.halo, 'the cover must cast a coloured shadow').toMatch(/^rgba?\(/);
      expect(room.overflow).toBeLessThanOrEqual(1);
    });
  }

  test('the header carries no track title, only the two controls', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedAura(page);
    await openPlayer(page, 390);
    await expect(page.locator('#fullHeaderTitle')).toBeHidden();
    await expect(page.locator('#closeFullPlayerBtn')).toBeVisible();
    await expect(page.locator('#fullHeaderMenuBtn')).toBeVisible();
    await expect(page.locator('#fullTitle')).toHaveText('Gamma');
  });

  test('the phone lyrics sheet has no cross, the desktop panel keeps one', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedAura(page);
    await openPlayer(page, 390);
    await page.locator('#playerTabLyricsBtn').click();
    await expect(page.locator('#upNextSheet')).toHaveClass(/active/);
    await expect(page.locator('#upNextCloseBtn')).toBeHidden();
    await expect(page.locator('#ytmTabQueueBtn')).toBeVisible();

    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.locator('#upNextCloseBtn')).toBeVisible();
  });

  test('tapping the player around the phone sheet puts the sheet away', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedAura(page);
    await openPlayer(page, 390);
    await page.locator('#playerTabLyricsBtn').click();
    await expect(page.locator('#upNextSheet')).toHaveClass(/active/);
    await page.mouse.click(195, 80);
    await expect(page.locator('#upNextSheet')).toBeHidden();
    await expect(page.locator('#fullPlayerOverlay')).toHaveClass(/active/);
  });

  test('a grey cover leaves the room as it is instead of going blank', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await seedAura(page);
    await paintVividCover(page);
    await openPlayer(page, 390);
    await expect.poll(async () => (await ambient(page)).cover).toBe(true);
    // The seeded fixture art is grey: scanning it clears the colour instead of
    // cross-fading to an empty layer, which is what looked like dead light.
    await page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 32; canvas.height = 32;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = '#8a8a8a';
      ctx.fillRect(0, 0, 32, 32);
      const url = canvas.toDataURL();
      for (const song of (globalThis as any).state.songs) song.img = url;
      (globalThis as any).playSong(0);
    });
    await expect.poll(async () => (await ambient(page)).cover).toBe(false);
    // Nothing is left switched on, and the last real gradient is still in the
    // DOM rather than replaced by a blank layer claiming to be lit.
    await expect(page.locator('.fp-bg-layer.fp-bg-on')).toHaveCount(0);
    const washes = await page.locator('.fp-bg-layer').evaluateAll(
      (layers) => layers.map((layer) => (layer as HTMLElement).style.background));
    expect(washes.some((wash) => wash.includes('linear-gradient'))).toBe(true);
  });
});
