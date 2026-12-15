/**
 * The table at any point of a recorded game, rebuilt from its events.
 *
 * # Why from events, and not from the engine
 *
 * The engine can replay a game file — `mtg-engine replay <file>` and the
 * bridge's `replay` method — but what either gives back is the *final* state
 * hash, not the state after each decision, and the bridge has no "state after
 * step N". Driving `new_game` + `advance` ourselves would get that, but only
 * for a file recorded against the very cards on disk (`cardsHash`): a benchmark
 * from last week, or an uploaded file, would stop replaying the moment a card
 * was recompiled. The events, on the other hand, are already in every file and
 * say everything a viewer draws: every zone change names its object, and taps,
 * counters, attachments, damage and life each have an event of their own. So
 * the table is folded out of `events` here, client-side, with no engine.
 *
 * This is bookkeeping, not rules: nothing here decides what *should* happen,
 * it only writes down what the engine said did. Two things the events do not
 * carry, and the board therefore does not show: poison counters (there is no
 * event for them) and continuous effects on power and toughness — the viewer
 * prints a creature's printed stats with its counters, not its layered ones.
 *
 * # How objects are named
 *
 * Events carry `{ id, zcc }`, never a card. The engine hands ids out in order
 * and never reuses them (`GameState::add_object`): the decks' cards first, seat
 * by seat in the order the file lists them, then every token and every ability
 * put on the stack as it is created. So id `n < Σ deck sizes` is
 * `decks[seat].cards[n - offset]`, a token is named by `tokenCreated`, and an
 * ability takes the next free id when its `abilityTriggered`/`abilityActivated`
 * arrives — and if the engine ever disagrees, the id it then resolves wins.
 */
import type { GameEvent, GameFile, PlayerId } from './game-file';

export type Zone = 'battlefield' | 'hand' | 'graveyard' | 'library' | 'exile' | 'stack';
export type Step = Extract<GameEvent, { kind: 'stepBegan' }>['step'];

/** What the replay knows about one object. */
export interface ObjectState {
  readonly id: number;
  /** The card key it was dealt from; `null` for a token, whose key no event names. */
  readonly card: string | null;
  readonly owner: PlayerId;
  controller: PlayerId;
  /** `null` once it has ceased to exist. */
  zone: Zone | null;
  readonly kind: 'card' | 'token' | 'ability';
  /** For an ability, what it is an ability of; for a token, what made it. */
  readonly source: number | null;
  tapped: boolean;
  damage: number;
  counters: Record<string, number>;
  attachedTo: number | null;
  attacking: boolean;
  blocking: boolean;
}

export interface SeatState {
  life: number;
  lost: boolean;
}

export interface Board {
  turn: number;
  active: PlayerId;
  step: Step | null;
  readonly seats: SeatState[];
  readonly objects: Map<number, ObjectState>;
  /** Ordered id lists: the shared zones, then one list per seat for the private ones. */
  readonly battlefield: number[];
  readonly stack: number[];
  readonly exile: number[];
  readonly hands: number[][];
  readonly graveyards: number[][];
  readonly libraries: number[][];
  /** The id the next token or ability will take. */
  nextId: number;
  /** The last object that resolved: whatever it makes, it is the source of. */
  resolving: number | null;
}

/** The engine's default; a game file does not record its rules. */
export const STARTING_LIFE = 20;

/** The table before the first event: every card in its owner's library. */
export function emptyBoard(game: GameFile): Board {
  const objects = new Map<number, ObjectState>();
  const libraries: number[][] = [];
  let id = 0;
  game.decks.forEach((deck, seat) => {
    const library: number[] = [];
    for (const card of deck.cards) {
      objects.set(id, newObject(id, card, seat, 'library', 'card', null));
      library.push(id);
      id += 1;
    }
    libraries.push(library);
  });
  const seats = game.decks.map(() => ({ life: STARTING_LIFE, lost: false }));
  return {
    turn: 0,
    active: 0,
    step: null,
    seats,
    objects,
    battlefield: [],
    stack: [],
    exile: [],
    hands: game.decks.map(() => []),
    graveyards: game.decks.map(() => []),
    libraries,
    nextId: id,
    resolving: null,
  };
}

