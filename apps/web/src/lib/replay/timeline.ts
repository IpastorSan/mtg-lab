/**
 * A recorded game as a sequence of decisions, each placed in the event stream.
 *
 * A game file keeps its answers (`decisions`) and what happened (`events`) as
 * two flat lists, with nothing saying which events followed which answer. This
 * module puts them back together. Most answers leave a mark of their own as
 * the first thing that happens after them — a pass is a `priorityPassed` by
 * that seat, a land drop or a cast is the first event naming that card, a kept
 * hand is `handKept` — so each decision is *anchored* on the first such event
 * after the previous one. The few that leave no mark (a mode, a may, a scry
 * order, a target that is a player) are placed straight after the decision
 * before them, which is where the engine asks them: in the middle of the cast
 * or the resolution that decision started.
 *
 * Frame `i` is then "decision `i`, and everything up to the next question":
 * the seat was asked with `events[0, start)` on the table, and the board the
 * viewer draws for it is the one after `events[0, end)`. The board itself is
 * `board.ts`, which says why it is rebuilt from events rather than asked of
 * the engine.
 */
import { applyEvent, emptyBoard, objectIdsOf, type Step } from './board';
import type { Decision, GameEvent, GameFile, PilotLogEntry, PlayerId } from './game-file';

/** The URL parameter the open decision rides in, counted from 1, so a position can be linked. */
export const FRAME_PARAM = 'd';

export interface Frame {
  readonly index: number;
  readonly player: PlayerId;
  readonly decision: Decision;
  /** Where in `events` the seat was asked. */
  readonly start: number;
  /** Where the next seat was asked, or the end of the game. */
  readonly end: number;
  /** Whether `start` was read off an event this answer caused, or inferred. */
  readonly anchored: boolean;
  /** The turn and step it was asked in. */
  readonly turn: number;
  readonly step: Step | null;
  /** Life totals when it was asked, in seat order. */
  readonly lifeBefore: readonly number[];
  /** What the model said about it, when a model was asked. */
  readonly pilot: PilotLogEntry | null;
}

export interface TurnMark {
  readonly turn: number;
  readonly active: PlayerId;
  /** Life totals once the turn was over, in seat order. */
  readonly lifeAfter: readonly number[];
}

export interface Timeline {
  readonly frames: readonly Frame[];
  /** Turn 0 is the opening hands; then one mark per turn played. */
  readonly turns: readonly TurnMark[];
}

/** The number in `prefix:<n>[:…]`, or `null`. */
export function idIn(option: string, ...prefixes: readonly string[]): number | null {
  const [prefix, value] = option.split(':', 2);
  if (prefix === undefined || !prefixes.includes(prefix) || value === undefined) return null;
  const id = Number(value);
  return Number.isInteger(id) ? id : null;
}

/** The first event this answer makes happen, as a test; `null` when it makes none of its own. */
function anchorOf(player: PlayerId, decision: Decision): ((event: GameEvent) => boolean) | null {
  switch (decision.kind) {
    case 'priority': {
      if (decision.option === 'pass') {
        return (event) => event.kind === 'priorityPassed' && event.player === player;
      }
      // A land drop or a cast moves the card first; an activation's first
      // mark is its cost or its announcement, both of which name the source.
      const moved = idIn(decision.option, 'land', 'cast');
      if (moved !== null) {
        return (event) => event.kind === 'zoneChanged' && event.object.id === moved;
      }
      const source = idIn(decision.option, 'activate');
      return source === null ? null : (event) => objectIdsOf(event).includes(source);
    }
    case 'mulligan':
      return decision.option === 'keep'
        ? (event) => event.kind === 'handKept' && event.player === player
        : (event) => event.kind === 'mulliganTaken' && event.player === player;
    case 'declareAttackers':
      // An empty attack is not announced.
      return decision.attackers.length === 0
        ? null
        : (event) => event.kind === 'attackersDeclared' && event.player === player;
    case 'declareBlockers':
      return decision.blocks.length === 0
        ? null
        : (event) => event.kind === 'blockersDeclared' && event.player === player;
    case 'chooseTargets': {
      const id = decision.ids.map((it) => idIn(it, 'card')).find((it) => it !== null);
      return id === undefined || id === null
        ? null
        : (event) => event.kind === 'becameTarget' && event.object.id === id;
    }
    case 'bottomCards':
      return (event) => event.kind === 'cardsBottomed' && event.player === player;
    default:
      return null;
  }
}

