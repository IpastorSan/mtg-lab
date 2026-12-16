import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { STORAGE_KEY, THEMES } from '../src/lib/theme';
import { FIXTURE_GAME } from './benchmarks-dir';

/**
 * The benchmark dashboard over the fixture runs `global-setup.ts` writes: the
 * real pilot comparison (matches cut to two decks) and a deck run whose
 * Reckless Raid matchup has its one game on disk.
 */

const COMPARE = '2026-12-15-pilots';

test('lists the runs, and a comparison shows its matrix and pilot costs', async ({ page }) => {
  await page.goto('/benchmarks');
  // The five fixture runs (two of them in the starters group, one in the
  // blunders group); the chat's own simulations (chat.spec.ts) are listed
  // beside them, from the suite's decks root, and are not counted here.
  await expect(page.locator('[data-testid="run-row"]:not([data-run^="simulations/"])')).toHaveCount(
    5,
  );
  const row = page.locator(`[data-testid="run-row"][data-run="${COMPARE}"]`);
  await expect(row).toContainText('greedy · random · clef');
  await expect(row).toContainText('58 matches not played');
  await row.getByRole('link').click();

  await expect(page).toHaveURL(new RegExp(`/benchmarks/${COMPARE}$`));
  const matrix = page.getByTestId('win-rate-matrix');
  await expect(matrix).toBeVisible();
  // Three pilots: six cells off the diagonal, each the row pilot's rate.
  await expect(matrix.getByTestId('matrix-cell')).toHaveCount(6);
  const cell = (row: string, column: string) =>
    matrix.locator(`[data-testid="matrix-cell"][data-row="${row}"][data-column="${column}"]`);
  await expect(cell('greedy', 'random')).toContainText('77.0%');
  await expect(cell('random', 'greedy')).toContainText('20.3%');
  await expect(cell('clef', 'random')).toContainText('32/90 deck pairs');

  await expect(page.locator('[data-testid="pilot-row"][data-pilot="clef"]')).toContainText(
    '667 ms',
  );
  await expect(
    page.locator('[data-testid="pilot-row"][data-pilot="clef"]').getByTestId('pilot-cost'),
  ).toHaveText('$0.37');
  await expect(page.getByTestId('smoke-test')).toBeVisible();
  await expect(page.getByTestId('incomplete')).toContainText('58 matches were not played');
});

test('a deck run shows the win rate per opponent, and a game opens the viewer', async ({
  page,
}) => {
  await page.goto(`/benchmarks/${FIXTURE_GAME.run}`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cat Attack');
  await expect(page.getByTestId('overall')).toContainText('20.0%');
  await expect(page.getByTestId('smoke-test')).toContainText('Claws Out ×4');

  const rows = page.getByTestId('matchup-row');
  await expect(rows).toHaveCount(2);
  // Sorted by win rate: Morbid Machinations 1-3-0 above Reckless Raid's one draw.
  await expect(rows.nth(0)).toContainText('Morbid Machinations');
  await expect(rows.nth(0)).toContainText('25.0%');
  await expect(rows.nth(1)).toContainText('Reckless Raid');
  await expect(rows.nth(1)).toContainText('0-0-1');
  await rows.nth(1).getByTestId('matchup-link').click();

  await expect(page).toHaveURL(
    new RegExp(`/benchmarks/${FIXTURE_GAME.run}/${FIXTURE_GAME.opponent}$`),
  );
  const game = page.getByTestId('game-row');
  await expect(game).toHaveCount(1);
  await expect(game).toHaveAttribute('data-outcome', 'drawn');
  await expect(game).toContainText('Draw · turn limit');
  await game.getByRole('link').click();

  await expect(page).toHaveURL(
    new RegExp(`/replays/benchmarks/${FIXTURE_GAME.run}/${FIXTURE_GAME.opponent}/game-0`),
  );
  await expect(page.getByTestId('replay-viewer')).toBeVisible();
});

test('a comparison match whose games are not on disk says so', async ({ page }) => {
  await page.goto(`/benchmarks/${COMPARE}/greedy-vs-random/cat-attack--reckless-raid`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Cat Attack vs Reckless Raid');
  await expect(page.getByTestId('no-games')).toBeVisible();
});

// The matrix paints its own fills under every light; measure what was painted.
for (const { value: theme, label } of THEMES) {
  test(`the comparison meets AA for contrast on ${label}`, async ({ page }) => {
    await page.addInitScript(
      ([key, value]) => {
        window.localStorage.setItem(key ?? '', value ?? '');
      },
      [STORAGE_KEY, theme],
    );
    await page.goto(`/benchmarks/${COMPARE}`);
    await expect(page.getByTestId('win-rate-matrix')).toBeVisible();
    const result = await new AxeBuilder({ page })
      .include('main')
      .withRules(['color-contrast'])
      .analyze();
    expect(result.violations).toEqual([]);
  });
}
