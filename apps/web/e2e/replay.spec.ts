import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test, type Page } from '@playwright/test';

import { parseGameFile } from '../src/lib/replay/game-file';
import { buildTimeline } from '../src/lib/replay/timeline';
import { E2E_DECKS_ROOT } from './decks-root';

/**
 * The replay viewer, end to end, on a real eight-turn game from `run-match`:
 * listed from where the deck builder writes simulations, opened, and stepped
 * through to a turn where somebody lost life. The same file is then opened the
 * other way, as an upload.
 */

const FIXTURE = fileURLToPath(new URL('./fixtures/replay-game.json', import.meta.url));
const GAME = parseGameFile(JSON.parse(readFileSync(FIXTURE, 'utf8')));
const TIMELINE = buildTimeline(GAME);
const PATH = 'simulations/e2e-replay/game-0';

/** The first turn in which a seat ended with less life than it started with. */
function turnWithDamage(): { turn: number; seat: number; before: number } {
  for (const [index, mark] of TIMELINE.turns.entries()) {
    const before = TIMELINE.turns[index - 1]?.lifeAfter;
    if (index === 0 || before === undefined) continue;
    const seat = mark.lifeAfter.findIndex((life, at) => life < (before[at] ?? life));
    if (seat >= 0) return { turn: mark.turn, seat, before: before[seat] ?? 0 };
  }
  throw new Error('the fixture has no turn in which a player lost life');
}

async function life(page: Page, seat: number): Promise<number> {
  return Number(await page.getByTestId(`life-${String(seat)}`).getAttribute('data-life'));
}

test.beforeAll(() => {
  // The server reads simulations under MTG_LAB_DECKS_ROOT, which the config
  // points at the e2e scratch directory.
  const dir = join(E2E_DECKS_ROOT, 'data/decks/simulations/e2e-replay');
  mkdirSync(dir, { recursive: true });
  copyFileSync(FIXTURE, join(dir, 'game-0.json'));
});

test('lists the game and steps to a turn where life changed', async ({ page }) => {
  await page.goto('/replays');
  const row = page.locator(`[data-testid="replay-row"][data-path="${PATH}"]`);
  await expect(row).toContainText(GAME.decks.map((deck) => deck.name).join(' vs '));
  await expect(row).toContainText(String(GAME.result.turns));
  await row.getByRole('link').click();

  await expect(page).toHaveURL(new RegExp(`/replays/${PATH}`));
  const viewer = page.getByTestId('replay-viewer');
  await expect(viewer).toBeVisible();
  await expect(page.getByTestId('decision-position')).toHaveText(
    `1 / ${String(GAME.decisions.length)}`,
  );
  await expect(page.getByTestId('seat-0').getByTestId('replay-card')).toHaveCount(7);

  // ← and → step one decision at a time.
  await page.keyboard.press('ArrowRight');
  await expect(page.getByTestId('decision-position')).toHaveText(
    `2 / ${String(GAME.decisions.length)}`,
  );
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByTestId('decision-position')).toHaveText(
    `1 / ${String(GAME.decisions.length)}`,
  );

  const { turn, seat, before } = turnWithDamage();
  await page.locator(`[data-testid="turn-button"][data-turn="${String(turn)}"]`).click();
  await expect(page.getByTestId('turn-bar')).toContainText(`Turn ${String(turn)}`);
  expect(await life(page, seat)).toBe(before);

  // Step through the turn until the life total moves.
  let steps = 0;
  while ((await life(page, seat)) === before && steps < 200) {
    await page.keyboard.press('ArrowRight');
    steps += 1;
  }
  expect(await life(page, seat)).toBeLessThan(before);
  await expect(page.getByTestId('turn-bar')).toContainText(`Turn ${String(turn)}`);
  await expect(page.getByTestId('aftermath')).toContainText(/deals \d+ to|loses \d+ life/);
  await expect(page.getByTestId('decision-kind')).not.toBeEmpty();
  await expect(page.getByTestId('stack')).toBeVisible();
});

test('opens an uploaded game file', async ({ page }) => {
  await page.goto('/replays/open');
  await page.getByTestId('replay-file').setInputFiles(FIXTURE);
  await expect(page.getByTestId('replay-viewer')).toBeVisible();
  await expect(page.getByTestId('decision-position')).toHaveText(
    `1 / ${String(GAME.decisions.length)}`,
  );
  // The cards are named from the pool, not left as oracle ids.
  const names = await page
    .getByTestId('replay-card')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-card-name') ?? ''));
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) expect(name).not.toMatch(/^Unknown card/);
});