/** Where each decision was asked, in `events`. */
function positions(game: GameFile): { start: number; anchored: boolean }[] {
  const placed: { start: number; anchored: boolean }[] = [];
  let cursor = 0;
  for (const { player, decision } of game.decisions) {
    const anchor = anchorOf(player, decision);
    const found =
      anchor === null ? -1 : game.events.findIndex((event, at) => at >= cursor && anchor(event));
    if (found >= 0) {
      placed.push({ start: found, anchored: true });
      cursor = found + 1;
    } else {
      placed.push({ start: Math.min(cursor, game.events.length), anchored: false });
    }
  }
  return placed;
}

/**
 * Pair each pilot log entry with the decision it was: the next one by the same
 * seat, in the same turn, of the same kind. The log is in order and only ever
 * skips decisions (the autopilot's), so a forward scan is enough.
 */
function attachPilotLog(frames: Omit<Frame, 'pilot'>[], log: readonly PilotLogEntry[]): Frame[] {
  const paired: Frame[] = frames.map((frame) => ({ ...frame, pilot: null }));
  let from = 0;
  for (const entry of log) {
    let at = from;
    while (
      at < frames.length &&
      !(
        frames[at]?.player === entry.player &&
        frames[at]?.turn === entry.turn &&
        frames[at]?.decision.kind === entry.requestKind
      )
    ) {
      at += 1;
    }
    const frame = paired[at];
    if (frame === undefined) continue;
    paired[at] = { ...frame, pilot: entry };
    from = at + 1;
  }
  return paired;
}

export function buildTimeline(game: GameFile): Timeline {
  const placed = positions(game);
  const board = emptyBoard(game);
  const asked: { turn: number; step: Step | null; life: number[] }[] = [];
  const turns: { turn: number; active: PlayerId; lifeAfter: number[] }[] = [
    { turn: 0, active: 0, lifeAfter: [] },
  ];
  const life = () => board.seats.map((seat) => seat.life);

  let next = 0;
  const askUpTo = (at: number) => {
    while (next < placed.length && (placed[next]?.start ?? Infinity) <= at) {
      asked.push({ turn: board.turn, step: board.step, life: life() });
      next += 1;
    }
  };
  game.events.forEach((event, at) => {
    askUpTo(at);
    if (event.kind === 'turnBegan') {
      const last = turns.at(-1);
      if (last !== undefined) last.lifeAfter = life();
      turns.push({ turn: event.number, active: event.active, lifeAfter: [] });
    }
    applyEvent(board, event);
  });
  askUpTo(Infinity);
  const last = turns.at(-1);
  if (last !== undefined) last.lifeAfter = life();

  const bare = game.decisions.map(({ player, decision }, index) => ({
    index,
    player,
    decision,
    start: placed[index]?.start ?? game.events.length,
    end: placed[index + 1]?.start ?? game.events.length,
    anchored: placed[index]?.anchored ?? false,
    turn: asked[index]?.turn ?? 0,
    step: asked[index]?.step ?? null,
    lifeBefore: asked[index]?.life ?? [],
  }));
  return { frames: attachPilotLog(bare, game.pilotLog), turns };
}

/** The frame a turn starts at: its first decision, or the nearest one before it. */
export function frameForTurn(timeline: Timeline, turn: number): number {
  const first = timeline.frames.find((frame) => frame.turn === turn);
  return (first ?? timeline.frames.findLast((frame) => frame.turn <= turn))?.index ?? 0;
}

/** The five phases a turn is read in, and the steps each one holds (CR 500.1). */
export const PHASES: readonly { readonly label: string; readonly steps: readonly Step[] }[] = [
  { label: 'Beginning', steps: ['untap', 'upkeep', 'draw'] },
  { label: 'Main', steps: ['precombatMain'] },
  {
    label: 'Combat',
    steps: [
      'beginningOfCombat',
      'declareAttackers',
      'declareBlockers',
      'firstStrikeDamage',
      'combatDamage',
      'endOfCombat',
    ],
  },
  { label: 'Main', steps: ['postcombatMain'] },
  { label: 'End', steps: ['endStep', 'cleanup'] },
];

export const STEP_LABELS: Readonly<Record<Step, string>> = {
  untap: 'Untap',
  upkeep: 'Upkeep',
  draw: 'Draw',
  precombatMain: 'First main',
  beginningOfCombat: 'Beginning of combat',
  declareAttackers: 'Declare attackers',
  declareBlockers: 'Declare blockers',
  firstStrikeDamage: 'First-strike damage',
  combatDamage: 'Combat damage',
  endOfCombat: 'End of combat',
  postcombatMain: 'Second main',
  endStep: 'End step',
  cleanup: 'Cleanup',
};