function newObject(
  id: number,
  card: string | null,
  owner: PlayerId,
  zone: Zone,
  kind: ObjectState['kind'],
  source: number | null,
): ObjectState {
  return {
    id,
    card,
    owner,
    controller: owner,
    zone,
    kind,
    source,
    tapped: false,
    damage: 0,
    counters: {},
    attachedTo: null,
    attacking: false,
    blocking: false,
  };
}

function zoneList(board: Board, zone: Zone, owner: PlayerId): number[] {
  switch (zone) {
    case 'battlefield':
      return board.battlefield;
    case 'stack':
      return board.stack;
    case 'exile':
      return board.exile;
    case 'hand':
      return (board.hands[owner] ??= []);
    case 'graveyard':
      return (board.graveyards[owner] ??= []);
    case 'library':
      return (board.libraries[owner] ??= []);
  }
}

function remove(list: number[], id: number): void {
  const at = list.indexOf(id);
  if (at >= 0) list.splice(at, 1);
}

/** The object behind an id, made up on the spot if the replay has not met it. */
function objectOf(board: Board, id: number): ObjectState {
  let object = board.objects.get(id);
  if (object === undefined) {
    object = newObject(id, null, board.active, 'stack', 'ability', null);
    object.zone = null;
    board.objects.set(id, object);
    board.nextId = Math.max(board.nextId, id + 1);
  }
  return object;
}

/** A new object is a new object (CR 400.7): nothing about the old one comes along. */
function moveTo(board: Board, object: ObjectState, to: Zone | null): void {
  if (object.zone !== null) remove(zoneList(board, object.zone, object.owner), object.id);
  object.zone = to;
  object.tapped = false;
  object.damage = 0;
  object.counters = {};
  object.attachedTo = null;
  object.attacking = false;
  object.blocking = false;
  if (to !== 'battlefield') object.controller = object.owner;
  if (to !== null) zoneList(board, to, object.owner).push(object.id);
}

/**
 * An ability went on the stack. The engine created its object when it began
 * putting it there, which is the next free id; it is announced once it is done.
 */
function pushAbility(board: Board, source: number, controller: PlayerId): void {
  const id = board.nextId;
  board.nextId += 1;
  const ability = newObject(
    id,
    objectOf(board, source).card,
    controller,
    'stack',
    'ability',
    source,
  );
  board.objects.set(id, ability);
  board.stack.push(id);
}

/**
 * The stack object an event names. An id the replay did not allocate is the
 * engine's word against the counter, and the engine wins: the topmost ability
 * is taken to be it, under the engine's id.
 */
function stackObject(board: Board, id: number): ObjectState {
  const known = board.objects.get(id);
  if (known !== undefined) return known;
  const top = [...board.stack].reverse().find((it) => board.objects.get(it)?.kind === 'ability');
  const ability = top === undefined ? undefined : board.objects.get(top);
  if (ability === undefined) return objectOf(board, id);
  remove(board.stack, ability.id);
  board.objects.delete(ability.id);
  const renamed = { ...ability, id };
  board.objects.set(id, renamed);
  board.stack.push(id);
  board.nextId = Math.max(board.nextId, id + 1);
  return renamed;
}

