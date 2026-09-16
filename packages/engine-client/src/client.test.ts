/**
 * The integration test: a real `mtg-engine serve`, over a real pipe.
 *
 * Everything here talks to the binary this repository builds, because the things
 * that break a protocol — framing, correlation, error codes — are exactly the
 * things a mock cannot break. It builds the engine first, so a run can never
 * pass against a binary from last week.
 */
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { repoRoot } from './binary.js';
import { EngineClient } from './client.js';
import { BridgeError, type Decision, type DecisionRequest, type DeckSpec } from './types.js';

const root = repoRoot();

/** The cards the bridge's own tests use, so both sides play the same game. */
const FIXTURES = join(root, 'engine/crates/bridge/tests/fixtures');

/** The one card in them. */
const FOREST = 'fixture:forest';

/** A full game of lands and passes is a few thousand messages. */
const GAME_TIMEOUT_MS = 300_000;

/** A cold `cargo build` is minutes; a warm one is a moment. */
const BUILD_TIMEOUT_MS = 900_000;

/**
 * How many turns the played-out game runs for.
 *
 * A game has to end somehow, and today the turn limit is the only way: a player
 * who draws from an empty library is *recorded* as having done so, but losing
 * for it is a state-based action, and those arrive in M2. Twenty turns of two
 * players playing lands and passing is a few hundred decisions, which is plenty
 * of protocol to exercise.
 */
const TURN_LIMIT = 20;

/** Far more decisions than {@link TURN_LIMIT} turns can possibly need. */
const RUNAWAY_GAME = 5_000;

let engine: EngineClient;

beforeAll(() => {
  buildEngine();
  engine = EngineClient.start();
  return engine.loadCards({ dir: FIXTURES }).then(() => undefined);
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  await engine.stop();
});

describe('a game over the bridge', () => {
  it(
    'lets a random agent play one to the end',
    async () => {
      const random = seeded(20260916);
      const gameId = await engine.newGame({
        decks: [deck('North', 60), deck('South', 60)],
        seed: 'a-whole-game',
        rules: { turnLimit: TURN_LIMIT },
      });

      let step = await engine.advance(gameId);
      let decisions = 0;
      let lands = 0;
      let sawLandOption = false;

      while (step.pending !== null) {
        const request: DecisionRequest = step.pending;
        // A pilot reads its own view before answering; so does this one, which is
        // also how we find out the view agrees with the request.
        const view = await engine.view(gameId, request.player);
        expect(view.pending?.kind).toBe(request.kind);

        if (request.kind === 'priority' && request.options.some((it) => it.kind === 'land')) {
          sawLandOption = true;
        }
        const decision = decide(request, random);
        if (decision.kind === 'priority' && decision.option.startsWith('land:')) lands += 1;

        step = await engine.advance(gameId, decision);
        decisions += 1;
        expect(decisions).toBeLessThan(RUNAWAY_GAME);
      }

      expect(step.gameOver).not.toBeNull();
      expect(step.gameOver?.kind).toMatch(/^(winner|draw)$/u);
      expect(decisions).toBeGreaterThan(100);
      expect(sawLandOption).toBe(true);
      expect(lands).toBeGreaterThan(0);

      const view = await engine.view(gameId, 0);
      expect(view.turn.number).toBeGreaterThan(1);
      expect(view.result).toEqual(step.gameOver);
      // Further calls on a finished game are a no-op, not an error, so a naive
      // `while (pending)` loop always terminates.
      expect((await engine.advance(gameId)).pending).toBeNull();
    },
    GAME_TIMEOUT_MS,
  );

  it('carries a line separator through the framing intact', async () => {
    // U+2028 and U+2029 are legal unescaped inside a JSON string, and a client
    // that split lines with `readline` would tear this message in half.
    const name = 'North\u2028of\u2029the wall';
    const gameId = await engine.newGame({
      decks: [{ name, cards: [FOREST, FOREST] }, deck('South', 2)],
      seed: 'separators',
    });

    const view = await engine.view(gameId, 0);
    expect(view.players[0]?.name).toBe(name);
    await engine.close(gameId);
  });

  it('answers an id that is not on offer with illegal_decision, and keeps the game', async () => {
    const gameId = await engine.newGame({ decks: [deck('A', 8), deck('B', 8)], seed: 'illegal' });
    const step = await engine.advance(gameId);
    expect(step.pending?.kind).toBe('mulligan');

    const refusal = await refusalOf(
      engine.advance(gameId, { kind: 'mulligan', option: 'shuffle-it-again' }),
    );
    expect(refusal.code).toBe('illegal_decision');
    expect(refusal.message).toContain('shuffle-it-again');

    // The game never moved: the same question is still on the table.
    const kept = await engine.advance(gameId, { kind: 'mulligan', option: 'keep' });
    expect(kept.events.length).toBeGreaterThan(0);
    await engine.close(gameId);
  });

  it('says unknown_game about a game that has been closed', async () => {
    const gameId = await engine.newGame({ decks: [deck('A', 2), deck('B', 2)], seed: 'closed' });
    await engine.close(gameId);
    expect((await refusalOf(engine.view(gameId, 0))).is('unknown_game')).toBe(true);
  });
});

