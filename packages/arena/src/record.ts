/**
 * What one game was, written down the way both arenas write it.
 *
 * `docs/plan.md` gives the Rust runner and this one the same result shape so
 * that the viewer, the analysis and the blunder annotator only ever read one
 * format. `{ seed, decks, result, decisions, events }` is the Rust runner's
 * [`GameRecord`](../../../engine/crates/arena/src/run.rs) exactly; the three
 * fields beside it are what a *TypeScript* recording needs on top.
 *
 * # The file is also a replay request
 *
 * `cardsHash` and `turnLimit` are here because a replay needs them and nothing
 * else records them: `arena::ReplayRequest` is `{ cardsHash, seed, decks,
 * decisions, turnLimit }`, and every one of those is a field below. So a
 * `game-<i>.json` can be handed straight to `mtg-engine replay` (Rust's serde
 * ignores the fields it does not name) and to the bridge's `replay` method, with
 * no converter in between — which is what makes "replay verification" a check
 * of the file a benchmark just wrote rather than of a second, parallel format.
 *
 * # `agents` and `pilotLog` are not game state
 *
 * Neither of them affects how the game played out, so neither of them is in the
 * replay shape; they are what the benchmark is *for*. `agents` is the headline:
 * who sat where, how many decisions they answered, what they cost, whether they
 * gave up. `pilotLog` is the raw material: every decision a model actually made,
 * with the prompt it was shown, exactly as `packages/pilots` logged it at the
 * time. A pilot that answers out of the autopilot never reaches the model and
 * so is not in the log — those decisions are in `decisions`, which is where a
 * replay reads them from anyway.
 */
import type { Decision, DeckSpec, GameEvent, GameResult, PlayerId } from '@mtg-lab/engine-client';
import type { PilotDecisionEntry } from '@mtg-lab/pilots';

/** How a game ended, in the shape both arenas write. */
export interface GameOutcome {
  /** Who won; `null` for a draw, the turn limit included. */
  readonly winner: PlayerId | null;
  /** Why it ended: a `GameEndReason`, kept as a string so a newer engine's reason is data. */
  readonly reason: string;
  /** The last turn number played. */
  readonly turns: number;
  /** Life totals at the end, in seat order. */
  readonly finalLife: readonly number[];
}

/** One answer, and who gave it. The Rust runner's `RecordedDecision`. */
export interface RecordedDecision {
  /** Whose answer it was. */
  readonly player: PlayerId;
  /** What they answered. */
  readonly decision: Decision;
}

/** What one pilot did in one game, and what it cost. */
export interface AgentReport {
  /** What the seat is called in the table: `greedy`, `haiku`, … */
  readonly name: string;
  /** Which seat it sat in for this game, after the alternation. */
  readonly player: PlayerId;
  /** How many questions the engine asked it, autopilot answers included. */
  readonly decisions: number;
  /** What it spent, in dollars; zero for a pilot that cannot spend. */
  readonly costUsd: number;
  /** How many model calls were billed for. */
  readonly calls: number;
  /** Why the seat gave up, when it did. */
  readonly concession: string | null;
}

/** One game, from the shuffle to the last state-based action. */
export interface GameRecord {
  /** The seed the shuffle, the coin flip and the pilots all follow from. */
  readonly seed: string;
  /** Which cards it was played with, as the engine fingerprints them. */
  readonly cardsHash: string;
  /** The turn the game is a draw after; part of what the game *was*. */
  readonly turnLimit: number;
  /** The decks, in seat order. */
  readonly decks: readonly DeckSpec[];
  /** Who played each seat. */
  readonly agents: readonly AgentReport[];
  /** How it ended. */
  readonly result: GameOutcome;
  /** Every answer given, in order: this is what makes the file replayable. */
  readonly decisions: readonly RecordedDecision[];
  /** Every event, in order. */
  readonly events: readonly GameEvent[];
  /** Every decision a model made, in order; empty for a pilot that asks nobody. */
  readonly pilotLog: readonly PilotDecisionEntry[];
}

/** The outcome of a finished bridge game, as `advance` reports it. */
export function outcomeOf(
  over: GameResult,
  view: {
    readonly turn: { readonly number: number };
    readonly players: readonly { life: number }[];
  },
): GameOutcome {
  return {
    winner: over.kind === 'winner' ? over.player : null,
    reason: over.reason,
    turns: view.turn.number,
    finalLife: view.players.map((player) => player.life),
  };
}