/** Write one event down. Mutates `board`. */
export function applyEvent(board: Board, event: GameEvent): void {
  switch (event.kind) {
    case 'turnBegan':
      board.turn = event.number;
      board.active = event.active;
      board.step = null;
      break;
    case 'stepBegan':
      board.step = event.step;
      board.active = event.active;
      // CR 514.2: damage wears off in the cleanup step.
      if (event.step === 'cleanup') for (const object of board.objects.values()) object.damage = 0;
      break;
    case 'stepEnded':
      if (event.step === 'endOfCombat' || event.step === 'cleanup') {
        for (const id of board.battlefield) {
          const object = objectOf(board, id);
          object.attacking = false;
          object.blocking = false;
        }
      }
      break;
    case 'zoneChanged':
      moveTo(board, objectOf(board, event.object.id), event.to);
      break;
    case 'ceasedToExist': {
      const object =
        event.from === 'stack'
          ? stackObject(board, event.object.id)
          : objectOf(board, event.object.id);
      moveTo(board, object, null);
      break;
    }
    case 'tokenCreated': {
      const id = event.object.id;
      const token = newObject(id, null, event.controller, 'battlefield', 'token', board.resolving);
      board.objects.set(id, token);
      board.battlefield.push(id);
      board.nextId = Math.max(board.nextId, id + 1);
      break;
    }
    case 'abilityTriggered':
      pushAbility(board, event.source.id, objectOf(board, event.source.id).controller);
      break;
    case 'abilityActivated':
      pushAbility(board, event.source.id, event.player);
      break;
    case 'resolved': {
      const object = stackObject(board, event.object.id);
      board.resolving = object.kind === 'ability' ? object.source : object.id;
      break;
    }
    case 'countered':
    case 'fizzled':
      stackObject(board, event.object.id);
      break;
    case 'tapped':
      objectOf(board, event.object.id).tapped = true;
      break;
    case 'untapped':
      objectOf(board, event.object.id).tapped = false;
      break;
    case 'objectDamaged':
      objectOf(board, event.object.id).damage += event.amount;
      break;
    case 'playerDamaged':
    case 'lifeLost': {
      const seat = board.seats[event.player];
      if (seat !== undefined) seat.life -= event.amount;
      break;
    }
    case 'lifeGained': {
      const seat = board.seats[event.player];
      if (seat !== undefined) seat.life += event.amount;
      break;
    }
    case 'playerLost': {
      const seat = board.seats[event.player];
      if (seat !== undefined) seat.lost = true;
      break;
    }
    case 'countersAdded':
    case 'countersRemoved': {
      const object = objectOf(board, event.object.id);
      const change = event.kind === 'countersAdded' ? event.count : -event.count;
      const count = (object.counters[event.counter] ?? 0) + change;
      if (count > 0) object.counters[event.counter] = count;
      else delete object.counters[event.counter];
      break;
    }
    case 'attached':
      objectOf(board, event.object.id).attachedTo = event.to.id;
      break;
    case 'unattached':
      objectOf(board, event.object.id).attachedTo = null;
      break;
    case 'controlChanged':
      objectOf(board, event.object.id).controller = event.controller;
      break;
    case 'attackersDeclared':
      for (const it of event.attackers) objectOf(board, it.id).attacking = true;
      break;
    case 'blockersDeclared':
      for (const it of event.blockers) objectOf(board, it.id).blocking = true;
      break;
    default:
      // Everything else — passes, mana, draws (their zone change says it),
      // the death notices beside their zone change — moves nothing on the table.
      break;
  }
}

/** The table after the first `count` events. */
export function boardAt(game: GameFile, count: number): Board {
  const board = emptyBoard(game);
  for (const event of game.events.slice(0, count)) applyEvent(board, event);
  return board;
}

/** Every object id an event mentions, in the order it mentions them. */
export function objectIdsOf(event: GameEvent): number[] {
  const ids: number[] = [];
  if ('object' in event) ids.push(event.object.id);
  if ('source' in event && event.source !== null && event.source !== undefined) {
    ids.push(event.source.id);
  }
  if ('to' in event && typeof event.to === 'object') ids.push(event.to.id);
  if ('attackers' in event) ids.push(...event.attackers.map((it) => it.id));
  if ('blockers' in event) ids.push(...event.blockers.map((it) => it.id));
  return ids;
}
