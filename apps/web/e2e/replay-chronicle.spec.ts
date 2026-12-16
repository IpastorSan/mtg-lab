import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

import { blundersOf, joinAnnotations } from '../src/lib/replay/annotations';
import { parseGameFile } from '../src/lib/replay/game-file';
import { intentOf } from '../src/lib/replay/intent';
import { buildTimeline } from '../src/lib/replay/timeline';
import { STORAGE_KEY, THEMES } from '../src/lib/theme';
import { E2E_DECKS_ROOT } from './decks-root';

/**
 * The replay as a battle chronicle (MTG-62), on the same eight-turn game as
 * `replay.spec.ts`: the turn's log with an intent token per decision, the
 * blunder marks a review adds (and their absence without one), and the badge
 * screen on the last decision.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/replay-game.json', import.meta.url));
const REVIEW = fileURLToPath(new URL('./fixtures/replay-game.annotations.json', import.meta.url));
const GAME = parseGameFile(JSON.parse(readFileSync(FIXTURE, 'utf8')));
const TIMELINE = buildTimeline(GAME);
const BLUNDERS = blundersOf(joinAnnotations(GAME, JSON.parse(readFileSync(REVIEW, 'utf8'))));
const LAST = GAME.decisions.length;

const PLAIN = '/replays/simulations/e2e-chronicle/game-0';
const REVIEWED = '/replays/simulations/e2e-chronicle-reviewed/game-0';

test.beforeAll(() => {
  const simulations = join(E2E_DECKS_ROOT, 'data/decks/simulations');
  for (const name of ['e2e-chronicle', 'e2e-chronicle-reviewed']) {
    mkdirSync(join(simulations, name), { recursive: true });
    copyFileSync(FIXTURE, join(simulations, name, 'game-0.json'));
  }
  copyFileSync(REVIEW, join(simulations, 'e2e-chronicle-reviewed', 'game-0.annotations.json'));
});

test('logs the turn with an intent token per decision', async ({ page }) => {
  await page.goto(PLAIN);
  // The board's zones sit in frames, and life is a gem.
  await expect(page.getByTestId('seat-0')).toHaveClass(/frame/);
  await expect(page.getByTestId('life-0').locator('.life-gem')).toBeVisible();

  // Turn 3: its log holds exactly its decisions, each with the intent it maps to.
  await page.locator('[data-testid="turn-button"][data-turn="3"]').click();
  const turn = TIMELINE.frames.filter((frame) => frame.turn === 3);
  const entries = page.getByTestId('chronicle-entry');
  await expect(entries).toHaveCount(turn.length);
  const intents = await entries.evaluateAll((items) =>
    items.map((item) =>
      item.querySelector('[data-testid="intent-icon"]')?.getAttribute('data-intent'),
    ),
  );
  expect(intents).toEqual(turn.map((frame) => intentOf(frame.decision)));
  await expect(page.locator('[data-testid="turn-bar"]')).toContainText('Turn 3');

  // The open line is the open decision; a click on another opens it, and the
  // URL follows.
  const first = turn[0];
  const cast = turn.find((frame) => intentOf(frame.decision) === 'cast');
  if (first === undefined || cast === undefined) throw new Error('turn 3 has no cast');
  await expect(
    page.locator('[data-testid="chronicle-entry"][aria-current="step"]'),
  ).toHaveAttribute('data-index', String(first.index));
  await page.locator(`[data-testid="chronicle-entry"][data-index="${String(cast.index)}"]`).click();
  await expect(page.getByTestId('decision-position')).toHaveText(
    `${String(cast.index + 1)} / ${String(LAST)}`,
  );
  await expect(page.getByTestId('decision').getByTestId('intent-icon')).toHaveAttribute(
    'data-intent',
    'cast',
  );
  await expect(page).toHaveURL(new RegExp(`[?&]d=${String(cast.index + 1)}`));

  // An active seat is marked in words and in light.
  const active = page.locator('[data-testid^="seat-"][data-active]');
  await expect(active).toHaveCount(1);
  await expect(active.locator('[data-testid^="active-"]')).toHaveText('Active');

  // No review, no marks.
  await expect(page.getByTestId('blunder-mark')).toHaveCount(0);
  await expect(page.getByTestId('blunder-list')).toHaveCount(0);
  await expect(page.getByTestId('turn-blunders')).toHaveCount(0);
});

test('marks the blunders a review found', async ({ page }) => {
  await page.goto(REVIEWED);
  // The worst blunder of each turn is marked on the timeline.
  for (const { decision, blunder } of BLUNDERS) {
    const turn = TIMELINE.frames[decision]?.turn ?? -1;
    await expect(
      page
        .locator(`[data-testid="turn-button"][data-turn="${String(turn)}"]`)
        .getByTestId('blunder-mark'),
    ).toHaveAttribute('data-severity', blunder.severity);
  }
  const list = page.getByTestId('blunder-link');
  await expect(list).toHaveCount(BLUNDERS.length);

  // The game-losing one: opened from the list, marked in the log, written out
  // on the decision panel with the better line.
  const worst = BLUNDERS.find((it) => it.blunder.severity === 'game-losing');
  if (worst === undefined) throw new Error('the fixture review has no game-losing blunder');
  await page
    .locator(`[data-testid="blunder-link"][data-index="${String(worst.decision)}"]`)
    .click();
  await expect(page.getByTestId('decision-position')).toHaveText(
    `${String(worst.decision + 1)} / ${String(LAST)}`,
  );
  await expect(
    page.locator(`[data-testid="chronicle-entry"][data-index="${String(worst.decision)}"]`),
  ).toHaveAttribute('data-severity', 'game-losing');
  const note = page.getByTestId('decision-review');
  await expect(note).toHaveAttribute('data-severity', 'game-losing');
  await expect(note).toContainText(worst.blunder.description);
  await expect(page.getByTestId('better-line')).toHaveText(worst.blunder.betterLine);

  // A decision reviewed as sound says so.
  await page.goto(`${REVIEWED}?d=7`);
  await expect(page.getByTestId('decision-review')).toContainText('no blunder found');
});

test('ends on the badge screen', async ({ page }) => {
  await page.goto(`${REVIEWED}?d=${String(LAST - 1)}`);
  await expect(page.getByTestId('badge-screen')).toHaveCount(0);
  await page.keyboard.press('ArrowRight');
  const screen = page.getByTestId('badge-screen');
  await expect(screen).toBeVisible();
  await expect(page.getByTestId('badge-result')).toHaveText('Draw · turn limit');
  await expect(screen.getByTestId('badge')).toHaveAttribute('data-badge', 'turn-limit-draw');
  await expect(screen.getByTestId('badge')).toContainText('Turn-limit draw');
  await expect(page.getByTestId('badge-blunders')).toContainText('openai/gpt-5-nano');
  await page.keyboard.press('ArrowLeft');
  await expect(screen).toHaveCount(0);
});

/**
 * The chronicle lays its panels straight over the land, so every land is
 * measured: a game-losing blunder open (the filled mark, the review, the lit
 * log line), then the badge screen.
 */
for (const { value: theme, label } of THEMES) {
  test(`the chronicle meets AA for contrast in ${label}`, async ({ page }) => {
    await page.addInitScript(
      ([key, value]) => {
        window.localStorage.setItem(key ?? '', value ?? '');
      },
      [STORAGE_KEY, theme],
    );
    const worst = BLUNDERS.find((it) => it.blunder.severity === 'game-losing');
    await page.goto(`${REVIEWED}?d=${String((worst?.decision ?? 0) + 1)}`);
    await expect(page.getByTestId('decision-review')).toBeVisible();
    const open = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(open.violations).toEqual([]);

    await page.goto(`${REVIEWED}?d=${String(LAST)}`);
    await expect(page.getByTestId('badge-screen')).toBeVisible();
    const end = await new AxeBuilder({ page }).withRules(['color-contrast']).analyze();
    expect(end.violations).toEqual([]);
  });
}
