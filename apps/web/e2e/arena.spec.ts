import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { STORAGE_KEY, THEMES } from '../src/lib/theme';

/**
 * The Arena at /benchmarks over the fixture runs `global-setup.ts` writes: the
 * pilot comparison (greedy, random, clef; 58 matches not played), the
 * prompt-2 LLM run with its blunder index, the self-play run's final.json, the
 * Cat Attack deck run and two starters' runs under `2026-12-16-starters/`.
 */

async function inLand(page: Page, land: string): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key ?? '', value ?? '');
    },
    [STORAGE_KEY, land],
  );
}

for (const land of ['plains', 'mountain']) {
  test.describe(`on ${land}`, () => {
    test.beforeEach(async ({ page }) => {
      await inLand(page, land);
    });

    test('the roster, the ladder, the duels and the quests', async ({ page }) => {
      await page.goto('/benchmarks');
      await expect(page.locator('html')).toHaveAttribute('data-theme', land);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Arena');

      // Every pilot the files name, best rating first, each with its real stats.
      const sheets = page.getByTestId('roster').getByTestId('pilot-sheet');
      await expect(sheets).toHaveCount(6);
      await expect(sheets.first()).toHaveAttribute('data-pilot', 'selfplay-v1');
      const greedy = page.locator('[data-testid="pilot-sheet"][data-pilot="greedy"]');
      await expect(greedy).toContainText('Greedy the Quartermaster');
      // 1996 wins of 5100 games against other pilots.
      await expect(greedy.getByRole('meter', { name: 'Win rate' })).toHaveAttribute(
        'aria-valuetext',
        '39.1%',
      );
      await expect(greedy.getByRole('meter', { name: 'Games' })).toHaveAttribute(
        'aria-valuetext',
        '5,100',
      );
      // Only the LLM pilot has an annotated run: 66 blunders in 200 reviewed decisions.
      const scholar = page.locator('[data-testid="pilot-sheet"][data-pilot="llm"]');
      await expect(scholar).toContainText('The Scholar');
      await expect(
        scholar.getByRole('meter', { name: 'Blunders per 100 decisions' }),
      ).toHaveAttribute('aria-valuetext', '33.0');
      await expect(greedy.getByRole('meter', { name: 'Blunders per 100 decisions' })).toHaveCount(
        0,
      );
      // The policies' results carry no decision or cost counts, so no such bars.
      const veteran = page.locator('[data-testid="pilot-sheet"][data-pilot="selfplay-v1"]');
      await expect(veteran.getByRole('meter')).toHaveCount(2);

      const ladder = page.getByTestId('ladder-row');
      await expect(ladder).toHaveCount(6);
      await expect(ladder.first()).toContainText('The Veteran');
      await expect(ladder.first()).toContainText('5278-2349-373');
      await expect(ladder.first().locator('[data-rank]')).toHaveAttribute(
        'data-rank',
        /^(bronze|silver|gold|mythic)$/,
      );

      const duels = page.getByTestId('pilot-duels');
      await expect(duels.getByTestId('matrix-cell')).toHaveCount(6);
      await expect(
        duels.locator('[data-testid="matrix-cell"][data-row="greedy"][data-column="random"]'),
      ).toContainText('77.0%');

      const quest = page.getByTestId('quest');
      await expect(quest).toHaveCount(1);
      await expect(quest).toContainText('58 matches not played');
      await expect(quest.getByRole('meter', { name: 'Games played' })).toHaveAttribute(
        'aria-valuetext',
        '1,144 / 1,260',
      );
      await expect(quest).toContainText('$0.37');
    });

    test('a duel cell opens the pilot’s record against that pilot', async ({ page }) => {
      await page.goto('/benchmarks');
      await page
        .locator('[data-testid="matrix-cell"][data-row="clef"][data-column="random"]')
        .getByTestId('matrix-link')
        .click();
      await expect(page).toHaveURL(/\/benchmarks\/pilots\/clef#vs-random$/);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText('Clef the Oracle');
      const duel = page.locator('[data-testid="duel"][data-opponent="random"]');
      await expect(duel).toContainText('2026-12-15-pilots/summary.json');
      await expect(duel).toContainText('43-18-3');
      await duel.getByRole('link', { name: '2026-12-15-pilots/summary.json' }).click();
      await expect(page).toHaveURL(/\/benchmarks\/2026-12-15-pilots$/);
      await expect(page.getByTestId('win-rate-matrix')).toBeVisible();
    });

    test('a pilot page lists its duels by source and every run it played', async ({ page }) => {
      await page.goto('/benchmarks');
      await page.getByTestId('ladder').getByRole('link', { name: 'The Veteran' }).click();
      await expect(page).toHaveURL(/\/benchmarks\/pilots\/selfplay-v1$/);
      await expect(page.getByTestId('duel')).toHaveCount(2);
      await expect(page.locator('[data-testid="duel"][data-opponent="greedy"]')).toContainText(
        '2026-12-16-selfplay/final.json',
      );

      await page.goto('/benchmarks/pilots/greedy');
      await expect(page.getByTestId('duel')).toHaveCount(4);
      // Its deck runs are runs, not duels: greedy flew both seats. The chat's
      // simulations (chat.spec.ts) are greedy's too, and are not counted here.
      await expect(
        page.locator('[data-testid="pilot-run"]:not([data-run^="simulations/"])'),
      ).toHaveCount(5);
      await expect(
        page.locator('[data-testid="pilot-run"][data-run="2026-12-16-starters/path-of-power"]'),
      ).toBeVisible();
    });

    test('a campaign shows each boss, its record and a seal when beaten', async ({ page }) => {
      await page.goto('/benchmarks');
      const campaign = page.getByTestId('campaign');
      // The default is a deck that is not one of its own bosses.
      await expect(campaign.getByTestId('campaign-deck')).toHaveText('Cat Attack');
      await expect(campaign.getByTestId('boss')).toHaveCount(2);
      await expect(campaign.getByTestId('campaign-defeated')).toHaveText('0 of 2');

      await campaign.getByTestId('campaign-option').filter({ hasText: 'Path of Power' }).click();
      await expect(page).toHaveURL(/campaign=2026-12-16-starters%2Fpath-of-power/);
      await expect(campaign.getByTestId('campaign-defeated')).toHaveText('1 of 2');
      const raid = campaign.locator('[data-testid="boss"][data-boss="reckless-raid"]');
      await expect(raid).toHaveAttribute('data-defeated', '');
      await expect(raid).toContainText('55-41-4');
      await expect(raid).toContainText('Defeated');
      await expect(
        campaign.locator('[data-testid="boss"][data-boss="path-of-power"]'),
      ).toContainText('Not defeated');

      await raid.click();
      await expect(page).toHaveURL(
        /\/benchmarks\/2026-12-16-starters\/path-of-power\/reckless-raid$/,
      );
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        'Path of Power vs Reckless Raid',
      );
    });
  });
}

// The panels stand on the land with the shell's frame stepped back: measure
// that every text still sits on a surface that passes.
for (const { value: theme, label } of THEMES) {
  test(`the Arena meets AA for contrast on ${label}`, async ({ page }) => {
    await inLand(page, theme);
    await page.goto('/benchmarks');
    await expect(page.getByTestId('pilot-duels')).toBeVisible();
    const result = await new AxeBuilder({ page })
      .include('main')
      .withRules(['color-contrast'])
      .analyze();
    expect(result.violations).toEqual([]);
  });
}
