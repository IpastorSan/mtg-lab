/**
 * The pilots, against the engine they will actually fly.
 *
 * Two things are checked here that no fixture can check. The **golden renders**
 * are the first twenty decisions of one seeded game, written out in full: a
 * change to the renderer, the view or the engine's questions shows up as a diff
 * in a file a human can read, which is the only practical way to review prompt
 * drift. The **fifty games** are the autopilot and the random agent playing to
 * the end over and over, where an answer the engine will not accept is a thrown
 * `BridgeError` and therefore a failure.
 *
 * The harness — building the binary, starting the client, playing a game to the
 * end — is `engine.fixtures.ts`, shared with the live LLM suite, so the run that
 * happens on every commit is the one that keeps it working.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { EngineClient } from '@mtg-lab/engine-client';

import { RandomAgent, type PlayerAgent } from './agent.js';
import { withAutopilot } from './autopilot.js';
import {
  BUILD_TIMEOUT_MS,
  type EngineFixture,
  landsPlayed,
  playGame,
  startEngine,
} from './engine.fixtures.js';

/** Fifty games of lands and passes is a lot of messages. */
const GAMES_TIMEOUT_MS = 600_000;

/** How many rendered decisions the golden snapshot keeps. */
const GOLDEN_RENDERS = 20;

let fixture: EngineFixture;
let engine: EngineClient;

beforeAll(async () => {
  fixture = await startEngine();
  engine = fixture.engine;
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  await engine.stop();
});

describe('golden renders', () => {
  it(
    'writes out the first twenty decisions of a seeded game',
    async () => {
      const renders: string[] = [];
      const played = await playGame(fixture, {
        seed: 'golden-renders',
        deckSize: 60,
        turnLimit: 6,
        agents: [pilot(1), pilot(2)],
        // Rendered before it is answered, and from the seat being asked: this is
        // the text a pilot would have been handed.
        onDecision: (rendered) => {
          if (renders.length < GOLDEN_RENDERS) renders.push(rendered);
        },
      });

      expect(renders).toHaveLength(GOLDEN_RENDERS);
      expect(played.decisions).toBeGreaterThan(GOLDEN_RENDERS);
      await expect(`${renders.join('\n\n')}\n`).toMatchFileSnapshot(
        '__snapshots__/golden-game.txt',
      );
    },
    GAMES_TIMEOUT_MS,
  );
});

describe('fifty autopilot games', () => {
  it(
    'plays them all to the end without an illegal decision',
    async () => {
      const games = await Promise.all(
        Array.from({ length: 50 }, async (_, seat) =>
          playGame(fixture, {
            seed: `autopilot-${String(seat)}`,
            deckSize: 40,
            turnLimit: 8,
            // Both seats on autopilot, and a different seed each: fifty games
            // that are each reproducible but not the same game fifty times.
            agents: [
              withAutopilot(new RandomAgent(seat * 2), { yieldUntil: 'endStep' }),
              withAutopilot(new RandomAgent(seat * 2 + 1), { yieldUntil: 'endStep' }),
            ],
          }),
        ),
      );

      for (const game of games) {
        expect(game.over?.kind).toMatch(/^(winner|draw)$/u);
        expect(game.decisions).toBeGreaterThan(0);
        // The yield passes up to the end step, but never a land drop: a game of
        // Forests where none was played is a pilot never asked on its own turn.
        const lands = game.agents.reduce((total, agent) => total + landsPlayed(agent.log), 0);
        expect(lands).toBeGreaterThan(0);
      }
      // Every answer the engine refuses arrives as a thrown `BridgeError`, so a
      // game that finished at all finished legally; this says so out loud.
      expect(games.every((game) => game.over !== null)).toBe(true);
      expect(engine.unmatchedReplies).toBe(0);

      // The autopilot did most of the work: if it were not, the point of it is
      // gone and an LLM would be paying for every one of these.
      const auto = games.flatMap((game) => game.agents.flatMap((agent) => agent.log));
      expect(auto.length).toBeGreaterThan(0);
      expect(auto.filter((it) => it.auto).length / auto.length).toBeGreaterThan(0.5);
    },
    GAMES_TIMEOUT_MS,
  );
});

/** A bare random agent, for the game whose renders are the point. */
function pilot(seed: number): PlayerAgent {
  return new RandomAgent(seed, `pilot-${String(seed)}`);
}
