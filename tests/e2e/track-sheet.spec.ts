import { expect, test } from '@playwright/test';
import { seedAura } from './fixtures';

/* The three-dot track menu is a bottom sheet on phones and a centred dialog
   on desktop. Only the phone sheet needs its own close cross. */

test('the phone track menu has a cross that closes it, the desktop dialog does not', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await seedAura(page);
  await page.evaluate(() => (globalThis as any).openTrackMenu(null, 1));
  await expect(page.locator('#trackSheet')).toBeVisible();
  const close = page.locator('#trackSheetCloseBtn');
  await expect(close).toBeVisible();
  await expect(close).toHaveAccessibleName('Close track options');
  await close.click();
  await expect(page.locator('#trackSheetOverlay')).not.toHaveClass(/active/);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(() => (globalThis as any).openTrackMenu(null, 1));
  await expect(page.locator('#trackSheet')).toBeVisible();
  await expect(page.locator('#trackSheetCloseBtn')).toBeHidden();
});
