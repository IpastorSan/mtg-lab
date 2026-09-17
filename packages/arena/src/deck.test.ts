/**
 * The deck reader, and the sentence it has to be able to say.
 *
 * Two decks decide whether a run is worth anything: one the engine can play
 * whole, and one it cannot. The second is the interesting case — the report has
 * to tell "the compiler has never seen this card" from "we compiled it and it
 * does not work", because the first is the compiler's backlog and the second is
 * the engine's — and it has to keep the support index's verdict even when the
 * compiled file disagrees with it, because a card whose tests fail still says
 * `supported` in the file it was compiled into.
 *
 * The cards are written into a temporary directory rather than read from
 * `data/cards/compiled/`: this is about the resolver, and a test that changed
 * meaning the day somebody compiled another starter would not be about that.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  type DeckSource,
  type LoadedDeck,
  PartialDeckError,
  isRunnable,
  loadDeck,
  readCompiled,
  requireRunnable,
  strippedCount,
  supportReport,
} from './deck.js';

/** A card file, in the shape the engine's own fixtures are written in. */
function card(key: string, name: string, status: string): string {
  return JSON.stringify({
    key,
    name,
    printed: { manaValue: 1, typeLine: 'Creature — Bear', types: ['creature'], oracleText: '' },
    abilities: [],
    support: { status },
    meta: { compilerVersion: 'test', schemaVersion: 2, sourceHash: key },
  });
}

/** A decklist, in the form `data/decks/starters/*.json` holds one. */
function deck(name: string, cards: readonly string[]): string {
  return JSON.stringify({ name, cards });
}

/** A card directory, a support index and the deck files that go with them. */
function fixture(): { source: DeckSource; dir: string } {
  const dir = mkdtempSync(join(tmpdir(), 'arena-deck-'));
  const cardsDir = join(dir, 'compiled');
  mkdirSync(cardsDir, { recursive: true });

  writeFileSync(
    join(cardsDir, 'test-forest.json'),
    card('test:forest', 'Test Forest', 'supported'),
  );
  // The file says the card plays; the index says its tests fail. The index wins.
  writeFileSync(
    join(cardsDir, 'brambles-bear.json'),
    card('test:bear', "Bramble's Bear", 'partial'),
  );
  writeFileSync(
    join(cardsDir, 'test-thicket.json'),
    card('test:thicket', 'Test Thicket', 'partial'),
  );

  const source: DeckSource = { cardsDir, supportPath: join(dir, 'support.json') };
  writeFileSync(
    source.supportPath,
    JSON.stringify({
      'test:bear': {
        name: "Bramble's Bear",
        status: 'needs-review',
        reasons: ['ward: unresolved'],
      },
      'test:thicket': {
        name: 'Test Thicket',
        status: 'partial',
        reasons: ['some lines unsupported'],
      },
      'test:forest': { name: 'Test Forest', status: 'supported' },
    }),
  );
  return { source, dir };
}

/** Write a decklist into the fixture's directory. */
function deckFile(dir: string, name: string, lines: readonly string[]): string {
  const path = join(dir, `${name.toLowerCase().replaceAll(/\W+/gu, '-')}.json`);
  writeFileSync(path, deck(name, lines));
  return path;
}

/** The refusal a set of decks produces, or a failure if it does not refuse. */
function refusalOf(decks: readonly LoadedDeck[]): PartialDeckError {
  try {
    requireRunnable(decks);
  } catch (error) {
    if (error instanceof PartialDeckError) return error;
    throw error;
  }
  throw new Error('this match should not have been allowed to start');
}

describe('resolving a decklist against the compiled cards', () => {
  it('keeps what the engine can play and reports the rest, by reason', () => {
    const { source, dir } = fixture();
    const path = deckFile(dir, 'Half a deck', [
      '7 [FDN:1] Test Forest',
      // Spelled with the typographic apostrophe Arena uses: names are folded.
      '4 [FDN:2] Bramble\u2019s Bear',
      '2 [FDN:3] Test Thicket',
      '3 [FDN:4] Card Nobody Compiled',
    ]);

    const loaded = loadDeck(path, source, readCompiled(source));

    expect(loaded.deck.name).toBe('Half a deck');
    expect(loaded.deck.cards).toHaveLength(7);
    expect(loaded.deck.cards.every((key) => key === 'test:forest')).toBe(true);

    expect(strippedCount(loaded)).toBe(9);
    // Stripped entries are named as the *decklist* spelled them — the Rust
    // arena's report does the same — so a card whose name was folded to find it
    // comes back with the typographic apostrophe it went in with.
    expect(loaded.stripped).toEqual([
      {
        count: 4,
        name: 'Bramble\u2019s Bear',
        reason: 'notPlayable',
        status: 'needs-review',
        because: ['ward: unresolved'],
      },
      {
        count: 2,
        name: 'Test Thicket',
        reason: 'notPlayable',
        status: 'partial',
        because: ['some lines unsupported'],
      },
      { count: 3, name: 'Card Nobody Compiled', reason: 'notCompiled' },
    ]);
    expect(isRunnable(loaded)).toBe(false);
  });

  it('calls a deck with nothing missing runnable', () => {
    const { source, dir } = fixture();
    const path = deckFile(dir, 'A whole deck', ['10 [FDN:1] Test Forest']);

    const loaded = loadDeck(path, source, readCompiled(source));
    expect(loaded.stripped).toEqual([]);
    expect(isRunnable(loaded)).toBe(true);
    expect(() => requireRunnable([loaded])).not.toThrow();
  });

  it('refuses an incomplete match, naming every card that is missing', () => {
    const { source, dir } = fixture();
    const path = deckFile(dir, 'Half a deck', [
      '7 [FDN:1] Test Forest',
      '4 [FDN:2] Bramble\u2019s Bear',
      '3 [FDN:4] Card Nobody Compiled',
    ]);
    const whole = loadDeck(deckFile(dir, 'A whole deck', ['10 [FDN:1] Test Forest']), source);

    const loaded = loadDeck(path, source, readCompiled(source));
    expect(() => requireRunnable([loaded, whole])).toThrow(PartialDeckError);

    const error = refusalOf([loaded, whole]);
    expect(error.message).toContain('Bramble\u2019s Bear ×4 (notPlayable)');
    expect(error.message).toContain('Card Nobody Compiled ×3 (notCompiled)');
    expect(error.message).toContain('--allow-partial');
    expect(error.message).toContain('pnpm cards compile --deck');
    // A whole deck is not in the list: the report is about what is wrong.
    expect(error.decks).toHaveLength(1);
  });

  it('writes a report that says out loud that the numbers are not results', () => {
    const { source, dir } = fixture();
    const subject = loadDeck(deckFile(dir, 'Half a deck', ['7 [FDN:1] Test Forest']), source);
    const opponent = loadDeck(
      deckFile(dir, 'Two cards', ['1 [FDN:1] Test Forest', '1 [FDN:2] Bramble\u2019s Bear']),
      source,
    );

    const report = supportReport([subject, opponent], { games: 20, allowPartial: true });
    expect(report.games).toBe(20);
    expect(report.allowPartial).toBe(true);
    expect(report.runnable).toBe(false);
    expect(report.decks[0]?.cards).toBe(7);
    expect(report.decks[0]?.stripped).toEqual([]);
    expect(report.decks[1]?.stripped).toHaveLength(1);
  });

  it('refuses a directory with no cards in it rather than playing nothing', () => {
    const { source } = fixture();
    expect(() => readCompiled({ ...source, cardsDir: join(source.cardsDir, 'nowhere') })).toThrow(
      /no compiled cards/u,
    );
  });
});
