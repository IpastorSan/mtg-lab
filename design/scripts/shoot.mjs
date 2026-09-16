/**
 * Screenshot docs/design/preview.html once per theme, full page, into
 * docs/design/screenshots/. Run from the repo root:
 *
 *   mise exec -- npx --yes playwright@latest install chromium
 *   mise exec -- node design/scripts/shoot.mjs
 *
 * `playwright` resolves from the npx cache the line above populates; the repo has no
 * playwright dependency of its own.
 */
import { chromium } from 'playwright';
import { mkdir } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const THEMES = ['plains', 'island', 'mountain', 'forest', 'swamp'];
const page_url = pathToFileURL(new URL('../../docs/design/preview.html', import.meta.url).pathname).href;
const OUT = new URL('../../docs/design/screenshots/', import.meta.url).pathname;
await mkdir(OUT, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
await page.goto(page_url, { waitUntil: 'networkidle' });
await page.evaluate(() => document.fonts.ready);

// The paper grain is a `position: fixed` pseudo-element, and Chromium paints a fixed
// element once per viewport — a `fullPage: true` capture would therefore show a hard
// seam at 900px that no real reader ever sees. Grow the viewport to the whole document
// instead and take an ordinary shot.
const height = await page.evaluate(() => document.documentElement.scrollHeight);
await page.setViewportSize({ width: 1280, height });

for (const theme of THEMES) {
  await page.evaluate((t) => {
    document.querySelector(`.land[data-set="${t}"]`).click();
  }, theme);
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${OUT}${theme}.png` });
  console.log(`shot ${theme}`);
}

await browser.close();
