import { expect, test, type Page } from '@playwright/test';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { DEFAULT_DB_PATH, openPoolDb } from '@mtg-lab/cards';
import {
  BUILT_DIR,
  colorPips,
  fromArenaText,
  isLegal,
  openPool,
  totalCards,
  validateDeck,
  type CardPool,
} from '@mtg-lab/deckbuilder';

import { E2E_DECKS_ROOT } from './decks-root';

/**
 * The chat panel end to end, against the deck builder's scripted stand-in
 * model (the server `playwright.config.ts` starts): a request in the browser
 * drives the pi extension through the whole method — skill, searches, adds,
 * stats, lands, validation, simulation, export — and the deck panel beside it
 * shows the deck the chat built, from the file it saved.
 */

const POOL = fileURLToPath(new URL(`../../../${DEFAULT_DB_PATH}`, import.meta.url));

/** The request `packages/deckbuilder/scripts/e2e.sh` makes, word for word. */
const BUILD =
  'Build a mono-red aggro deck for Standard Bo1 from my collection, 60 cards, simulate 4 games against 2 starters, then export it as arena text';
/** The name the stand-in exports its deck under. */
const EXPORT = join(E2E_DECKS_ROOT, BUILT_DIR, 'mono-red-aggro.txt');

function pool(): CardPool {
  const db = openPoolDb(POOL, { readOnly: true });
  try {
    return openPool(db);
  } finally {
    db.close();
  }
}

/** Open the chat once it has hydrated and drawn its transcript. */
async function openChat(page: Page): Promise<void> {
  await page.goto('/chat');
  await expect(page.getByTestId('chat-panel')).toHaveAttribute('data-ready', 'true');
}

/** Send a message and wait for the whole answer. */
async function say(page: Page, message: string): Promise<void> {
  const sent = page.locator('[data-testid="chat-message"][data-role="user"]');
  const before = await sent.count();
  await page.getByTestId('chat-input').fill(message);
  await page.getByTestId('chat-send').click();
  await expect(sent).toHaveCount(before + 1);
  // The button says Send again once the answer is in.
  await expect(page.getByTestId('chat-send')).toHaveText('Send', { timeout: 60_000 });
}

