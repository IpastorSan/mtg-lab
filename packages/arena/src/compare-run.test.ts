/**
 * A comparison against a real bridge, and a resumed one.
 *
 * Two fixture decks, greedy against random, two games a deck pair: small
 * enough to play in seconds, whole enough to write every file a comparison
 * writes. The point of the second half is `--resume`: a match already on disk
 * and whole is kept as it is, and only a missing one is played again — on its
 * own seed, so the resumed report is the report a fresh run writes.
 */
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildEngineBinary, repoRoot } from '@mtg-lab/engine-client';
import { beforeAll, describe, expect, it } from 'vitest';

import { seat } from './agents.js';
import { runComparison } from './compare.js';
import { type DeckSource, loadDeck, readCompiled } from './deck.js';

const ROOT = repoRoot();
const CARDS = join(ROOT, 'engine/crates/engine/tests/fixtures');

/** Two forty-card decks out of the fixture cards, as decklist files. */
function decks(dir: string): ReturnType<typeof loadDeck>[] {
  const names = readdirSync(CARDS)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map(
      (file) =>
        JSON.parse(readFileSync(join(CARDS, file), 'utf8')) as { key: string; name: string },
    )
    .filter((card) => !card.key.startsWith('fixture:token'))
    .map((card) => card.name);
  const source: DeckSource = { cardsDir: CARDS, supportPath: join(dir, 'no-such-support.json') };
  const compiled = readCompiled(source);
  return [
    ['Fixture One', names.slice(0, 10)],
    ['Fixture Two', names.slice(5, 15)],
  ].map(([name, cards]) => {
    const path = join(dir, `${String(name)}.json`);
    writeFileSync(
      path,
      JSON.stringify({ name, cards: (cards as string[]).map((card) => `4 [TST:1] ${card}`) }),
    );
    return loadDeck(path, source, compiled);
  });
}

beforeAll(() => {
  buildEngineBinary(ROOT);
}, 900_000);

describe('a comparison', () => {
  it('writes the table, and a resumed run plays only what is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'arena-compare-'));
    const options = {
      decks: decks(dir),
      seats: [seat('greedy'), seat('random')],
      games: 2,
      paidGames: 2,
      seed: 'compare',
      parallelism: 2,
      outDir: join(dir, 'out'),
      cardsDir: CARDS,
      turnLimit: 6,
    };

    const first = await runComparison(options);
    expect(first.pairs).toHaveLength(1);
    expect(first.pairs[0]).toMatchObject({ deckPairs: 2, games: 4, gamesPerDeckPair: 2 });
    expect(readFileSync(join(dir, 'out/README.md'), 'utf8')).toContain('| greedy | — |');
    expect(readFileSync(join(dir, 'out/.gitignore'), 'utf8')).toContain('games/');

    const matches = join(dir, 'out/games/greedy-vs-random');
    const [kept, dropped] = readdirSync(matches).sort();
    const keptGame = join(matches, String(kept), 'game-0.json');
    const before = statSync(keptGame).mtimeMs;
    rmSync(join(matches, String(dropped), 'summary.json'));

    const resumed = await runComparison({ ...options, resume: true });
    // The whole match was kept, file and all; the other one was played again,
    // on the same seed, so the numbers come out the same.
    expect(statSync(keptGame).mtimeMs).toBe(before);
    expect(readFileSync(join(matches, String(dropped), 'summary.json'), 'utf8')).toContain(
      '"games": 2',
    );
    expect(resumed.pairs).toEqual(first.pairs);
    expect(resumed.pilotResults).toEqual(first.pilotResults);
  }, 600_000);
});
