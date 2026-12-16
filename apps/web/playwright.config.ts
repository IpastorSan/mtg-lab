import { defineConfig, devices } from '@playwright/test';

import { E2E_BENCHMARKS_DIR } from './e2e/benchmarks-dir';
import { E2E_DECKS_ROOT } from './e2e/decks-root';
import { VIEW_STORAGE_KEY } from './src/lib/view';

/**
 * One browser, one smoke test, against a real dev server on a real pool.
 *
 * Port 3100 rather than 3000 so a run cannot collide with — or silently reuse —
 * the dev server someone already has open, and `reuseExistingServer` is off for
 * the same reason: the point of the test is that a cold start serves the
 * catalogue. The browser comes from the shared Playwright cache that mise's
 * `npm:playwright` installs into; `playwright install chromium` fills it.
 *
 * `localhost` and not `127.0.0.1`: `next dev` refuses to serve its own chunks to
 * an origin it was not started on, so the page would load with no JavaScript and
 * every interactive test would fail for the wrong reason.
 */
const PORT = 3100;

/**
 * The chat runs against the deck builder's scripted stand-in model
 * (`packages/deckbuilder/scripts/scripted-model/server.ts`), the one its own
 * e2e uses: no key, no cost, the same tool path. It listens here, and the app
 * is told to talk to it as `scripted/scripted`.
 */
const SCRIPTED_MODEL_PORT = 3101;

export default defineConfig({
  testDir: './e2e',
  globalSetup: './e2e/global-setup.ts',
  fullyParallel: true,
  forbidOnly: process.env['CI'] !== undefined,
  reporter: process.env['CI'] !== undefined ? 'list' : [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${String(PORT)}`,
    trace: 'retain-on-failure',
    // Every page starts with the text view remembered, so a spec that never asks
    // for art never fetches Scryfall images: the suite stays off the network.
    // The specs about the default itself clear this (`catalogue.spec.ts`).
    storageState: {
      cookies: [],
      origins: [
        {
          origin: `http://localhost:${String(PORT)}`,
          localStorage: [{ name: VIEW_STORAGE_KEY, value: 'text' }],
        },
      ],
    },
  },
  // The chat runs last, on its own: its agent works in the dev server's own
  // process — loading the extension, searching the pool, simulating — and
  // while it does, the other specs' pages hydrate late enough to miss their
  // five-second waits.
  projects: [
    {
      name: 'chromium',
      testIgnore: /chat\.spec\.ts$/,
      use: { ...devices['Desktop Chrome'] },
    },
    {
      name: 'chat',
      testMatch: /chat\.spec\.ts$/,
      dependencies: ['chromium'],
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: `node ../../packages/deckbuilder/scripts/scripted-model/server.ts ${String(SCRIPTED_MODEL_PORT)}`,
      // Any request gets a scripted answer, a GET included, which is all the wait needs.
      url: `http://127.0.0.1:${String(SCRIPTED_MODEL_PORT)}/`,
      reuseExistingServer: false,
    },
    {
      command: `pnpm run dev --port ${String(PORT)}`,
      url: `http://localhost:${String(PORT)}/catalogue`,
      reuseExistingServer: false,
      // Decks the suite builds — the chat's included, with its sessions — are
      // saved here, never into `data/`; benchmarks are read from the fixture
      // runs `global-setup.ts` writes.
      env: {
        MTG_LAB_DECKS_ROOT: E2E_DECKS_ROOT,
        MTG_LAB_BENCHMARKS_DIR: E2E_BENCHMARKS_DIR,
        MTG_LAB_CHAT_MODEL: 'scripted/scripted',
        MTG_SCRIPTED_MODEL_PORT: String(SCRIPTED_MODEL_PORT),
      },
      timeout: 120_000,
    },
  ],
});
