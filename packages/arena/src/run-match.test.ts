/**
 * The orchestrator, against a real bridge.
 *
 * Four games of two decks, on two bridges, with pilots that cost nothing —
 * `docs/plan.md`'s own acceptance test for `runMatch`, and the only one that can
 * be run on a machine with no API key: a benchmark harness that cannot be
 * exercised without paying Anthropic is a harness nobody debugs.
 *
 * What is checked here is the part a unit test cannot reach. The bridges really
 * are spawned, the cards really are loaded, and the games really are played —
 * **and then played back**: every file the run wrote is handed to the bridge's
 * `replay` method and has to come out the same game. That is the strongest
 * statement this repository can make about a result file, and it is made on
 * files produced by the code under test rather than on a fixture somebody wrote
 * by hand.
 *
 * The cards are the engine's own fixtures: thirty-seven hand-written cards with
 * lands, creatures and spells between them, which is enough for a game that
 * actually does something. `data/cards/compiled/` is the compiler's, and a test
 * that changed meaning every time it compiled another card would not be a test.
 */
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { buildEngineBinary, repoRoot } from '@mtg-lab/engine-client';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { seat } from './agents.js';
import { type DeckSource, type LoadedDeck, loadDeck, readCompiled } from './deck.js';
import { gameFilesIn } from './paths.js';
import type { GameRecord } from './record.js';
import { openCards, verifyReplay, verifyReplays } from './replay.js';
import { runMatch, seatOf } from './run-match.js';
import { gameSeed } from './seed.js';

const ROOT = repoRoot();

/** The engine's own fixture cards, which are the only ones guaranteed playable. */
const CARDS = join(ROOT, 'engine/crates/engine/tests/fixtures');

/** A cold `cargo build` is minutes; a warm one is a moment. */
const BUILD_TIMEOUT_MS = 900_000;

/** Four short games, two bridges, and two replays of each. */
const GAMES_TIMEOUT_MS = 600_000;

/** The directory the run writes into; one per file, so the tests cannot collide. */
function workspace(): string {
  return mkdtempSync(join(tmpdir(), 'arena-run-'));
}

/** A card directory and a support index that is deliberately not there. */
function sources(): DeckSource {
  // The engine's fixtures carry their own verdict in the file, and there is no
  // index beside them: `readSupport` answering nothing is the fallback path,
  // which is worth having exercised.
  return { cardsDir: CARDS, supportPath: join(workspace(), 'no-such-support.json') };
}

/**
 * A forty-card decklist built out of the fixture cards that exist.
 *
 * Written as a file rather than as a `DeckSpec`, because resolving a decklist by
 * name is half of what `deck.ts` does and a spec built by the test would skip it.
 */
function deckFile(dir: string, name: string): string {
  const names = readdirSync(CARDS)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map(
      (file) =>
        JSON.parse(readFileSync(join(CARDS, file), 'utf8')) as { key: string; name: string },
    )
    // Tokens are `CardDef`s too, and a token in a library is not a deck.
    .filter((card) => !card.key.startsWith('fixture:token'))
    .map((card) => card.name)
    .slice(0, 10);

  const path = join(dir, `${name.toLowerCase().replaceAll(/\W+/gu, '-')}.json`);
  writeFileSync(path, JSON.stringify({ name, cards: names.map((card) => `4 [TST:1] ${card}`) }));
  return path;
}

/** The two decks every test in here plays with. */
function decks(dir: string): { deckA: LoadedDeck; deckB: LoadedDeck } {
  const source = sources();
  const compiled = readCompiled(source);
  return {
    deckA: loadDeck(deckFile(dir, 'Orchestrator Subject'), source, compiled),
    deckB: loadDeck(deckFile(dir, 'Orchestrator Opponent'), source, compiled),
  };
}

let engine: Awaited<ReturnType<typeof openCards>> | undefined;

beforeAll(() => {
  buildEngineBinary(ROOT);
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  await engine?.stop();
});

