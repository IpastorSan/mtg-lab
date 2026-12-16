/**
 * Decisions and events in words, for the decision panel and the log under it.
 *
 * Ids are what the file holds (`card:57`, `cast:57`, `player:1`); a reader wants
 * the card's name and the seat's. Names come from the board — which object an
 * id is — and from the card lookup the server did against the pool.
 */
import type { Board, ObjectState } from './board';
import type { Decision, GameEvent, PlayerId } from './game-file';
import { idIn, STEP_LABELS } from './timeline';

/** What the pool says about one card key; `null` fields when it does not know. */
export interface CardInfo {
  readonly name: string;
  readonly manaCost: string;
  readonly typeLine: string;
  readonly power: string | null;
  readonly toughness: string | null;
  readonly loyalty: string | null;
  readonly colorIdentity: readonly string[];
  readonly image: string | null;
}

export type CardLookup = Readonly<Record<string, CardInfo>>;

/** A number with its sign, and a true minus: `+2`, `−3`, `0`. */
export function signed(value: number): string {
  return value > 0 ? `+${String(value)}` : value < 0 ? `−${String(-value)}` : '0';
}

/** A life total or a total of any kind, with a true minus when it is below zero. */
export function total(value: number): string {
  return value < 0 ? signed(value) : String(value);
}

/** Dollars, to the precision a model call's cost needs. */
export function costText(usd: number): string {
  return usd === 0 ? '$0' : `$${usd.toFixed(usd < 0.1 ? 4 : 2)}`;
}

/** The counters that change power and toughness, netted: +1/+1 against -1/-1. */
export function netPlusOnes(object: ObjectState): number {
  return (object.counters['+1/+1'] ?? 0) - (object.counters['-1/-1'] ?? 0);
}

/** The counters a tile lists by name: everything but the ones its stats already count. */
export function otherCounters(object: ObjectState): [string, number][] {
  return Object.entries(object.counters).filter(
    ([kind]) => kind !== '+1/+1' && kind !== '-1/-1' && kind !== 'loyalty',
  );
}

/**
 * The printed stats with counters on top — `3/3` for a 2/2 with a +1/+1, a
 * planeswalker's loyalty — or `null` for a card with neither. Continuous
 * effects are not in the events, so they are not in here (`board.ts`).
 */
export function statsOf(info: CardInfo | undefined, object: ObjectState): string | null {
  if (info?.power === null || info?.power === undefined || info.toughness === null) {
    return info?.loyalty === null || info?.loyalty === undefined
      ? null
      : String(Number(info.loyalty) + (object.counters['loyalty'] ?? 0));
  }
  const delta = netPlusOnes(object);
  const shift = (value: string) => {
    const number = Number(value);
    return Number.isFinite(number) ? String(number + delta) : value;
  };
  return `${shift(info.power)}/${shift(info.toughness)}`;
}

/** A key the pool does not know, made readable: `fixture:grizzly-bears` → `Grizzly Bears`. */
export function fallbackName(key: string): string {
  const tail = key.split(':').at(-1) ?? key;
  if (/^[0-9a-f]{8}-/.test(tail)) return `Unknown card ${tail.slice(0, 8)}`;
  return tail
    .split(/[-_]/)
    .filter((word) => word !== '')
    .map((word) => word[0]?.toUpperCase() + word.slice(1))
    .join(' ');
}

export interface Namer {
  card(id: number): string;
  seat(player: PlayerId): string;
}

export function namer(board: Board, cards: CardLookup, seats: readonly string[]): Namer {
  const keyName = (key: string | null) =>
    key === null ? 'a token' : (cards[key]?.name ?? fallbackName(key));
  const card = (id: number): string => {
    const object = board.objects.get(id);
    if (object === undefined) return `object ${String(id)}`;
    if (object.kind === 'token') {
      return object.source === null ? 'Token' : `Token from ${card(object.source)}`;
    }
    if (object.kind === 'ability') {
      return object.source === null ? 'an ability' : `${keyName(object.card)}'s ability`;
    }
    return keyName(object.card);
  };
  return { card, seat: (player) => seats[player] ?? `Seat ${String(player + 1)}` };
}

/** The question each decision answers, as the panel heads it. */
export const REQUEST_LABELS: Readonly<Record<Decision['kind'], string>> = {
  priority: 'Priority',
  declareAttackers: 'Declare attackers',
  declareBlockers: 'Declare blockers',
  assignCombatDamage: 'Assign combat damage',
  chooseTargets: 'Choose targets',
  chooseMode: 'Choose a mode',
  chooseX: 'Choose X',
  payAdditional: 'Pay an additional cost',
  payMana: 'Pay mana',
  chooseCards: 'Choose cards',
  arrangeCards: 'Arrange cards',
  yesNo: 'Yes or no',
  orderTriggers: 'Order triggers',
  mulligan: 'Mulligan or keep',
  bottomCards: 'Put cards on the bottom',
};

/** One option id in words: a card's name, a seat's name, or the id itself. */
function optionName(option: string, names: Namer): string {
  const card = idIn(option, 'card');
  if (card !== null) return names.card(card);
  const player = idIn(option, 'player');
  if (player !== null) return names.seat(player);
  return option;
}

function list(items: readonly string[], empty: string): string {
  return items.length === 0 ? empty : items.join(', ');
}

