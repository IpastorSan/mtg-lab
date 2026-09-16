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
 * It builds the engine first, exactly as `@mtg-lab/engine-client`'s own
 * integration test does, so a green run cannot mean "passed against last week's
 * binary".
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type CardDef,
  type Decision,
  type DeckSpec,
  EngineClient,
  buildEngineBinary,
  isCardDef,
  repoRoot,
} from '@mtg-lab/engine-client';

import { RandomAgent, type PlayerAgent } from './agent.js';
import { withAutopilot } from './autopilot.js';
import { oracleFromCards, renderContext, renderDecision } from './render.js';

const root = repoRoot();

/** The cards the bridge's own tests use, so both sides play the same game. */
const FIXTURES = join(root, 'engine/crates/bridge/tests/fixtures');

/** The one card in them. */
const FOREST = 'fixture:forest';

/** A cold `cargo build` is minutes; a warm one is a moment. */
const BUILD_TIMEOUT_MS = 900_000;

/** Fifty games of lands and passes is a lot of messages. */
const GAMES_TIMEOUT_MS = 600_000;

/** How many rendered decisions the golden snapshot keeps. */
const GOLDEN_RENDERS = 20;

/** Far more decisions than any of these games can need. */
const RUNAWAY_GAME = 5_000;

let engine: EngineClient;
let oracle: ReturnType<typeof oracleFromCards>;

beforeAll(() => {
  buildEngineBinary(root);
  engine = EngineClient.start();
  oracle = oracleFromCards([cardFixture('forest.json')]);
  return engine.loadCards({ dir: FIXTURES }).then(() => undefined);
}, BUILD_TIMEOUT_MS);

afterAll(async () => {
  await engine.stop();
});

describe('golden renders', () => {
  it(
    'writes out the first twenty decisions of a seeded game',
    async () => {
      const renders: string[] = [];
      const played = await playGame({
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
          playGame({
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

/** How a game is set up and who plays it. */
interface GameSpec<A extends PlayerAgent> {
  /** The seed every shuffle follows from. */
  readonly seed: string;
  /** How many cards each deck holds. */
  readonly deckSize: number;
  /** The turn the game is a draw after. */
  readonly turnLimit: number;
  /** One agent per seat. */
  readonly agents: readonly A[];
  /** Called with each decision as the deciding seat would have read it. */
  readonly onDecision?: (rendered: string) => void;
}

/** What a played game left behind. */
interface PlayedGame<A extends PlayerAgent> {
  /** How it ended. */
  readonly over: Awaited<ReturnType<EngineClient['advance']>>['gameOver'];
  /** How many decisions it took. */
  readonly decisions: number;
  /** The agents that played it, for their logs. */
  readonly agents: readonly A[];
}

/**
 * Play one game to the end.
 *
 * The loop an arena will run, in miniature: ask the engine what it wants, show
 * the seat being asked its own view, render it, hand it to that seat's agent,
 * and send the answer back. One render context per seat, because the oracle text
 * a pilot has already been shown is that pilot's memory and not the game's.
 */
async function playGame<A extends PlayerAgent>(spec: GameSpec<A>): Promise<PlayedGame<A>> {
  const gameId = await engine.newGame({
    decks: spec.agents.map((agent, seat) => deck(`${agent.name}-${String(seat)}`, spec.deckSize)),
    seed: spec.seed,
    rules: { turnLimit: spec.turnLimit },
  });
  const contexts = spec.agents.map(() => renderContext(oracle));
  const seen = spec.agents.map(() => 0);

  let step = await engine.advance(gameId);
  let decisions = 0;
  while (step.pending !== null) {
    const request = step.pending;
    const agent = spec.agents[request.player];
    const ctx = contexts[request.player];
    if (agent === undefined || ctx === undefined) {
      throw new Error(`the engine asked seat ${String(request.player)}, which has no agent`);
    }

    const view = await engine.view(gameId, request.player);
    // Rendered only when somebody is reading: the autopilot answers most of these
    // itself, and building a prompt nothing will ever see is the one cost this
    // loop can avoid without changing what it proves.
    if (spec.onDecision !== undefined) spec.onDecision(renderDecision(view, request, ctx));

    const index = seen[request.player] ?? 0;
    seen[request.player] = index + 1;
    const decision: Decision = await agent.decide(request, view, { gameId, index, render: ctx });

    step = await engine.advance(gameId, decision);
    decisions += 1;
    if (decisions > RUNAWAY_GAME) throw new Error(`${spec.seed}: the game will not end`);
  }

  await engine.close(gameId);
  return { over: step.gameOver, decisions, agents: spec.agents };
}

/** A bare random agent, for the game whose renders are the point. */
function pilot(seed: number): PlayerAgent {
  return new RandomAgent(seed, `pilot-${String(seed)}`);
}

/** A deck of one card, repeated. */
function deck(name: string, size: number): DeckSpec {
  return { name, cards: Array.from({ length: size }, () => FOREST) };
}

/** One of the bridge's own card fixtures, checked against the schema as it is read. */
function cardFixture(name: string): CardDef {
  const card: unknown = JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
  if (!isCardDef(card)) throw new Error(`${name} is not a card the DSL can express`);
  return card;
}
