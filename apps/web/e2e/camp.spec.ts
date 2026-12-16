import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

import { MILESTONES_KEY } from '../src/lib/camp/milestones';
import { VISIT_KEY } from '../src/lib/camp/news';
import { SOUND_KEY } from '../src/lib/codex/chime';
import { MILESTONE_MS } from '../src/lib/codex/milestone';
import { STORAGE_KEY } from '../src/lib/theme';
import { hydrated } from './hydrated';

/**
 * Camp, the home page, over the fixture runs `global-setup.ts` writes (the
 * pilot comparison that stopped short, the LLM run, self-play, the Cat Attack
 * deck run, two starters' runs), and the milestone effect.
 *
 * The built decks live in the suite's shared `MTG_LAB_DECKS_ROOT`, which other
 * specs write to in parallel, so the last-deck panel is held to its shape, not
 * to which deck it shows. Every storage write goes through `page.evaluate`
 * rather than an init script: an init script runs again on every reload, and
 * the milestone tests are about what a reload does.
 */

async function inLand(page: Page, land: string): Promise<void> {
  await page.addInitScript(
    ([key, value]) => {
      window.localStorage.setItem(key ?? '', value ?? '');
    },
    [STORAGE_KEY, land],
  );
}

function store(page: Page, key: string, value: unknown) {
  return page.evaluate(
    ([k, v]) => {
      window.localStorage.setItem(k, v);
    },
    [key, JSON.stringify(value)] as const,
  );
}

test('`/` lands on Camp, the first tab', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveURL(/\/camp$/);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Camp');
  const tabs = page.getByRole('navigation', { name: 'Sections' }).getByRole('link');
  await expect(tabs.first()).toHaveText('Camp');
  await expect(tabs.first()).toHaveAttribute('aria-current', 'page');
  // Every other screen keeps its URL.
  for (const path of ['/catalogue', '/decks', '/chat', '/benchmarks', '/replays']) {
    await expect(page.locator(`nav[aria-label="Sections"] a[href="${path}"]`)).toHaveCount(1);
  }
});

for (const land of ['plains', 'swamp']) {
  test(`Camp's panels on ${land}`, async ({ page }) => {
    await inLand(page, land);
    await page.goto('/camp');
    await expect(page.locator('html')).toHaveAttribute('data-theme', land);
    await expect(page.locator('main[data-shell="open"]')).toBeVisible();

    // The ladder's leader, as the Arena ranks it.
    const pilot = page.getByTestId('camp-pilot');
    await expect(pilot.getByTestId('pilot-sheet')).toHaveAttribute('data-pilot', 'selfplay-v1');
    await expect(pilot).toContainText('The Veteran');
    await expect(pilot.getByRole('link', { name: 'The ladder in the Arena' })).toHaveAttribute(
      'href',
      '/benchmarks',
    );

    // The newest run, with its headline, cost and a link to its page.
    const run = page.getByTestId('camp-run');
    await expect(run.getByTestId('camp-run-headline')).toContainText(/won \d+ of \d+ \(/);
    await expect(run).toContainText('Cost');
    await expect(run.getByRole('link', { name: 'The run' })).toHaveAttribute(
      'href',
      /^\/benchmarks\/2026-/,
    );

    // The one unfinished run, as the Arena's Quests panel shows it.
    const quest = page.getByTestId('quests').getByTestId('quest');
    await expect(quest).toHaveCount(1);
    await expect(quest).toHaveAttribute('data-run', '2026-12-15-pilots');
    await expect(quest).toContainText('1,144 / 1,260');

    // The deck panel: a deck with its count, curve and Continue, or the empty state.
    const deck = page.getByTestId('camp-deck');
    await expect(
      deck.getByTestId('camp-deck-count').or(deck.getByTestId('camp-deck-empty')),
    ).toBeVisible();

    await expect(page.getByTestId('news-welcome')).toBeVisible();
    const results = await new AxeBuilder({ page })
      .include('main')
      .withRules(['color-contrast'])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}

test('new since last visit: welcome first, then what is new, then nothing', async ({ page }) => {
  await page.goto('/camp');
  await expect(page.getByTestId('news-welcome')).toBeVisible();
  // A reload within the visit is still the first visit.
  await page.reload();
  await expect(page.getByTestId('news-welcome')).toBeVisible();

  // A visit long ago: everything on disk is new since.
  await store(page, VISIT_KEY, { since: null, last: 0 });
  await page.reload();
  await expect(page.getByTestId('news')).toHaveAttribute('data-since', '0');
  const runs = page.getByTestId('news-item').and(page.locator('[data-kind="run"]'));
  await expect(runs.first()).toBeVisible();

  // A cutoff after everything on disk: the empty state.
  await store(page, VISIT_KEY, { since: Date.now() + 60_000, last: Date.now() });
  await page.reload();
  await expect(page.getByTestId('news-empty')).toHaveText('Nothing new since your last visit.');
});

/** Seen everything but the runs: the next look finds every finished run newly finished. */
async function forgetRuns(page: Page) {
  await page.goto('/camp');
  await hydrated(page);
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), MILESTONES_KEY))
    .not.toBeNull();
  await store(page, MILESTONES_KEY, { runs: [], leader: null });
}