/** The answer, as a sentence fragment: "Cast Savannah Lions". */
export function describeAnswer(decision: Decision, names: Namer): string {
  switch (decision.kind) {
    case 'priority': {
      if (decision.option === 'pass') return 'Pass';
      const land = idIn(decision.option, 'land');
      if (land !== null) return `Play ${names.card(land)}`;
      const cast = idIn(decision.option, 'cast');
      if (cast !== null) return `Cast ${names.card(cast)}`;
      const source = idIn(decision.option, 'activate');
      if (source !== null) return `Activate ${names.card(source)}`;
      return decision.option;
    }
    case 'mulligan':
      return decision.option === 'keep' ? 'Keep' : 'Mulligan';
    case 'declareAttackers':
      return list(
        decision.attackers.map(
          (it) => `${optionName(it.attacker, names)} → ${optionName(it.defender, names)}`,
        ),
        'No attack',
      );
    case 'declareBlockers':
      return list(
        decision.blocks.map(
          (it) => `${optionName(it.blocker, names)} blocks ${optionName(it.attacker, names)}`,
        ),
        'No blocks',
      );
    case 'assignCombatDamage':
      return list(
        decision.assignments.map((it) => `${String(it.amount)} to ${optionName(it.object, names)}`),
        'No damage',
      );
    case 'chooseX':
      return `X = ${String(decision.value)}`;
    case 'yesNo':
      return decision.yes ? 'Yes' : 'No';
    case 'arrangeCards': {
      const top = decision.top.map((it) => optionName(it, names));
      const rest = decision.rest.map((it) => optionName(it, names));
      return `Top: ${list(top, 'none')} · away: ${list(rest, 'none')}`;
    }
    default:
      return list(
        decision.ids.map((it) => optionName(it, names)),
        'Nothing',
      );
  }
}

/** One event as a log line, or `null` for the bookkeeping nobody reads. */
export function describeEvent(event: GameEvent, names: Namer): string | null {
  const card = (ref: { id: number }) => names.card(ref.id);
  switch (event.kind) {
    case 'turnBegan':
      return `Turn ${String(event.number)} begins for ${names.seat(event.active)}`;
    case 'stepBegan':
      return event.step === 'untap' ? null : `${STEP_LABELS[event.step]}`;
    case 'cardDrawn':
      return `${names.seat(event.player)} draws ${card(event.object)}`;
    case 'landPlayed':
      return `${names.seat(event.player)} plays ${card(event.object)}`;
    case 'spellCast':
      return `${names.seat(event.player)} casts ${card(event.object)}`;
    case 'abilityActivated':
      return `${names.seat(event.player)} activates ${card(event.source)}`;
    case 'abilityTriggered':
      return `${card(event.source)} triggers`;
    case 'becameTarget':
      return `${card(event.source)} targets ${card(event.object)}`;
    case 'resolved':
      return `${card(event.object)} resolves`;
    case 'countered':
      return `${card(event.object)} is countered`;
    case 'fizzled':
      return `${card(event.object)} fizzles`;
    case 'playerDamaged':
      return event.source === null || event.source === undefined
        ? `${names.seat(event.player)} takes ${String(event.amount)}`
        : `${card(event.source)} deals ${String(event.amount)} to ${names.seat(event.player)}`;
    case 'objectDamaged':
      return event.source === null || event.source === undefined
        ? `${card(event.object)} takes ${String(event.amount)}`
        : `${card(event.source)} deals ${String(event.amount)} to ${card(event.object)}`;
    case 'lifeGained':
      return `${names.seat(event.player)} gains ${String(event.amount)} life`;
    case 'lifeLost':
      return `${names.seat(event.player)} loses ${String(event.amount)} life`;
    case 'cardDiscarded':
      return `${names.seat(event.player)} discards ${card(event.object)}`;
    case 'cardMilled':
      return `${names.seat(event.player)} mills ${card(event.object)}`;
    case 'countersAdded':
      return `${String(event.count)} ${event.counter} on ${card(event.object)}`;
    case 'countersRemoved':
      return `${String(event.count)} ${event.counter} off ${card(event.object)}`;
    case 'tokenCreated':
      return `${names.seat(event.controller)} creates ${card(event.object)}`;
    case 'died':
      return `${card(event.object)} dies`;
    case 'destroyed':
      return `${card(event.object)} is destroyed`;
    case 'sacrificed':
      return `${card(event.object)} is sacrificed`;
    case 'exiled':
      return `${card(event.object)} is exiled`;
    case 'attached':
      return `${card(event.object)} attaches to ${card(event.to)}`;
    case 'unattached':
      return `${card(event.object)} comes off`;
    case 'controlChanged':
      return `${names.seat(event.controller)} gains control of ${card(event.object)}`;
    case 'attackersDeclared':
      return `${names.seat(event.player)} attacks with ${event.attackers.map(card).join(', ')}`;
    case 'blockersDeclared':
      return `${names.seat(event.player)} blocks with ${event.blockers.map(card).join(', ')}`;
    case 'mulliganTaken':
      return `${names.seat(event.player)} takes mulligan ${String(event.taken)}`;
    case 'handKept':
      return `${names.seat(event.player)} keeps`;
    case 'zoneChanged':
      // Draws, casts, land drops and deaths have lines of their own; a card
      // going back to a hand or a library does not.
      return (event.to === 'hand' && event.from !== 'library') ||
        (event.to === 'library' && event.from !== 'hand')
        ? `${card(event.object)} goes to its owner's ${event.to}`
        : null;
    case 'playerLost':
      return `${names.seat(event.player)} loses (${event.reason})`;
    case 'gameEnded':
      return event.result.kind === 'winner'
        ? `${names.seat(event.result.player)} wins`
        : `The game is a draw (${event.result.reason})`;
    default:
      return null;
  }
}
