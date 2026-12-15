/**
 * An arena game file, as the viewer reads it.
 *
 * Both arenas write `game-<i>.json` in one shape (`packages/arena/src/record.ts`
 * and the Rust runner's `GameRecord`): `{ seed, cardsHash, turnLimit, decks,
 * agents, result, decisions, events, pilotLog }`. This module types that shape
 * for the browser and checks a file that came from somewhere else — an upload,
 * or a run from an older engine — before anything draws it, so a wrong file is
 * one sentence saying which field is missing rather than a blank board.
 *
 * It is pure on purpose: the server reads local files through it and the open
 * page reads an uploaded one through the same function.
 */
import type { Decision, GameEvent, PlayerId } from '@mtg-lab/engine-client';

export type { Decision, GameEvent, PlayerId };

/** One seat's deck: a label and one card key per physical card. */
export interface GameDeck {
  readonly name: string;
  readonly cards: readonly string[];
}

/** Who flew a seat, and what it cost. */
export interface GameAgent {
  readonly name: string;
  readonly player: PlayerId;
  readonly decisions: number;
  readonly costUsd: number;
}

/** How the game ended. */
export interface GameOutcome {
  /** `null` for a draw, the turn limit included. */
  readonly winner: PlayerId | null;
  readonly reason: string;
  readonly turns: number;
  readonly finalLife: readonly number[];
}

/** One answer, and who gave it. */
export interface RecordedDecision {
  readonly player: PlayerId;
  readonly decision: Decision;
}

/**
 * One decision a model made, as `packages/pilots` logs it. Only the fields the
 * viewer shows are typed; the prompt and the raw response stay in the file.
 */
export interface PilotLogEntry {
  readonly player: PlayerId;
  readonly turn: number;
  readonly requestKind: string;
  readonly model: string;
  readonly latencyMs: number;
  readonly costUsd: number;
  readonly auto: boolean;
}

export interface GameFile {
  readonly seed: string;
  readonly turnLimit: number | null;
  readonly decks: readonly GameDeck[];
  readonly agents: readonly GameAgent[];
  readonly result: GameOutcome;
  readonly decisions: readonly RecordedDecision[];
  readonly events: readonly GameEvent[];
  readonly pilotLog: readonly PilotLogEntry[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function num(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function pilotEntry(value: unknown): PilotLogEntry | null {
  if (!isRecord(value)) return null;
  return {
    player: num(value['player']),
    turn: num(value['turn']),
    requestKind: str(value['requestKind']),
    model: str(value['model'], 'unknown model'),
    latencyMs: num(value['latencyMs']),
    costUsd: num(value['costUsd']),
    auto: value['auto'] === true,
  };
}

/**
 * Read a parsed JSON value as a game file, or throw saying what is wrong with
 * it. Events and decisions are taken as the engine wrote them — their types are
 * generated from its schema — and only their outer shape is checked here.
 */
export function parseGameFile(value: unknown): GameFile {
  if (!isRecord(value)) throw new Error('a game file is a JSON object');
  const { decks, decisions, events, result } = value;
  if (!Array.isArray(decks) || decks.length === 0 || !decks.every(isRecord)) {
    throw new Error('this file has no decks: it is not an arena game file');
  }
  if (!Array.isArray(decisions) || !Array.isArray(events)) {
    throw new Error('this file has no decisions or no events to replay');
  }
  if (!events.every((event) => isRecord(event) && typeof event['kind'] === 'string')) {
    throw new Error('an event in this file has no kind');
  }
  if (!decisions.every((it) => isRecord(it) && isRecord(it['decision']))) {
    throw new Error('a decision in this file is not `{ player, decision }`');
  }
  const outcome = isRecord(result) ? result : {};
  const agents = Array.isArray(value['agents']) ? value['agents'].filter(isRecord) : [];
  const pilotLog = Array.isArray(value['pilotLog']) ? value['pilotLog'] : [];

  return {
    seed: str(value['seed']),
    turnLimit: typeof value['turnLimit'] === 'number' ? value['turnLimit'] : null,
    decks: decks.map((deck, seat) => ({
      name: str(deck['name'], `Seat ${String(seat + 1)}`),
      cards: Array.isArray(deck['cards']) ? deck['cards'].map((card) => str(card)) : [],
    })),
    agents: agents.map((agent, seat) => ({
      name: str(agent['name'], 'unknown'),
      player: num(agent['player'], seat),
      decisions: num(agent['decisions']),
      costUsd: num(agent['costUsd']),
    })),
    result: {
      winner: typeof outcome['winner'] === 'number' ? outcome['winner'] : null,
      reason: str(outcome['reason'], 'unknown'),
      turns: num(outcome['turns']),
      finalLife: Array.isArray(outcome['finalLife'])
        ? outcome['finalLife'].map((it) => num(it))
        : [],
    },
    decisions: decisions as RecordedDecision[],
    events: events as GameEvent[],
    pilotLog: pilotLog.map(pilotEntry).filter((entry) => entry !== null),
  };
}

/** What the replay list shows of one game, without its events. */
export interface GameSummary {
  readonly decks: readonly string[];
  readonly pilots: readonly string[];
  readonly winner: PlayerId | null;
  readonly reason: string;
  readonly turns: number;
  readonly finalLife: readonly number[];
  readonly decisions: number;
  readonly costUsd: number;
}

export function summarize(game: GameFile): GameSummary {
  return {
    decks: game.decks.map((deck) => deck.name),
    pilots: game.decks.map(
      (_, seat) => game.agents.find((agent) => agent.player === seat)?.name ?? 'unknown',
    ),
    winner: game.result.winner,
    reason: game.result.reason,
    turns: game.result.turns,
    finalLife: game.result.finalLife,
    decisions: game.decisions.length,
    costUsd: game.agents.reduce((sum, agent) => sum + agent.costUsd, 0),
  };
}
