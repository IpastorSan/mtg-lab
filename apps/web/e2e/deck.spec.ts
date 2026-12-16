import { expect, test, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DB_PATH, openPoolDb } from '@mtg-lab/cards';
import {
  fromArenaText,
  isLegal,
  loadDeck,
  openPool,
  slugify,
  totalCards,
  validateDeck,
  type CardPool,
} from '@mtg-lab/deckbuilder';

import { E2E_DECKS_ROOT } from './decks-root';
import { hydrated } from './hydrated';

/**
 * The deck panel, end to end: a deck built by clicking, in the browser, saved
 * by the server into a file the deck builder package reads back — the same
 * file the TUI agent opens — and an export that the package's own Arena reader
 * turns back into the same deck.
 */

const POOL = fileURLToPath(new URL(`../../../${DEFAULT_DB_PATH}`, import.meta.url));

function pool(): CardPool {
  const db = openPoolDb(POOL, { readOnly: true });
  try {
    return openPool(db);
  } finally {
    db.close();
  }
}

/** Start an empty deck from the Decks page; it opens in the catalogue. */
async function newDeck(page: Page, prefix: string): Promise<string> {
  const name = `${prefix} ${String(Date.now())}`;
  await page.goto('/decks');
  await hydrated(page);
  await page.getByTestId('new-deck-name').fill(name);
  await page.getByTestId('new-deck').click();
  // A server action writes the deck, then redirects to a route the dev server
  // may be compiling for the first time: on a loaded machine that alone can
  // outlast the five-second default.
  await expect(page).toHaveURL(/\/catalogue$/, { timeout: 20_000 });
  await expect(page.getByTestId('deck-panel').getByTestId('deck-name')).toHaveValue(name);
  return name;
}

/** Open the tile's drawer, add `copies`, wait for the count, close it again. */
async function addFromTile(page: Page, tile: ReturnType<Page['getByTestId']>, copies: number) {
  await tile.click();
  const drawer = page.getByTestId('card-drawer');
  await expect(drawer).toBeVisible();
  for (let n = 0; n < copies; n += 1) await drawer.getByTestId('add-to-deck').click();
  await expect(drawer.getByTestId('drawer-deck-count')).toHaveText(`${String(copies)} in deck`);
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
}

test('builds a legal sixty by clicking, saves it, and exports what Arena text reads back', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const name = await newDeck(page, 'E2E Stompy');
  const panel = page.getByTestId('deck-panel');
  await expect(panel.getByTestId('deck-total')).toHaveText('0/60');

  // Nine green creatures, four of each, picked off the grid.
  await page.goto('/catalogue?colors=G&types=creature');
  for (let index = 0; index < 9; index += 1) {
    await addFromTile(page, page.getByTestId('card-tile').nth(index), 4);
  }
  await expect(panel.getByTestId('deck-total')).toHaveText('36/60');
  await expect(panel.getByTestId('deck-legality')).toHaveText('Not legal yet');
  await expect(panel.getByTestId('deck-problems')).toContainText('36 cards');

  // Twenty-four Forests, and the tile says how many are in.
  await page.goto('/catalogue?q=Forest&types=land');
  const forest = page.locator('[data-testid="card-tile"][data-card-name="Forest"]');
  await addFromTile(page, forest, 24);
  await expect(forest.getByTestId('in-deck-count').first()).toHaveText('24 in deck');

  await expect(panel.getByTestId('deck-total')).toHaveText('60/60');
  await expect(panel.getByTestId('deck-legality')).toHaveText('Legal');
  await expect(panel.getByTestId('deck-group-creatures')).toContainText('36');
  await expect(panel.getByTestId('deck-group-lands')).toContainText('24');

  // The panel's own − and + move a line, and validation follows inline.
  await panel.getByRole('button', { name: 'Remove a copy of Forest' }).click();
  await expect(panel.getByTestId('deck-total')).toHaveText('59/60');
  await expect(panel.getByTestId('deck-problems')).toContainText('59 cards');
  await panel.getByRole('button', { name: 'Add a copy of Forest' }).click();
  await expect(panel.getByTestId('deck-legality')).toHaveText('Legal');

  await panel.getByTestId('copy-arena-export').click();
  await expect(panel.getByTestId('copy-arena-export')).toHaveText('Copied');
  const exported = await page.evaluate(() => navigator.clipboard.readText());

  // The file the server wrote is a deck the package loads, legal, sixty cards …
  const cards = pool();
  const saved = loadDeck(slugify(name), { root: E2E_DECKS_ROOT });
  expect(saved.name).toBe(name);
  expect(totalCards(saved)).toBe(60);
  expect(isLegal(validateDeck(saved, cards))).toBe(true);
  // … and its Arena export reads back as the same cards, printings included.
  expect(fromArenaText(exported, cards).main).toEqual(saved.main);
});

test('a starter opens read-only, and a duplicate of it is editable', async ({ page }) => {
  await page.goto('/decks');
  await hydrated(page);
  const starter = page.locator('[data-testid="deck-row"][data-deck-id="starter:cat-attack"]');
  await starter.getByRole('button', { name: 'Open' }).click();
  await expect(page).toHaveURL(/\/catalogue$/, { timeout: 20_000 });

  const panel = page.getByTestId('deck-panel');
  await expect(panel.getByTestId('deck-name')).toHaveText('Cat Attack');
  await expect(panel.getByTestId('deck-total')).toHaveText('60/60');
  await expect(panel.getByRole('button', { name: /Remove a copy/ })).toHaveCount(0);

  await page.getByTestId('card-tile').first().click();
  const drawer = page.getByTestId('card-drawer');
  await expect(drawer.getByTestId('add-to-deck')).toBeDisabled();
  // Closed by its button: with the only action disabled nothing in the drawer
  // has taken focus yet, so Escape may not reach it.
  await drawer.getByRole('button', { name: 'Close' }).click();
  await expect(drawer).toBeHidden();

  await panel.getByRole('button', { name: 'Duplicate to edit' }).click();
  await expect(panel.getByRole('textbox', { name: 'Deck name' })).toHaveValue(/^Cat Attack/);
  await expect(panel.getByRole('button', { name: /Remove a copy/ }).first()).toBeVisible();
});

test('at 400px the panel folds away and nothing scrolls sideways', async ({ page }) => {
  await page.setViewportSize({ width: 400, height: 900 });
  await newDeck(page, 'E2E Narrow');
  await page.goto('/catalogue?q=Forest&types=land');
  const forest = page.locator('[data-testid="card-tile"][data-card-name="Forest"]');
  await addFromTile(page, forest, 2);

  const panel = page.getByTestId('deck-panel');
  const toggle = panel.getByRole('button', { name: /^Deck/ });
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(panel.getByTestId('deck-line')).toBeHidden();
  await toggle.click();
  await expect(panel.getByTestId('deck-line')).toBeVisible();

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});
