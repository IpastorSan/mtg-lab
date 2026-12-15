import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DB_PATH, openPoolDb } from '@mtg-lab/cards';

/**
 * The search box, end to end: what it ranks first, and that it says which
 * search answered. Card names are chosen from the pool rather than written
 * down, for the reason `catalogue.spec.ts` gives — a test that names a card
 * fails as a calendar when Standard rotates.
 */

const POOL = fileURLToPath(new URL(`../../../${DEFAULT_DB_PATH}`, import.meta.url));

function onePoolValue(sql: string): string | number | null {
  const db = openPoolDb(POOL, { readOnly: true });
  try {
    const row = db.prepare(sql).get();
    return row === undefined ? null : (Object.values(row)[0] as string | number);
  } finally {
    db.close();
  }
}

/**
 * Whether `cards build --embed` has run. `card_embed_meta` is written next to
 * every vector and is what the search itself reads to choose its mode, and it
 * needs no extension to count.
 */
const hasVectors = () => Number(onePoolValue('SELECT COUNT(*) FROM card_embed_meta')) > 0;

/** A one-word name nothing else could be confused with: the longest one in Standard. */
const aDistinctName = () =>
  String(
    onePoolValue(
      `SELECT name FROM cards WHERE legal_standard = 1 AND name NOT LIKE '% %'
       AND name NOT LIKE '%/%' AND name NOT LIKE '%-%' ORDER BY length(name) DESC, name LIMIT 1`,
    ),
  );

test('a paraphrase finds a deathtouch card, typed into the box', async ({ page }) => {
  test.skip(!hasVectors(), 'the pool has no vectors: run pnpm cards build --embed');

  await page.goto('/catalogue');
  await page.getByRole('searchbox', { name: 'Search cards' }).fill('kills anything it touches');
  await expect(page).toHaveURL(/q=kills/);
  await expect(page.getByTestId('search-mode')).toHaveText('hybrid');

  const tiles = page.getByTestId('card-tile');
  await expect(tiles.first()).toBeVisible();
  const topTen = (await tiles.allTextContents()).slice(0, 10);
  expect(topTen.some((text) => /deathtouch/i.test(text))).toBe(true);
});

test('an exact card name still ranks first, and says which search answered', async ({ page }) => {
  const name = aDistinctName();
  await page.goto(`/catalogue?q=${encodeURIComponent(name)}`);

  await expect(page.getByTestId('card-tile').first()).toHaveAttribute('data-card-name', name);
  await expect(page.getByTestId('search-mode')).toHaveText(hasVectors() ? 'hybrid' : 'text');
});

test('the ranks toggle shows where each hit came from, and the drawer adds it up', async ({
  page,
}) => {
  const name = aDistinctName();
  await page.goto(`/catalogue?q=${encodeURIComponent(name)}`);
  await expect(page.getByTestId('hit-ranks').first()).toBeHidden();

  await page.getByRole('button', { name: 'Ranks' }).click();
  await expect(page).toHaveURL(/ranks=1/);
  await expect(page.getByTestId('hit-ranks').first()).toContainText('BM25 #1');

  await page.getByTestId('card-tile').first().click();
  await expect(page.getByTestId('hit-ranks-detail')).toContainText('#1 of the text list');
});
