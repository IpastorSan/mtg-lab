import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { STORAGE_KEY } from '../src/lib/theme';
import { LANDS_ON_CATALOGUE } from './hydrated';

/**
 * The Codex, the Loadout and the Advisor's empty dialogue (MTG-63), in two
 * lands at opposite ends of the light: daylit Plains and Swamp at midnight.
 *
 * It holds the pieces to what they promise rather than to how they look: the
 * routes lay out framed panels of their own and the shell's hero frame steps
 * back; a filter section's bookmark says how many of its filters are on;
 * colours are gem sigils, never chips or circles; a tile carries its rarity
 * stone and its owned count outside the card image; the loadout shelves the
 * deck by mana value under a spell-slot curve and seals its export; and every
 * text on those screens still clears AA.
 */

const LANDS = ['plains', 'swamp'] as const;

function remember(page: Page, theme: string) {
  return page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key ?? '', value ?? '');
    },
    [STORAGE_KEY, theme],
  );
}

/** Open a starter from the rack; the server sends the browser to the catalogue. */
async function openStarter(page: Page, slug: string): Promise<void> {
  await page.goto('/decks');
  await page
    .locator(`[data-testid="deck-row"][data-deck-id="starter:${slug}"]`)
    .getByRole('button', { name: 'Open' })
    .click();
  await expect(page).toHaveURL(LANDS_ON_CATALOGUE);
}

/** Every text pair on the page, by axe's colour-contrast rule, and that it measured something. */
async function expectContrast(page: Page): Promise<void> {
  const result = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
  expect(result.violations).toEqual([]);
  expect(result.passes.find((rule) => rule.id === 'color-contrast')?.nodes ?? []).not.toHaveLength(
    0,
  );
}

