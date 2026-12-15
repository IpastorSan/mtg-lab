import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { SupportIndex } from '@mtg-lab/cards/support';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addCard, createDeck, type Deck } from '../deck.js';
import { fixtureDb, ref } from '../fixtures.js';
import { openPool } from '../pool.js';
import { compileMissingCards, type BundleExporter, type ToolContext } from './index.js';

const id = (name: string): string => ref(name).oracleId ?? '';

let support: SupportIndex;
let ctx: ToolContext;
let outRoot: string;

beforeEach(() => {
  const db = fixtureDb();
  support = {
    [id('Shock')]: { name: 'Shock', status: 'supported' },
    [id('Mountain')]: { name: 'Mountain', status: 'supported' },
    [id('Boros Recruit')]: {
      name: 'Boros Recruit',
      status: 'partial',
      reasons: ['Hybrid mana: no cost that can be paid with either colour', 'a second reason'],
    },
    [id("Healer's Hawk")]: { name: "Healer's Hawk", status: 'needs-review' },
  };
  // A getter, as a session's context has: an export that changes support.json
  // shows in the same call.
  ctx = {
    db,
    pool: openPool(db),
    get support() {
      return support;
    },
  };
  outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-bundles-'));
});

afterEach(() => {
  ctx.db.close();
});

function deckOf(cards: readonly (readonly [string, number])[]): Deck {
  return cards.reduce(
    (deck, [card, count]) => addCard(deck, ref(card), count),
    createDeck('Boros'),
  );
}

const MIXED = [
  ['Shock', 4],
  ['Boros Recruit', 4],
  ['Serra Angel', 2],
  ["Healer's Hawk", 3],
  ['Mountain', 10],
] as const;

/** An exporter that writes a bundle for Serra Angel and fast-path compiles the Hawk. */
function stubExporter(calls: { deckFile: string; dir: string }[]): BundleExporter {
  return (deckFile, dir) => {
    calls.push({ deckFile, dir });
    mkdirSync(join(dir, 'serra-angel--0000aaaa'), { recursive: true });
    writeFileSync(join(dir, 'serra-angel--0000aaaa', 'bundle.md'), '# Serra Angel');
    writeFileSync(join(dir, 'README.md'), 'protocol');
    support = { ...support, [id("Healer's Hawk")]: { name: "Healer's Hawk", status: 'supported' } };
    return Promise.resolve({ code: 0, output: 'bundles written 1' });
  };
}

describe('compile_missing_cards', () => {
  it('exports the cards a translation would fix and names the engine gaps', async () => {
    const calls: { deckFile: string; dir: string }[] = [];
    const result = await compileMissingCards(ctx, deckOf(MIXED), {
      exporter: stubExporter(calls),
      outRoot,
    });

    const dir = join(outRoot, 'boros');
    expect(calls).toEqual([{ deckFile: join(outRoot, 'boros.missing.json'), dir }]);
    // Only the cards to translate go to the export, in the list form the CLI reads.
    const list = JSON.parse(readFileSync(calls[0]?.deckFile ?? '', 'utf8')) as { cards: string[] };
    expect(list.cards.map((line) => line.replace(/\[.*\] /, ''))).toEqual([
      '2 Serra Angel',
      "3 Healer's Hawk",
    ]);

    expect(result.isError).toBe(false);
    expect(result.details).toEqual({
      missing: [
        {
          name: 'Boros Recruit',
          count: 4,
          status: 'partial',
          reasons: ['Hybrid mana: no cost that can be paid with either colour', 'a second reason'],
          route: 'engine',
        },
        {
          name: 'Serra Angel',
          count: 2,
          status: 'not compiled yet',
          reasons: [],
          route: 'translate',
        },
        {
          name: "Healer's Hawk",
          count: 3,
          status: 'needs-review',
          reasons: [],
          route: 'translate',
        },
      ],
      dir,
      bundles: ['serra-angel--0000aaaa'],
      compiled: ["Healer's Hawk"],
    });
    expect(result.text).toBe(
      [
        "3 of the deck's cards cannot be simulated yet.",
        'Engine gaps — translated as far as the card language goes; a new translation cannot fix ' +
          'these, the engine or its vocabulary has to grow first (`pnpm cards gaps` lists the work):',
        '  4 Boros Recruit (partial): Hybrid mana: no cost that can be paid with either colour (+1 more)',
        'To translate:',
        '  2 Serra Angel (not compiled yet)',
        "  3 Healer's Hawk (needs-review)",
        "The fast path compiled Healer's Hawk just now: simulate_deck plays them already.",
        `Exported 1 agent bundle to ${dir}. There is no API key here, so a Claude Code session ` +
          'does the translation:',
        `  1. In Claude Code, in this repo: "Translate the agent bundles in ${dir}: read its ` +
          'README.md and follow docs/compiler.md § The agent route." A subagent writes a ' +
          'card.json beside each bundle.md.',
        `  2. mise exec -- pnpm cards ingest ${dir}   (exit 1 while a card is not accepted; fix ` +
          'what it appends to that bundle.md and run it again)',
        '  3. Back here, simulate_deck again: support.json is re-read, so the cards play once ' +
          'ingested.',
        `To export again: mise exec -- pnpm cards compile --agent-bundles ${dir} --deck ` +
          `${join(outRoot, 'boros.missing.json')} --force`,
      ].join('\n'),
    );
  });

  it('exports nothing when every card is supported or only an engine gap', async () => {
    const calls: { deckFile: string; dir: string }[] = [];
    const exporter = stubExporter(calls);
    const whole = await compileMissingCards(
      ctx,
      deckOf([
        ['Shock', 4],
        ['Mountain', 20],
      ]),
      { exporter, outRoot },
    );
    expect(whole.text).toBe(
      'Every card in the deck can be simulated: there is nothing to compile.',
    );

    const gaps = await compileMissingCards(
      ctx,
      deckOf([
        ['Shock', 4],
        ['Boros Recruit', 4],
      ]),
      { exporter, outRoot },
    );
    expect(gaps.details?.dir).toBeNull();
    expect(gaps.text).toMatch(/Nothing to translate: swap these for supported cards/);
    expect(calls).toHaveLength(0);
    expect(existsSync(join(outRoot, 'boros'))).toBe(false);
  });

  it('answers a failed export and an empty deck with a sentence', async () => {
    const failing: BundleExporter = () =>
      Promise.resolve({ code: 3, output: 'line\nno data/cards.sqlite' });
    const result = await compileMissingCards(ctx, deckOf(MIXED), { exporter: failing, outRoot });
    expect(result).toMatchObject({
      isError: true,
      text: 'cards compile --agent-bundles failed (exit 3):\nline\nno data/cards.sqlite',
    });
    expect((await compileMissingCards(ctx, null, { exporter: failing, outRoot })).text).toMatch(
      /^There is no deck yet/,
    );
  });
});