test('a milestone fires once, and not again', async ({ page }) => {
  // The first look only remembers what is on disk.
  await forgetRuns(page);
  await expect(page.getByTestId('milestone')).toHaveCount(0);

  await page.reload();
  const banner = page.getByTestId('milestone');
  await expect(banner).toBeVisible();
  await expect(banner).toHaveAttribute('data-kind', 'run');
  await expect(banner).toContainText(/\d+ runs finished/);
  await expect(page.getByTestId('milestone-announcer')).toContainText(/runs finished/);
  await expect(banner).toHaveCount(0, { timeout: MILESTONE_MS + 5_000 });

  await page.reload();
  await hydrated(page);
  await page.waitForTimeout(1_500);
  await expect(page.getByTestId('milestone')).toHaveCount(0);
  await expect(page.getByTestId('milestone-announcer')).toHaveText('');
});

test('never under reduced motion, though it is still announced', async ({ browser }) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await forgetRuns(page);
  await page.reload();
  await expect(page.getByTestId('milestone-announcer')).toContainText(/runs finished/);
  await expect(page.getByTestId('milestone')).toHaveCount(0);
  await page.close();
});

test('the sound is off until it is turned on, and stays as set', async ({ page }) => {
  await page.goto('/camp');
  await hydrated(page);
  const toggle = page.getByTestId('sound-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate((key) => localStorage.getItem(key), SOUND_KEY)).toBe('on');
  await page.reload();
  await expect(page.getByTestId('sound-toggle')).toHaveAttribute('aria-pressed', 'true');
});

test('a deck reaching sixty is a milestone, once', async ({ page }) => {
  // Six server actions in a row, each a save and a redraw: room for a loaded machine.
  test.setTimeout(90_000);
  // A copy of a starter is an editable sixty; out to 59 and back is the move.
  await page.goto('/decks');
  await hydrated(page);
  await page
    .locator('[data-testid="deck-row"][data-deck-id="starter:cat-attack"]')
    .getByRole('button', { name: 'Open' })
    .click();
  await expect(page).toHaveURL(/\/catalogue$/, { timeout: 20_000 });
  const panel = page.getByTestId('deck-panel');
  await panel.getByRole('button', { name: 'Duplicate to edit' }).click();
  const remove = panel.getByRole('button', { name: /Remove a copy/ }).first();
  // A server action and a redraw: room for a loaded machine, as deck.spec.ts gives it.
  await expect(remove).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId('milestone')).toHaveCount(0);

  // Each edit has to land before the next: the milestone watches the deck as
  // the server saved it, and two quick edits reach the page as one.
  const settle = async (total: string) => {
    await expect(panel.getByTestId('deck-total')).toHaveText(total);
    await expect(panel).not.toContainText('Saving…', { timeout: 20_000 });
  };
  const line = (await remove.getAttribute('aria-label'))?.replace('Remove a copy of ', '') ?? '';
  await remove.click();
  await settle('59/60');
  await panel.getByRole('button', { name: `Add a copy of ${line}` }).click();
  await expect(page.getByTestId('milestone')).toHaveAttribute('data-kind', 'sixty', {
    timeout: 20_000,
  });
  await expect(page.getByTestId('milestone')).toHaveCount(0, { timeout: MILESTONE_MS + 5_000 });
  await settle('60/60');

  await panel.getByRole('button', { name: `Remove a copy of ${line}` }).click();
  await settle('59/60');
  await panel.getByRole('button', { name: `Add a copy of ${line}` }).click();
  await settle('60/60');
  await page.waitForTimeout(1_500);
  await expect(page.getByTestId('milestone')).toHaveCount(0);
});
