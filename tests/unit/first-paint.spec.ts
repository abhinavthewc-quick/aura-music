import { expect, test } from '@playwright/test';
import { readFileSync } from 'node:fs';

/* What the first paint is made of is decided in the document, before any module
   runs, so it is asserted against the document. */

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

test('the document carries its stylesheet before its markup', () => {
  const stylesheet = html.indexOf('rel="stylesheet"');
  expect(stylesheet).toBeGreaterThan(-1);
  /* Ahead of the body, and ahead of the module that would otherwise have to
     fetch a sheet: a cold load parses its styles before it parses the page. */
  expect(stylesheet).toBeLessThan(html.indexOf('<body'));
  expect(stylesheet).toBeLessThan(html.indexOf('src="/src/main.ts"'));
  /* In the first kilobytes, not after the preconnects and meta tags. */
  expect(stylesheet).toBeLessThan(2048);
});

test('the page is the app colour from its first byte', () => {
  const head = html.indexOf('<head>');
  const guard = html.indexOf('<style id="aura-first-paint">');
  expect(guard).toBeGreaterThan(head);
  expect(guard).toBeLessThan(html.indexOf('rel="stylesheet"'));
  expect(html).toContain('html{background:#000');
});

test('nothing is drawn in front of the page while it loads', () => {
  expect(html).not.toContain('auraLoader');
  expect(html).not.toContain('aura-splash');
  expect(html).not.toContain('auraLiquidCanvas');
});

test('overlays whose sheet travels with the app chunk start closed', () => {
  /* Their hiding rules used to live only in the app chunk's CSS, which arrives
     after the first paint — so the modals, the track sheet and the full player
     painted as raw markup in that window. The guard must close them itself. */
  const guard = html.slice(html.indexOf('<style id="aura-first-paint">'), html.indexOf('</style>', html.indexOf('<style id="aura-first-paint">')));
  expect(guard).toContain('.modal-overlay,.help-overlay,.name-modal{display:none}');
  expect(guard).toContain('.playlist-modal,.playlist-picker,.track-sheet-overlay,.full-player-overlay{position:fixed;inset:0;visibility:hidden;opacity:0;pointer-events:none}');
  /* The closed full player must not be display:none: the app sheet opens it by
     flipping visibility and opacity only. */
  expect(guard).not.toContain('.full-player-overlay{display:none');
});