for (const land of LANDS) {
  test.describe(land, () => {
    test.beforeEach(async ({ page }) => {
      await remember(page, land);
    });

    test('the Codex is framed panels over the land, with bookmarks, gems and slots', async ({
      page,
    }) => {
      await page.goto('/catalogue?colors=R');
      const tile = page.getByTestId('card-tile').first();
      await expect(tile).toBeVisible();

      // The shell's hero frame steps back: no fill and no painted border, so
      // the land shows between the route's own panels — the rail, the grid and
      // the loadout. (The border is the art's: with the manifest's frames in,
      // a shorthand `border-image: none` compiled to nothing and the frame stayed.)
      const hero = page.locator('.frame-hero:has(> [data-shell="open"])');
      await expect(hero).toHaveCount(1);
      expect(
        await hero.evaluate((el) => {
          const style = getComputedStyle(el);
          return [style.backgroundColor, style.borderImageSource];
        }),
      ).toEqual(['rgba(0, 0, 0, 0)', 'none']);
      const panels = page.locator('.codex-open > .codex-panel');
      await expect(panels).toHaveCount(3);
      await expect(page.locator('.codex-panel-title')).toHaveText(['Index', 'Codex', 'Loadout']);

      // The colour section's bookmark counts the one filter on; the others none.
      const colour = page.locator('.codex-bookmark', { hasText: 'Colour identity' });
      await expect(colour).toHaveAttribute('data-active', '');
      await expect(colour.locator('.codex-bookmark-count')).toHaveText('1 on');
      await expect(page.locator('.codex-bookmark', { hasText: 'Type' })).not.toHaveAttribute(
        'data-active',
      );

      // Colours are gems: the Red filter carries the ruby, and no chip.
      const red = page.getByRole('button', { name: /^Red/ });
      await expect(red.locator('.gem-r')).toHaveCount(1);
      await expect(red.locator('.identity-chip')).toHaveCount(0);

      // A tile is a slot with its rarity stone; owned cards show their stack.
      await expect(tile.locator('[data-card-pane="text"]')).toHaveClass(/inventory-slot/);
      await expect(tile.locator('[data-card-pane="text"] .rarity-gem')).toHaveCount(1);
      await expect(page.getByTestId('owned-count').first()).toHaveText(/^\d+ owned$/);

      // The drawer is a hero frame, and the card image in it untouched.
      await tile.click();
      const drawer = page.getByTestId('card-drawer');
      await expect(drawer).toBeVisible();
      await expect(drawer).toHaveClass(/frame-hero/);
      const image = drawer.locator('img').first();
      expect(await image.evaluate((el) => getComputedStyle(el).filter)).toBe('none');
      await expect(drawer).toContainText('Art by');
    });

    test('the art view keeps the rarity stone and the stack under the caption, off the image', async ({
      page,
    }) => {
      await page.goto('/catalogue?view=art&colors=R');
      const art = page.locator('[data-card-pane="art"]').first();
      await expect(art.getByTestId('card-art')).toBeVisible();
      await expect(art.locator('figcaption .rarity-gem')).toHaveCount(1);
      await expect(art.locator('figcaption .rarity-gem')).toHaveAttribute(
        'aria-label',
        /wildcard$/,
      );
    });

    test('the Loadout shelves the deck by mana value, under a spell-slot curve and gems', async ({
      page,
    }) => {
      await openStarter(page, 'cat-attack');
      await page.goto('/decks');

      const loadout = page.getByTestId('deck-panel');
      await expect(loadout.locator('.codex-panel-title')).toHaveText('Loadout');
      await expect(loadout.getByTestId('deck-name')).toHaveText('Cat Attack');
      await expect(page.locator('.codex-open > .codex-panel')).toHaveCount(2);

      // Rows by mana value, cheapest first, the lands last; their counts add up to sixty.
      const rows = loadout.locator('[data-testid^="loadout-row-"]');
      const keys = await rows.evaluateAll((els) =>
        els.map((el) => el.getAttribute('data-testid')?.replace('loadout-row-', '')),
      );
      expect(keys.at(-1)).toBe('lands');
      const values = keys.slice(0, -1).map((key) => Number.parseInt(key ?? '', 10));
      expect(values).toEqual([...values].sort((a, b) => a - b));
      const counts = await rows.evaluateAll((els) =>
        els.map((el) => Number(/, (\d+) cards$/.exec(el.getAttribute('aria-label') ?? '')?.[1])),
      );
      expect(counts.reduce((a, b) => a + b, 0)).toBe(60);

      // The curve is seven spell-slot columns, 0 to 6+.
      await expect(loadout.getByTestId('deck-curve').locator('.spell-slot-column')).toHaveCount(7);
      // Colours are gems with their names, never chips.
      const colours = loadout.getByTestId('deck-identity');
      await expect(colours.locator('.gem').first()).toBeVisible();
      await expect(colours.locator('.identity-chip')).toHaveCount(0);

      // A starter was never simulated here; the line says so and where to ask.
      await expect(loadout.getByTestId('deck-simulation')).toContainText('Not simulated yet');
      // The export is a sealed scroll.
      const scroll = loadout.getByTestId('copy-arena-export');
      await expect(scroll).toHaveClass(/sealed-scroll/);
      await expect(scroll.locator('.seal')).toHaveCount(1);
      await expect(scroll).toHaveText('Copy Arena export');

      await expectContrast(page);
    });

    test('the Advisor greets as the Deckwright, with a portrait and choices, and clears AA', async ({
      page,
    }) => {
      await page.goto('/chat');
      const chat = page.getByTestId('chat-panel');
      await expect(chat).toHaveAttribute('data-ready', 'true');
      await expect(chat.locator('.codex-panel-title')).toHaveText('Advisor');
      await expect(chat.getByRole('heading', { name: 'The Deckwright' })).toBeVisible();
      await expect(chat.getByRole('img', { name: 'Deckwright' }).first()).toBeVisible();

      // A choice fills the box rather than sending.
      await chat.getByRole('button', { name: 'Build a mono-red aggro deck' }).click();
      await expect(page.getByTestId('chat-input')).toHaveValue('Build a mono-red aggro deck');

      await expectContrast(page);
    });
  });
}
