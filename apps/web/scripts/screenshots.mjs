/**
 * Screenshot routes in every land, for `docs/design/screenshots/v2/`.
 *
 *   mise exec -- pnpm web dev                       # in one shell
 *   node scripts/screenshots.mjs                    # catalogue and benchmarks
 *   node scripts/screenshots.mjs http://localhost:3000 /decks /chat
 *
 * Against a running server with the repository's own data rather than inside
 * `pnpm web e2e`, whose fixture runs and scratch decks are not what the screens
 * look like in use. 1440×900, reduced motion (so the ember canvas is not caught
 * mid-flight), fonts loaded, and the Next dev indicator hidden. Writes
 * `<route>-<land>.png`.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { argv } from 'node:process';
import { URL } from 'node:url';

import { chromium } from '@playwright/test';

import { STORAGE_KEY, THEMES } from '../src/lib/theme.ts';

const OUT = join(import.meta.dirname, '../../../docs/design/screenshots/v2');

const [base = 'http://localhost:3000', ...given] = argv.slice(2);
const routes = given.length > 0 ? given : ['/catalogue', '/benchmarks'];

mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
try {
  for (const { value: land } of THEMES) {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
    });
    // These two run in the page, where `globalThis` is the window.
    await page.addInitScript(
      ([key, value]) => {
        globalThis.localStorage.setItem(key, value);
      },
      [STORAGE_KEY, land],
    );
    for (const route of routes) {
      await page.goto(new URL(route, base).href, { waitUntil: 'networkidle' });
      await page.evaluate(() => globalThis.document.fonts.ready);
      await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
      const name = route.replace(/^\//, '').replaceAll('/', '-') || 'home';
      await page.screenshot({ path: join(OUT, `${name}-${land}.png`) });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
