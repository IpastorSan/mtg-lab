import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { STORAGE_KEY, THEMES } from '../src/lib/theme';

/**
 * Every theme, against axe's colour-contrast rule.
 *
 * The brief's § 3.3 table was computed from hex values; this measures what the
 * browser actually painted, which is the only number that can be wrong. It runs
 * once per land rather than once, because the five themes are five palettes and
 * a pass on Plains says nothing about Swamp — the two live at opposite ends of
 * the light the design is named for.
 *
 * Only `color-contrast` is enabled. The rest of axe belongs in its own issue
 * with its own fixes; a contrast regression is the one this pass can introduce
 * by moving a token, so it is the one this pass has to hold.
 *
 * The drawer is opened for the second half of the run: a Sheet is a portal over
 * a translucent overlay and is the surface most likely to lose its ground, and
 * axe cannot see a component that has never been mounted.
 */
for (const { value: theme, label } of THEMES) {
  test(`${label} meets AA for contrast`, async ({ page }) => {
    await page.addInitScript(
      ([key, value]) => {
        window.localStorage.setItem(key ?? '', value ?? '');
      },
      [STORAGE_KEY, theme],
    );

    await page.goto('/catalogue');
    await expect(page.getByTestId('card-tile').first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.dataset['theme'])).toBe(theme);

    const grid = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(grid.violations).toEqual([]);
    // A rule that matched nothing also reports no violations, and that is the
    // way this test fails without saying so. The grid alone is far past 40 nodes.
    expect(grid.passes.find((rule) => rule.id === 'color-contrast')?.nodes ?? []).not.toHaveLength(
      0,
    );

    await page.getByTestId('card-tile').first().click();
    await expect(page.getByTestId('card-drawer')).toBeVisible();

    const drawer = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(drawer.violations).toEqual([]);
  });
}
