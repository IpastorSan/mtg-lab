/**
 * One game, over one bridge, written down as it is played.
 *
 * The loop the whole arena is built around, and the TS twin of
 * `engine/crates/arena/src/run.rs::run_game`. It owns no rules and makes no
 * choices: it asks the bridge what is pending, shows the seat being asked its own
 * view, hands the answer back, and writes down every answer and every event.
 *
 * # Why it records events as well as decisions
 *
 * `decisions` is what makes a game replayable — seed plus decks plus answers
 * *is* the game — but a file with nothing but answers in it cannot be read by a
 * human or drawn by a viewer. `events` is what happened, in order, and it is the
 * same list the Rust runner writes, so the two are readable by the same code.
 *
 * # The guard
 *
 * A game that will not end has to fail as a game that will not end, not as a
 * benchmark that hangs: {@link MAX_DECISIONS} is far past any real game (the
 * engine's own fuzzer allows a hundred thousand *advances*, and a benchmark game
 * is a turn limit, not a marathon) and close enough to fail in minutes.
 */
import type { Decision, DeckSpec, EngineClient, GameEvent, PlayerId } from '@mtg-lab/engine-client';

import type { SeatPilot } from './agents.js';
import { type AgentReport, type GameRecord, type RecordedDecision, outcomeOf } from './record.js';

/** How many decisions one game may take before it is called stuck. */
export const MAX_DECISIONS = 20_000;

/** Everything one game needs. */
export interface PlayOptions {
  /** The bridge to play it on. */
  readonly engine: EngineClient;
  /** The fingerprint of the cards it is loaded with, for the record. */
  readonly cardsHash: string;
  /** The decks, in seat order. */
  readonly decks: readonly DeckSpec[];
  /** One pilot per seat, fresh for this game. */
  readonly seats: readonly SeatPilot[];
  /** The seed every shuffle and coin flip follows from. */
  readonly seed: string;
  /** The turn the game is a draw after. */
  readonly turnLimit: number;
  /**
   * Who takes the first turn; absent means the engine flips for it.
   *
   * A caller that forces this can still write the game down, and cannot replay
   * it: a replay request has no room for it (see `run-match.ts`, `seatOf`), so
   * the recording would come back refusing to play out.
   */
  readonly startingPlayer?: PlayerId;
}

/** A game that stopped without ending. */
export class GameDidNotEndError extends Error {
  constructor(seed: string, detail: string) {
    super(`${seed}: ${detail}`);
    this.name = 'GameDidNotEndError';
  }
}

/**
 * Play one game to the end and hand back the record.
 *
 * @throws {GameDidNotEndError} if the game stops without a result, or takes more
 * than {@link MAX_DECISIONS} answers; whatever a pilot throws comes out as it is.
 */
export async function playGame(options: PlayOptions): Promise<GameRecord> {
  const { engine, decks, seats, seed, turnLimit } = options;
  const gameId = await engine.newGame({
    decks,
    seed,
    rules: { turnLimit },
    ...(options.startingPlayer === undefined ? {} : { startingPlayer: options.startingPlayer }),
  });

  const decisions: RecordedDecision[] = [];
  const events: GameEvent[] = [];
  const asked = seats.map(() => 0);

  let step = await engine.advance(gameId);
  while (step.pending !== null) {
    const request = step.pending;
    const pilot = seats[request.player];
    if (pilot === undefined) {
      throw new GameDidNotEndError(
        seed,
        `the engine asked seat ${String(request.player)}, which has no pilot`,
      );
    }

    const view = await engine.view(gameId, request.player);
    const index = asked[request.player] ?? 0;
    asked[request.player] = index + 1;
    const decision: Decision = await pilot.agent.decide(request, view, {
      gameId,
      index,
      render: pilot.render,
    });

    decisions.push({ player: request.player, decision });
    if (decisions.length > MAX_DECISIONS) {
      throw new GameDidNotEndError(
        seed,
        `still going after ${String(MAX_DECISIONS)} decisions, on turn ${String(view.turn.number)}`,
      );
    }

    events.push(...step.events);
    step = await engine.advance(gameId, decision);
  }
  events.push(...step.events);

  const over = step.gameOver;
  if (over === null) {
    throw new GameDidNotEndError(seed, 'the engine stopped asking and the game has no result');
  }

  // The result of a game is in its final position, and `GameResult` carries the
  // winner and the reason but neither the turn count nor the life totals a
  // record is supposed to hold. Seat zero's view has all four, and it is public
  // information by then: the game is over.
  const view = await engine.view(gameId, 0);
  await engine.close(gameId);

  const books = seats.map((pilot) => pilot.books?.());
  return {
    seed,
    cardsHash: options.cardsHash,
    turnLimit,
    decks,
    agents: seats.map((pilot, seat): AgentReport => ({
      name: pilot.name,
      player: seat,
      decisions: asked[seat] ?? 0,
      costUsd: books[seat]?.costUsd ?? 0,
      calls: books[seat]?.calls ?? 0,
      concession: books[seat]?.concession ?? null,
    })),
    result: outcomeOf(over, view),
    decisions,
    events,
    pilotLog: books.flatMap((it) => it?.log ?? []),
  };
}