describe('a hundred games in one process', () => {
  it(
    'keeps them apart',
    async () => {
      const count = 100;
      const seats = Array.from({ length: count }, (_, seat) => seat);

      // All hundred opened at once: a client that correlated replies by arrival
      // order instead of by id would shuffle these together.
      const games = await Promise.all(
        seats.map(async (seat) =>
          engine.newGame({
            decks: [deck(`north-${seat}`, 12), deck(`south-${seat}`, 12)],
            seed: `seed-${seat}`,
            // The mulligan goes round from whoever is on the play, so the coin
            // flip is fixed here: this test is about which game an answer reaches,
            // not about who won the toss.
            startingPlayer: 0,
          }),
        ),
      );
      expect(new Set(games).size).toBe(count);

      const starts = await Promise.all(games.map(async (id) => engine.advance(id)));
      for (const start of starts) expect(start.pending?.kind).toBe('mulligan');

      // Answer only the even ones, all at once. Nothing an odd game is waiting for
      // may change, and every name must still belong to its own game.
      const even = games.filter((_, seat) => seat % 2 === 0);
      await Promise.all(even.map(async (id) => engine.advance(id, keep())));

      for (const [seat, id] of games.entries()) {
        const view = await engine.view(id, 0);
        expect(view.players[0]?.name).toBe(`north-${seat}`);
        expect(view.players[1]?.name).toBe(`south-${seat}`);
        // Seat 0 mulligans first, so answering it hands the question to seat 1 and
        // leaves this view with nothing pending.
        expect(view.pending?.kind).toBe(seat % 2 === 0 ? undefined : 'mulligan');
      }

      expect(engine.unmatchedReplies).toBe(0);
      await Promise.all(games.map(async (id) => engine.close(id)));
    },
    GAME_TIMEOUT_MS,
  );
});

describe('validate_card over the wire', () => {
  it('answers with reasons instead of failing', async () => {
    const good = await engine.validateCard({
      key: 'fixture:bear',
      name: 'Bear',
      printed: { manaValue: 2, typeLine: 'Creature — Bear', types: ['creature'], oracleText: '' },
      abilities: [],
      support: { status: 'supported' },
      meta: { compilerVersion: 'test', schemaVersion: 1, sourceHash: 'x' },
    });
    expect(good).toEqual({ valid: true, violations: [] });

    const bad = await engine.validateCard({ name: 'Half a card' });
    expect(bad.valid).toBe(false);
    expect(bad.violations.length).toBeGreaterThan(0);
  });
});

/** The {@link BridgeError} a call was refused with, or a failure if it was not. */
async function refusalOf(call: Promise<unknown>): Promise<BridgeError> {
  const outcome = await call.then(
    (result) => result,
    (error: unknown) => error,
  );
  if (outcome instanceof BridgeError) return outcome;
  throw new Error(`expected a refusal, got ${JSON.stringify(outcome)}`);
}

/** A deck of one card, repeated. */
function deck(name: string, size: number): DeckSpec {
  return { name, cards: Array.from({ length: size }, () => FOREST) };
}

/** The answer that keeps an opening hand. */
function keep(): Decision {
  return { kind: 'mulligan', option: 'keep' };
}

/**
 * The random agent: whatever the request offers, chosen at random.
 *
 * It knows nothing about Magic, which is the point — it exercises the protocol,
 * not the rules. A kind it has never been asked is an error rather than a guess,
 * so the day the engine starts asking something new, this says so.
 */
function decide(request: DecisionRequest, random: () => number): Decision {
  switch (request.kind) {
    case 'priority':
    case 'mulligan':
      return { kind: request.kind, option: pick(request.options, random).id };
    case 'bottomCards':
      return {
        kind: 'bottomCards',
        ids: shuffle(
          request.choices.map((it) => it.id),
          random,
        ).slice(0, request.count),
      };
    default:
      throw new Error(`the random agent has no answer for a ${request.kind} request`);
  }
}

/** One of them, never `undefined`. */
function pick<T>(options: readonly T[], random: () => number): T {
  const chosen = options[Math.floor(random() * options.length)];
  if (chosen === undefined) throw new Error('a request offered no options');
  return chosen;
}

/** A copy, shuffled. */
function shuffle<T>(items: readonly T[], random: () => number): T[] {
  const copy = [...items];
  for (let index = copy.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(random() * (index + 1));
    [copy[index], copy[swap]] = [copy[swap] as T, copy[index] as T];
  }
  return copy;
}

/** mulberry32: a seeded generator, so a failing game can be replayed. */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Build the engine this test talks to.
 *
 * Skipped when `MTG_ENGINE_BIN` says which binary to use — that is the contract
 * of the override, and building something else would defeat it.
 */
function buildEngine(): void {
  if ((process.env['MTG_ENGINE_BIN'] ?? '') !== '') return;
  const attempts = [
    { command: 'mise', args: ['exec', '--', 'cargo', 'build', '--bin', 'mtg-engine'] },
    { command: 'cargo', args: ['build', '--bin', 'mtg-engine'] },
  ];
  for (const { command, args } of attempts) {
    try {
      execFileSync(command, args, { cwd: root, stdio: 'pipe' });
      return;
    } catch (error) {
      if (isMissing(error)) continue;
      throw new Error(`\`${command} ${args.join(' ')}\` failed:\n${outputOf(error)}`, {
        cause: error,
      });
    }
  }
  throw new Error('neither mise nor cargo is on PATH: build mtg-engine, or set MTG_ENGINE_BIN');
}

/** Whether a spawn failed because the command is not installed. */
function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

/** Whatever a failed build said. */
function outputOf(error: unknown): string {
  const failure = error as { stderr?: unknown; stdout?: unknown } | null;
  return [failure?.stdout, failure?.stderr]
    .map((stream) => (Buffer.isBuffer(stream) ? stream.toString('utf8') : ''))
    .join('')
    .trim();
}