describe('a match of four games on two workers', () => {
  it(
    'plays them all, on their own seeds and seats, and writes each one down',
    async () => {
      const dir = workspace();
      const { deckA, deckB } = decks(dir);

      const { summary, files } = await runMatch({
        deckA,
        deckB,
        agentA: seat('greedy'),
        agentB: seat('random'),
        games: 4,
        seed: 'orchestrator',
        parallelism: 2,
        outDir: dir,
        cardsDir: CARDS,
        turnLimit: 6,
      });

      expect(files).toHaveLength(4);
      expect(files.map((file) => file.endsWith('.json'))).toEqual([true, true, true, true]);
      const onDisk = gameFilesIn(dir);
      expect(onDisk).toHaveLength(4);

      const records = files.map((file) => JSON.parse(readFileSync(file, 'utf8')) as GameRecord);
      for (const [index, record] of records.entries()) {
        // One seed per game, derived from the match seed and the index.
        expect(record.seed).toBe(gameSeed('orchestrator', index));
        expect(record.cardsHash).toMatch(/^[0-9a-f]{16}$/u);
        expect(record.turnLimit).toBe(6);
        expect(record.decisions.length).toBeGreaterThan(0);
        expect(record.events.length).toBeGreaterThan(0);
        expect(record.result.reason).toMatch(/^(opponentLost|turnLimit)$/u);
        expect(record.result.finalLife).toHaveLength(2);
        expect(record.agents.map((agent) => agent.name)).toEqual(
          index < 2 ? ['greedy', 'random'] : ['random', 'greedy'],
        );
        // Seats alternate in pairs: games 0 and 1 have the subject in seat zero,
        // games 2 and 3 have it in seat one. Nobody forces who is *on the play*
        // — that is the engine's flip, because it has to be for the recording to
        // replay — so what is asserted is that the file says who went first.
        expect(record.decks[0]?.name).toBe(
          index < 2 ? 'Orchestrator Subject' : 'Orchestrator Opponent',
        );
        // The narrowing is the schema's, not a cast: `gameStarted` is a variant
        // of the generated `GameEvent` union, and asserting it is what gives
        // the two fields below their types.
        const started = record.events[0];
        if (started?.kind !== 'gameStarted') throw new Error('the first event is the start');
        expect(started.seed).toBe(record.seed);
        expect([0, 1]).toContain(started.startingPlayer);
      }

      // Four games, counted once each, and the win rate is a fraction of them.
      expect(summary.games).toBe(4);
      expect(summary.wins + summary.losses + summary.draws).toBe(4);
      expect(summary.failed).toBe(0);
      expect(summary.failures).toEqual([]);
      expect(summary.winRate).toBeCloseTo(summary.wins / 4);
      expect(summary.decisions).toBeGreaterThan(0);
      expect(summary.costUsd).toBe(0);
      expect(summary.pilotErrors).toBe(0);
      expect(summary.cardsHash).toMatch(/^[0-9a-f]{16}$/u);

      // The two files nobody has to read a game for: what was dropped (nothing),
      // and what the match came to.
      const report = JSON.parse(readFileSync(join(dir, 'support-report.json'), 'utf8')) as {
        runnable: boolean;
        games: number;
        decks: { cards: number; stripped: unknown[] }[];
      };
      expect(report.games).toBe(4);
      expect(report.runnable).toBe(true);
      expect(report.decks.map((deck) => deck.cards)).toEqual([40, 40]);
      expect(report.decks.flatMap((deck) => deck.stripped)).toEqual([]);
      expect(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8'))).toEqual(summary);
    },
    GAMES_TIMEOUT_MS,
  );

  it(
    'plays greedy against greedy to a life loss on the seats’ standing yield',
    async () => {
      // MTG-46: a seat whose yield passed its own main phases never played a
      // land, and every game was a draw on the turn limit with both at 20.
      // A deck with lands enough to cast what it holds, so a game that runs to
      // the turn limit says the seats never acted rather than that they could not.
      const dir = workspace();
      const source = sources();
      const compiled = readCompiled(source);
      const path = join(dir, 'stompy.json');
      const list = ['16 Forest', '12 Grizzly Bears', '8 Rampaging Brute', '4 Giant Growth'];
      writeFileSync(
        path,
        JSON.stringify({ name: 'Stompy', cards: list.map((line) => line.replace(' ', ' [TST:1] ')) }),
      );
      const stompy = loadDeck(path, source, compiled);
      const { files } = await runMatch({
        deckA: stompy,
        deckB: stompy,
        agentA: seat('greedy'),
        agentB: seat('greedy'),
        games: 2,
        seed: 'life-loss',
        parallelism: 2,
        outDir: dir,
        cardsDir: CARDS,
        turnLimit: 30,
      });

      for (const file of files) {
        const record = JSON.parse(readFileSync(file, 'utf8')) as GameRecord;
        expect(record.result.reason).toBe('opponentLost');
      }
    },
    GAMES_TIMEOUT_MS,
  );

  it(
    'writes games that replay to the same game, and refuses ones that do not',
    async () => {
      const dir = workspace();
      const { deckA, deckB } = decks(dir);
      const { files } = await runMatch({
        deckA,
        deckB,
        agentA: seat('greedy'),
        agentB: seat('greedy'),
        games: 2,
        seed: 'verification',
        parallelism: 2,
        outDir: dir,
        cardsDir: CARDS,
        turnLimit: 6,
      });

      engine = await openCards(CARDS);
      const verdicts = await verifyReplays(files, engine);

      for (const verdict of verdicts) {
        expect(verdict.problem).toBeUndefined();
        expect(verdict.ok).toBe(true);
        expect(verdict.replayed?.finalStateHash).toMatch(/^[0-9a-f]{16}$/u);
      }

      // A file that is not a game file is a verdict, not a crash: this is the
      // check somebody runs over a directory they were handed.
      const rubbish = join(dir, 'game-99.json');
      writeFileSync(rubbish, JSON.stringify({ seed: 'x' }));
      const refused = await verifyReplay(rubbish, engine);
      expect(refused.ok).toBe(false);
      expect(refused.problem).toContain('no decks and decisions to replay');

      // Decisions that were edited — here, a recording that stops early — must
      // not replay to the same game. This is what makes the check worth running.
      const original = JSON.parse(readFileSync(files[0] as string, 'utf8')) as GameRecord;
      const truncated = join(dir, 'game-98.json');
      writeFileSync(
        truncated,
        JSON.stringify({ ...original, decisions: original.decisions.slice(0, -2) }),
      );
      const short = await verifyReplay(truncated, engine);
      expect(short.ok).toBe(false);
      expect(short.problem).toBeDefined();

      // The same decisions against a card set they were not recorded against:
      // the refusal names both hashes rather than replaying into nonsense.
      const otherCards = join(dir, 'game-97.json');
      writeFileSync(otherCards, JSON.stringify({ ...original, cardsHash: '0000000000000000' }));
      const wrong = await verifyReplay(otherCards, engine);
      expect(wrong.ok).toBe(false);
      expect(wrong.problem).toContain('0000000000000000');
    },
    GAMES_TIMEOUT_MS,
  );

  it('refuses to start a match whose decks are not whole', async () => {
    const dir = workspace();
    const { deckA } = decks(dir);
    const source = sources();
    const incomplete = loadDeck(
      (() => {
        const path = join(dir, 'incomplete.json');
        writeFileSync(
          path,
          JSON.stringify({
            name: 'Half a deck',
            cards: ['4 [TST:1] Grizzly Bears', '4 [TST:1] Card Nobody Compiled'],
          }),
        );
        return path;
      })(),
      source,
      readCompiled(source),
    );

    await expect(
      runMatch({
        deckA,
        deckB: incomplete,
        agentA: seat('greedy'),
        agentB: seat('greedy'),
        games: 2,
        seed: 'refused',
        parallelism: 1,
        outDir: dir,
        cardsDir: CARDS,
        turnLimit: 6,
      }),
    ).rejects.toThrow(/not whole/u);
    expect(gameFilesIn(dir)).toEqual([]);
  });
});

describe('seating', () => {
  it('gives each deck each seat for half the games', () => {
    // Two games per seat, alternating: over any even number of games the two
    // decks sat in seat zero the same number of times.
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(seatOf)).toEqual([0, 0, 1, 1, 0, 0, 1, 1]);
  });

  it('keeps alternating as the games go on', () => {
    for (let pair = 0; pair < 20; pair += 1) {
      expect(seatOf(pair * 2)).toBe(seatOf(pair * 2 + 1));
      expect(seatOf(pair * 2)).not.toBe(seatOf(pair * 2 + 2));
    }
  });
});
