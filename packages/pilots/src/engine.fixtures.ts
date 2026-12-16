/**
 * The loop an arena will run, in miniature, for the tests that want a real game.
 *
 * Two suites play against the actual engine — `bridge.test.ts` on every run and
 * `llm-live.test.ts` only when somebody is paying for it — and they need the
 * same five things: a built binary, a client, the bridge's own card fixtures, a
 * game played to the end, and a deck to play it with. Written once here so the
 * cheap suite is the one that keeps it honest: a change to `EngineClient`, to
 * `AgentContext` or to the decision loop breaks the run that happens on every
 * commit, rather than lying in wait in the gated one until the next time
 * somebody spends money.
 *
 * Test material, excluded from the published build.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  type CardDef,
  type Decision,
  type DeckSpec,
  EngineClient,
  buildEngineBinary,
  isCardDef,
  repoRoot,
} from '@mtg-lab/engine-client';

import type { PlayerAgent } from './agent.js';
import type { LoggedDecision } from './autopilot.js';
import { type OracleSource, oracleFromCards, renderContext, renderDecision } from './render.js';

/** The repo this worktree is. */
export const ROOT = repoRoot();

/** The cards the bridge's own tests use, so both sides play the same game. */
export const FIXTURES = join(ROOT, 'engine/crates/bridge/tests/fixtures');

/** The one card in them. */
export const FOREST = 'fixture:forest';

/** A cold `cargo build` is minutes; a warm one is a moment. */
export const BUILD_TIMEOUT_MS = 900_000;

/** Far more decisions than any of these games can need. */
const RUNAWAY_GAME = 5_000;

/** A built engine, a running client, and the oracle text of what it was loaded with. */
export interface EngineFixture {
  /** The client, already holding the fixture cards. */
  readonly engine: EngineClient;
  /** What those cards say, for the `Card Reference` section. */
  readonly oracle: OracleSource;
}

/**
 * Build the engine, start it, and load the bridge's card fixtures.
 *
 * `cargo build` first, exactly as `@mtg-lab/engine-client`'s own integration
 * test does, so a green run cannot mean "passed against last week's binary".
 */
export async function startEngine(): Promise<EngineFixture> {
  buildEngineBinary(ROOT);
  const engine = EngineClient.start();
  await engine.loadCards({ dir: FIXTURES });
  return { engine, oracle: oracleFromCards([cardFixture('forest.json')]) };
}

/** How a game is set up and who plays it. */
export interface GameSpec<A extends PlayerAgent> {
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
export interface PlayedGame<A extends PlayerAgent> {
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
 * Ask the engine what it wants, show the seat being asked its own view, render
 * it, hand it to that seat's agent, and send the answer back. One render context
 * per seat, because the oracle text a pilot has already been shown is that
 * pilot's memory and not the game's.
 */
export async function playGame<A extends PlayerAgent>(
  fixture: EngineFixture,
  spec: GameSpec<A>,
): Promise<PlayedGame<A>> {
  const { engine } = fixture;
  const gameId = await engine.newGame({
    decks: spec.agents.map((agent, seat) => deck(`${agent.name}-${String(seat)}`, spec.deckSize)),
    seed: spec.seed,
    rules: { turnLimit: spec.turnLimit },
  });
  const contexts = spec.agents.map(() => renderContext(fixture.oracle));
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
    // Rendered only when somebody is reading: the autopilot answers most of
    // these itself, and building a prompt nothing will ever see is the one cost
    // this loop can avoid without changing what it proves.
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

/**
 * How many lands these autopilots' seats played, auto-answered or not.
 *
 * A game of Forests in which nobody played one is a game in which no pilot was
 * ever asked to act on its own turn — MTG-46's 30-turn draws — so the suites
 * that fly a yield assert this is not zero.
 */
export function landsPlayed(seats: readonly { readonly log: readonly LoggedDecision[] }[]): number {
  return seats
    .flatMap((seat) => seat.log)
    .filter(
      ({ request, decision }) =>
        request.kind === 'priority' &&
        decision.kind === 'priority' &&
        request.options.some((it) => it.id === decision.option && it.kind === 'land'),
    ).length;
}

/** A deck of one card, repeated. */
export function deck(name: string, size: number): DeckSpec {
  return { name, cards: Array.from({ length: size }, () => FOREST) };
}

/** One of the bridge's own card fixtures, checked against the schema as it is read. */
export function cardFixture(name: string): CardDef {
  const card: unknown = JSON.parse(readFileSync(join(FIXTURES, name), 'utf8'));
  if (!isCardDef(card)) throw new Error(`${name} is not a card the DSL can express`);
  return card;
}
