import { expect, test, type Page } from '@playwright/test';

import { STORAGE_KEY, THEMES } from '../src/lib/theme';

/**
 * The Codex shell: the land picker in the lower-right corner, the backdrop, the
 * ember canvas and the art budget.
 *
 * The picker is the theme switcher the header used to carry, moved into a
 * floating pill; these hold it to the same promises — it switches, it is
 * remembered, a returning visitor never sees the wrong land, and it works from
 * the keyboard alone.
 */

function remember(page: Page, theme: string) {
  return page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key ?? '', value ?? '');
    },
    [STORAGE_KEY, theme],
  );
}

/**
 * Wait until React has hydrated, so a click lands on a handler rather than on
 * server HTML. The ember canvas is the tell: its effect sizes it to the window
 * on mount (reduced motion or not), and until then it is a default 300 px wide.
 */
function hydrated(page: Page) {
  return page.waitForFunction(
    () => document.querySelector<HTMLCanvasElement>('canvas.embers')?.width !== 300,
  );
}

const themeOf = (page: Page) => page.evaluate(() => document.documentElement.dataset['theme']);

test('switches the land and names it in the pill', async ({ page }) => {
  await page.goto('/catalogue');
  await hydrated(page);
  const picker = page.getByRole('group', { name: 'Land' });
  await expect(picker.getByRole('button', { name: 'Plains' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );

  await picker.getByRole('button', { name: 'Island' }).click();

  expect(await themeOf(page)).toBe('island');
  await expect(picker.getByRole('button', { name: 'Island' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(picker.getByRole('button', { name: 'Plains' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(picker).toContainText('Island');
  // The tabs moved off the header with it: no theme buttons are left up there.
  await expect(page.locator('header [data-theme-option]')).toHaveCount(0);
});

test('remembers the land across a reload', async ({ page }) => {
  await page.goto('/benchmarks');
  await hydrated(page);
  await page.getByRole('button', { name: 'Forest' }).click();
  expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe('forest');

  await page.reload();
  expect(await themeOf(page)).toBe('forest');
  await expect(page.getByRole('button', { name: 'Forest' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('paints the remembered land before any script but the head one runs', async ({ page }) => {
  await remember(page, 'swamp');
  // No bundle at all: React never runs, so whatever theme the page shows was
  // set by the blocking script in <head> — which is what stops the flash.
  await page.route('**/_next/static/**/*.js', (route) => route.abort());
  await page.goto('/catalogue', { waitUntil: 'domcontentloaded' });

  expect(await themeOf(page)).toBe('swamp');
  const ground = await page.evaluate(
    () => getComputedStyle(document.querySelector('[data-testid="backdrop"]')!).backgroundColor,
  );
  // Swamp's backdrop base, #0b0910, not Plains' daylight.
  expect(ground).toBe('rgb(11, 9, 16)');
});

test('works from the keyboard: one tab stop, arrows, Home and End', async ({ page }) => {
  await remember(page, 'island');
  await page.goto('/catalogue');
  await hydrated(page);
  const picker = page.getByTestId('land-picker');
  const island = picker.getByRole('button', { name: 'Island' });

  // Only the chosen land is in the tab order.
  await expect(picker.locator('button[tabindex="0"]')).toHaveCount(1);
  await island.focus();

  await page.keyboard.press('ArrowRight');
  expect(await themeOf(page)).toBe('swamp');
  await expect(picker.getByRole('button', { name: 'Swamp' })).toBeFocused();

  await page.keyboard.press('End');
  expect(await themeOf(page)).toBe('forest');
  await page.keyboard.press('ArrowRight');
  expect(await themeOf(page)).toBe('plains');
  await page.keyboard.press('ArrowLeft');
  expect(await themeOf(page)).toBe('forest');
  await page.keyboard.press('Home');
  expect(await themeOf(page)).toBe('plains');
  await expect(picker.getByRole('button', { name: 'Plains' })).toBeFocused();
  expect(await page.evaluate((key) => localStorage.getItem(key), STORAGE_KEY)).toBe('plains');
});

test('the ember canvas stays off under reduced motion', async ({ browser }) => {
  const still = await browser.newPage({ reducedMotion: 'reduce' });
  await still.goto('/catalogue');
  await expect(still.getByTestId('embers')).toBeHidden();
  await still.close();

  const moving = await browser.newPage({ reducedMotion: 'no-preference' });
  await moving.goto('/catalogue');
  await expect(moving.getByTestId('embers')).toBeVisible();
  await moving.close();
});

// The plan's performance budget: at most 400 KB of UI art per route, in every
// land (each has its own backdrop). Art is everything under /art/; card images
// come from Scryfall and are not ours. One test per route walks the lands in
// turn, so the budget adds two workers' load to the suite rather than ten.
for (const path of ['/catalogue', '/benchmarks']) {
  test(`${path} stays under 400 KB of art in every land`, async ({ page }) => {
    for (const { value: theme } of THEMES) {
      // Init scripts run in the order they were added, so the latest land wins.
      await remember(page, theme);
      await page.goto(path);
      expect(await themeOf(page)).toBe(theme);
      await page.waitForLoadState('networkidle');
      const bytes = await page.evaluate(() =>
        performance
          .getEntriesByType('resource')
          .filter((entry) => new URL(entry.name).pathname.startsWith('/art/'))
          .reduce((sum, entry) => sum + (entry as PerformanceResourceTiming).encodedBodySize, 0),
      );
      expect(bytes, theme).toBeLessThanOrEqual(400 * 1024);
    }
  });
}
