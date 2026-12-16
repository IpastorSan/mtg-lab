import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DB_PATH, openPoolDb } from '@mtg-lab/cards';

import { VIEW_STORAGE_KEY } from '../src/lib/view';
import { hydrated, LANDS_ON_CATALOGUE } from './hydrated';

/**
 * The catalogue, end to end, over the pool the app actually reads.
 *
 * It asserts the things that would make the page useless if they broke — the
 * grid renders cards, a filter round-trips through the URL, a card opens, and
 * each of the two views draws what it says it draws — and nothing about how any
 * of it looks. Layout and colour belong to the brand pass; a smoke test that
 * pinned them would have to be rewritten by it.
 */

/** Scryfall's image CDN, which is the only host this app hotlinks from. */
const SCRYFALL_IMAGES = 'https://cards.scryfall.io/';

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
  await expect(page).toHaveURL(LANDS_ON_CATALOGUE);

  const tiles = page.getByTestId('card-tile');
  await expect(tiles.first()).toBeVisible();
  expect(await tiles.count()).toBeGreaterThan(10);
  await expect(page.getByTestId('result-count')).toContainText('cards');

  await page.screenshot({ path: 'test-results/catalogue.png', fullPage: false });
});

test('a colour filter survives a reload, because it is in the URL', async ({ page }) => {
  await page.goto('/catalogue');
  const before = await page.getByTestId('card-tile').count();
  await hydrated(page);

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
  await expect(drawer.getByTestId('add-to-deck')).toBeEnabled();
});

test('switches to art and back, and says which it is in the URL', async ({ page }) => {
  await page.goto('/catalogue');
  await expect(page.getByTestId('card-tile').first()).toBeVisible();
  await hydrated(page);

  await page.getByRole('button', { name: 'Art', exact: true }).click();
  await expect(page).toHaveURL(/view=art/);

  // The image is Scryfall's own file, hotlinked: the whole point of the view is
  // that the card arrives from their CDN untouched.
  const art = page.getByTestId('card-art').first();
  await expect(art).toBeVisible();
  await expect(art).toHaveAttribute('src', new RegExp(`^${SCRYFALL_IMAGES}`));

  // Back to text, which is not the default, so the URL says so.
  await page.getByRole('button', { name: 'Text', exact: true }).click();
  await expect(page).toHaveURL(/view=text/);
  await expect(page.getByTestId('card-art').first()).toBeHidden();
  await expect(page.getByTestId('card-tile').first()).toContainText('wildcard');
});

test.describe('a first visit, with no view remembered', () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test('opens on the card art, and keeps the default out of the URL', async ({ page }) => {
    await page.goto('/catalogue');
    expect(await page.evaluate(() => document.documentElement.dataset['view'])).toBe('art');
    const art = page.getByTestId('card-art').first();
    await expect(art).toBeVisible();
    await expect(art).toHaveAttribute('src', new RegExp(`^${SCRYFALL_IMAGES}`));
    await expect(page.getByRole('button', { name: 'Art', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page).not.toHaveURL(/view=/);
  });
});

test('the art view survives a reload, because it is in the URL', async ({ page }) => {
  await page.goto('/catalogue?view=art');
  await expect(page.getByTestId('card-art').first()).toBeVisible();

  await page.reload();
  await expect(page).toHaveURL(/view=art/);
  await expect(page.getByTestId('card-art').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Art', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

/**
 * The text view's third reason for existing (`docs/design/pass.md`): forty-eight
 * hotlinked images is forty-eight requests to somebody else's CDN for something
 * nobody asked to see. Both views ship in the same HTML, so that claim is only
 * true while the hidden pane's lazy images stay unfetched — which is what this
 * measures.
 */
test('the text view asks Scryfall for nothing', async ({ page }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(SCRYFALL_IMAGES)) asked.push(request.url());
  });

  await page.goto('/catalogue?view=text');
  await expect(page.getByTestId('card-tile').first()).toBeVisible();
  await page.waitForLoadState('networkidle');

  expect(asked).toEqual([]);
});

test('remembers the view next to the theme, and applies it before React does', async ({ page }) => {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key ?? '', value ?? '');
    },
    [VIEW_STORAGE_KEY, 'art'],
  );

  // `domcontentloaded`, not `load`: the attribute has to be there from the
  // blocking script in `<head>`, long before hydration could set it.
  await page.goto('/catalogue', { waitUntil: 'domcontentloaded' });
  expect(await page.evaluate(() => document.documentElement.dataset['view'])).toBe('art');

  await expect(page.getByTestId('card-art').first()).toBeVisible();
  // ... and the switcher writes the remembered choice back into the URL, so the
  // filters, pages and drawer links built from it carry the view.
  await expect(page).toHaveURL(/view=art/);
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
