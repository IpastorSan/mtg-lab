/**
 * The LLM pilot against the real engine and the real API.
 *
 * This is the only test in the repo that spends money, so it is off unless
 * `MTG_LAB_LIVE_LLM=1` says otherwise, and it is the only place two claims can
 * actually be checked. **Zero illegal decisions**: every answer the engine
 * refuses comes back as a thrown `BridgeError`, so ten games that finished at
 * all finished legally. **The cache engages**: `cache_read_input_tokens` is
 * necessarily zero on the first decision, which writes the entry, and has to be
 * non-zero from the second on — if it is not, the system prompt has drifted
 * under Haiku 4.5's 4096-token floor or something volatile has crept into the
 * prefix, and the bill is ten times what it should be with no error anywhere.
 *
 * It prints what it spent. A benchmark whose per-game cost is a surprise is a
 * benchmark nobody runs twice.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { EngineClient } from '@mtg-lab/engine-client';

import { RandomAgent } from './agent.js';
import { type AutopilotAgent, withAutopilot } from './autopilot.js';
import {
  BUILD_TIMEOUT_MS,
  type EngineFixture,
  landsPlayed,
  playGame,
  startEngine,
} from './engine.fixtures.js';
import { LlmAgent } from './llm-agent.js';

/** The switch. Nothing here runs without it. */
const LIVE = process.env['MTG_LAB_LIVE_LLM'] === '1';

/** How many games the claim is about. */
const GAMES = 10;

/** Ten games of real API calls, one decision at a time. */
const LIVE_TIMEOUT_MS = 1_800_000;

let fixture: EngineFixture;
let engine: EngineClient;

beforeAll(async () => {
  if (!LIVE) return;
  fixture = await startEngine();
  engine = fixture.engine;
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  if (LIVE) await engine.stop();
});

describe.skipIf(!LIVE)('ten live games', () => {
  it(
    'plays them out with no illegal decision and a cache that engages',
    async () => {
      const pilots: LlmAgent[] = [];
      const seats: AutopilotAgent[] = [];

      for (let game = 0; game < GAMES; game += 1) {
        // One pilot per game: the conversation, the recovery counters and the
        // spend are all per game, which is what the arena will do too.
        const pilot = new LlmAgent({ name: `haiku-${String(game)}` });
        pilots.push(pilot);
        const seat = withAutopilot(pilot, { yieldUntil: 'endStep' });
        seats.push(seat);
        await playGame(fixture, {
          seed: `live-${String(game)}`,
          deckSize: 40,
          turnLimit: 8,
          agents: [seat, withAutopilot(new RandomAgent(game), { yieldUntil: 'endStep' })],
        });
      }

      const decisions = pilots.flatMap((pilot) => pilot.log);
      const asked = decisions.filter((entry) => !entry.auto);
      const spent = pilots.reduce((total, pilot) => total + pilot.spend.costUsd, 0);

      console.log(
        `${String(GAMES)} games, ${String(asked.length)} model decisions, ` +
          `$${spent.toFixed(4)} ($${(spent / GAMES).toFixed(4)}/game), ` +
          `${String(asked.filter((it) => it.usage.cached > 0).length)} cache hits`,
      );

      // A game that finished finished legally: an answer the engine refuses is a
      // thrown `BridgeError` and would have failed the run above.
      expect(engine.unmatchedReplies).toBe(0);
      expect(asked.length).toBeGreaterThan(0);

      // The yield passes up to the end step but never the seat's own land drop,
      // so the model was asked on its own turn and put a Forest down.
      const lands = seats.reduce((total, seat) => total + landsPlayed(seat.log), 0);
      expect(lands).toBeGreaterThan(0);

      // No seat gave up, and nothing was auto-answered by a recovery rule.
      for (const pilot of pilots) expect(pilot.concession).toBeUndefined();
      const recovered = decisions.filter((entry) => entry.response.recovery !== undefined);
      expect(recovered.map((entry) => entry.response.recovery)).toEqual([]);

      // The first decision of a game writes the cache entry; every one after it
      // reads it.
      for (const pilot of pilots) {
        const model = pilot.log.filter((entry) => !entry.auto);
        for (const [index, entry] of model.entries()) {
          if (index === 0) continue;
          expect(entry.usage.cached, `${pilot.name} decision ${String(index)}`).toBeGreaterThan(0);
        }
      }
    },
    LIVE_TIMEOUT_MS,
  );
});
