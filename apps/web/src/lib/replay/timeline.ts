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
  /** What the model said about it, when a model was asked. */
  readonly pilot: PilotLogEntry | null;
}

export interface TurnMark {
  readonly turn: number;
  readonly active: PlayerId;
  /** The first decision asked in this turn, or `null` for a turn nobody was asked in. */
  readonly firstFrame: number | null;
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
      const id = idIn(decision.option, 'land', 'cast', 'activate');
      return id === null ? null : (event) => objectIdsOf(event).includes(id);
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
    let found = -1;
    if (anchor !== null) {
      for (let at = cursor; at < game.events.length; at += 1) {
        const event = game.events[at];
        if (event !== undefined && anchor(event)) {
          found = at;
          break;
        }
      }
    }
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
function attachPilotLog(
  frames: Omit<Frame, 'pilot'>[],
  log: readonly PilotLogEntry[],
): (PilotLogEntry | null)[] {
  const paired: (PilotLogEntry | null)[] = frames.map(() => null);
  let from = 0;
  for (const entry of log) {
    const at = frames.findIndex(
      (frame, index) =>
        index >= from &&
        frame.player === entry.player &&
        frame.turn === entry.turn &&
        frame.decision.kind === entry.requestKind,
    );
    if (at < 0) continue;
    paired[at] = entry;
    from = at + 1;
  }
  return paired;
}

export function buildTimeline(game: GameFile): Timeline {
  const placed = positions(game);
  const board = emptyBoard(game);
  const asked: { turn: number; step: Step | null }[] = [];
  const turns: { turn: number; active: PlayerId; lifeAfter: number[] }[] = [
    { turn: 0, active: 0, lifeAfter: [] },
  ];
  const life = () => board.seats.map((seat) => seat.life);

  let next = 0;
  const askUpTo = (at: number) => {
    while (next < placed.length && (placed[next]?.start ?? Infinity) <= at) {
      asked.push({ turn: board.turn, step: board.step });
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
  }));
  const pilots = attachPilotLog(bare, game.pilotLog);
  const frames = bare.map((frame, index) => ({ ...frame, pilot: pilots[index] ?? null }));

  return {
    frames,
    turns: turns.map((mark) => {
      const first = frames.find((frame) => frame.turn === mark.turn);
      return { ...mark, firstFrame: first === undefined ? null : first.index };
    }),
  };
}

/** The frame a turn starts at: its first decision, or the nearest one before it. */
export function frameForTurn(timeline: Timeline, turn: number): number {
  const mark = timeline.turns.find((it) => it.turn === turn);
  if (mark?.firstFrame !== null && mark?.firstFrame !== undefined) return mark.firstFrame;
  const before = timeline.frames.findLast((frame) => frame.turn <= turn);
  return before?.index ?? 0;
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
