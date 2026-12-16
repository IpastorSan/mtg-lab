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
 * `<route>-<land>.png`, or `<name>-<land>.png` for a route given as
 * `name=/route` (`codex=/catalogue loadout=/decks advisor=/chat`).
 *
 * `SCREENSHOT_STATE=<file>` starts each page from a Playwright storage state —
 * the cookies that say which deck is open and which chat session is yours — so
 * the deck and chat screens can be shot with something in them.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { argv, env } from 'node:process';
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
    const state = env['SCREENSHOT_STATE'];
    const page = await browser.newPage({
      viewport: { width: 1440, height: 900 },
      reducedMotion: 'reduce',
      ...(state === undefined || state === '' ? {} : { storageState: state }),
    });
    // These two run in the page, where `globalThis` is the window.
    await page.addInitScript(
      ([key, value]) => {
        globalThis.localStorage.setItem(key, value);
      },
      [STORAGE_KEY, land],
    );
    for (const given of routes) {
      // `name=/route?query`: only an `=` before the first `/` names the file.
      const at = given.indexOf('=');
      const [named, route] =
        at > 0 && !given.slice(0, at).includes('/')
          ? [given.slice(0, at), given.slice(at + 1)]
          : [null, given];
      await page.goto(new URL(route, base).href, { waitUntil: 'networkidle' });
      await page.evaluate(() => globalThis.document.fonts.ready);
      await page.addStyleTag({ content: 'nextjs-portal { display: none !important; }' });
      const name = named ?? (route.replace(/^\//, '').replaceAll('/', '-') || 'home');
      await page.screenshot({ path: join(OUT, `${name}-${land}.png`) });
    }
    await page.close();
  }
} finally {
  await browser.close();
}
