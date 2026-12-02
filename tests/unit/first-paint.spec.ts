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
