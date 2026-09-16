import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DB_PATH, openPoolDb } from '@mtg-lab/cards';

/**
 * The catalogue, end to end, over the pool the app actually reads.
 *
 * It asserts the three things that would make the page useless if they broke —
 * the grid renders cards, a filter round-trips through the URL, and a card opens
 * — and nothing about how any of it looks. Layout and colour belong to the brand
 * pass; a smoke test that pinned them would have to be rewritten by it.
 */

/** The same file the server reads, so the fixtures are the real 3,479 cards. */
const POOL = fileURLToPath(new URL(`../../../${DEFAULT_DB_PATH}`, import.meta.url));

/**
 * A double-faced card, chosen from the pool rather than hard-coded: which
 * transform card is in Standard changes every time a set rotates, and a test
 * that names one would fail as a calendar rather than as a regression.
 */
function aDoubleFacedCard(): { oracleId: string; name: string } {
  const db = openPoolDb(POOL, { readOnly: true });
  try {
    const row = db
      .prepare("SELECT oracle_id, name FROM cards WHERE layout = 'transform' ORDER BY name LIMIT 1")
      .get();
    if (row === undefined) throw new Error('no transform card in the pool');
    return { oracleId: String(row['oracle_id']), name: String(row['name']) };
  } finally {
    db.close();
  }
}

test('serves the catalogue from the root and fills the grid', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/catalogue$/);

  const tiles = page.getByTestId('card-tile');
  await expect(tiles.first()).toBeVisible();
  expect(await tiles.count()).toBeGreaterThan(10);
  await expect(page.getByTestId('result-count')).toContainText('cards');

  await page.screenshot({ path: 'test-results/catalogue.png', fullPage: false });
});

test('a colour filter survives a reload, because it is in the URL', async ({ page }) => {
  await page.goto('/catalogue');
  const before = await page.getByTestId('card-tile').count();

  await page.getByRole('button', { name: 'Red' }).click();
  await expect(page).toHaveURL(/colors=R/);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Red' })).toHaveAttribute('data-state', 'on');
  const after = await page.getByTestId('card-tile').count();
  expect(after).toBeLessThanOrEqual(before);
  await expect(page.getByTestId('card-tile').first()).toBeVisible();
});

test('opens a card in the drawer, both faces of it', async ({ page }) => {
  const card = aDoubleFacedCard();
  await page.goto(`/catalogue?card=${card.oracleId}`);

  const drawer = page.getByTestId('card-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByText('Front ·')).toBeVisible();
  await expect(drawer.getByText('Back ·')).toBeVisible();
  await expect(drawer.getByText('Arena printings')).toBeVisible();
  await expect(drawer.getByTestId('add-to-deck')).toBeDisabled();
});

test('opens the card the grid was clicked on', async ({ page }) => {
  await page.goto('/catalogue');
  const tile = page.getByTestId('card-tile').first();
  const name = await tile.getAttribute('data-card-name');

  await tile.click();

  const drawer = page.getByTestId('card-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText(name ?? '');
  await expect(page).toHaveURL(/card=/);
});