test('builds a legal sixty from one request, and the panel shows what the chat built', async ({
  page,
}) => {
  test.setTimeout(120_000);
  rmSync(EXPORT, { force: true });
  const started = Date.now();

  await openChat(page);
  await say(page, BUILD);

  const chat = page.getByTestId('chat-panel');
  await expect(chat.locator('[data-testid="chat-message"][data-role="user"]')).toHaveText(
    new RegExp(BUILD.slice(0, 30)),
  );
  // Tool calls render compactly as they run, and open onto their result.
  const add = chat.locator('[data-testid="chat-tool"][data-tool-name="deck_add"]').first();
  await expect(add).toHaveAttribute('data-status', 'done');
  await expect(add).toContainText(/\+\d+ /);
  await add.locator('summary').click();
  await expect(add.locator('pre')).toContainText('Added');
  await expect(
    chat.locator('[data-testid="chat-tool"][data-tool-name="simulate_deck"]'),
  ).toHaveCount(1);
  const answer = chat.locator('[data-testid="chat-message"][data-role="assistant"]').last();
  await expect(answer).toContainText('Overall:');
  await expect(answer).toContainText('Wrote data/decks/built/mono-red-aggro.txt');

  // The export is on disk under the suite's decks root, written by this run.
  expect(existsSync(EXPORT)).toBe(true);
  expect(statSync(EXPORT).mtimeMs).toBeGreaterThanOrEqual(started);
  const cards = pool();
  const exported = fromArenaText(readFileSync(EXPORT, 'utf8'), cards);
  expect(totalCards(exported)).toBe(60);
  expect(isLegal(validateDeck(exported, cards))).toBe(true);
  const pips = colorPips(exported, cards);
  expect(pips.R).toBeGreaterThan(0);

  // The panel follows the chat's deck: same name, same sixty, card for card.
  const panel = page.getByTestId('deck-panel');
  await expect(panel.getByTestId('deck-name')).toHaveValue('Mono-Red Aggro');
  await expect(panel.getByTestId('deck-total')).toHaveText('60/60');
  await expect(panel.getByTestId('deck-legality')).toHaveText('Legal');
  for (const line of exported.main) {
    await expect(
      panel.locator(`[data-testid="deck-line"][data-card-name="${line.name}"]`),
    ).toContainText(String(line.count));
  }

  // The Advisor: the Deckwright's lines are dialogue boxes under its name, and
  // a search is "consulting the codex", a compact chip that still opens.
  await expect(answer.locator('.dialogue')).toContainText('Deckwright');
  const search = chat.locator('[data-testid="chat-tool"][data-tool-name="search_cards"]').first();
  await expect(search.locator('summary')).toContainText('Consulting the codex');
  await search.locator('summary').click();
  await expect(search.locator('pre')).toBeVisible();

  // Simulated under its own name, the loadout states the run, and that it was this list.
  await say(page, 'simulate 10 games against 3 starters');
  await expect(
    chat.locator('[data-testid="chat-tool"][data-tool-name="simulate_deck"]').last(),
  ).toContainText('Playing it against the starters');
  await page.reload();
  const simulation = page.getByTestId('deck-panel').getByTestId('deck-simulation');
  await expect(simulation).toContainText('games against 3 starters');
  await expect(simulation).toContainText('this list');
  await expect(simulation.getByRole('meter', { name: 'Last simulation, won' })).toBeVisible();
  await expect(simulation.getByRole('link', { name: 'games' })).toHaveAttribute(
    'href',
    '/benchmarks/simulations/mono-red-aggro',
  );
});

test('/deck commands work from the input, the chat survives a reload, and a panel edit reaches it', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const name = `E2E Chat ${String(Date.now())}`;
  await openChat(page);

  await say(page, `/deck new ${name}`);
  const chat = page.getByTestId('chat-panel');
  await expect(chat.getByTestId('chat-notice').last()).toContainText(
    `Started a new deck, "${name}"`,
  );
  const panel = page.getByTestId('deck-panel');
  await expect(panel.getByTestId('deck-name')).toHaveValue(name);

  await say(page, 'add 4 Lightning Strike');
  const tool = chat.locator('[data-testid="chat-tool"][data-tool-name="deck_add"]');
  await expect(tool).toContainText('+4 Lightning Strike');
  const strike = panel.locator('[data-testid="deck-line"][data-card-name="Lightning Strike"]');
  await expect(strike).toContainText('4');

  // A reload redraws the transcript from the server's session.
  await page.reload();
  await expect(chat).toHaveAttribute('data-ready', 'true');
  await expect(tool).toContainText('+4 Lightning Strike');
  await expect(chat.getByTestId('chat-notice').first()).toContainText(name);

  // One more copy from the panel; the chat loads the edited deck before its next answer.
  await panel.getByRole('button', { name: 'Add a copy of Lightning Strike' }).click();
  await expect(strike).toContainText('5');
  await say(page, '/deck show');
  await expect(chat.getByTestId('chat-notice').last()).toContainText('5 Lightning Strike');
});

test('a failure from the route is drawn as a message, not a crash', async ({ page }) => {
  await page.route('/api/chat', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    return route.fulfill({
      contentType: 'application/x-ndjson',
      body:
        '{"type":"error","text":"No key for openrouter/openai/gpt-5-nano: set OPENROUTER_API_KEY"}\n' +
        '{"type":"done"}\n',
    });
  });
  await openChat(page);
  await say(page, 'Build me a deck');
  await expect(page.getByTestId('chat-error')).toContainText('set OPENROUTER_API_KEY');
  await expect(page.getByTestId('chat-input')).toBeEnabled();
});
