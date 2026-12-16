/**
 * What happened, as one line per thing a player would notice.
 *
 * The blunder annotator is shown the board a couple of turns before the
 * decision it is judging, and then this: the game's events since, in order,
 * with the bookkeeping left out. A mana ability tapping a land, a priority pass,
 * a step beginning — the engine records all of them and none of them is play a
 * reviewer needs to read, so they are dropped rather than paid for by the token.
 *
 * Objects are named from what the seat being judged was shown ({@link SeatNames}),
 * never from the whole state: a card the opponent drew is "a card", because the
 * pilot never saw it, and a review that names it is judging the pilot on
 * information it did not have.
 */
import type { CardView, GameEvent, ObjectRef, PlayerView } from '@mtg-lab/engine-client';

import { everyCard } from '../render.js';

/** What one seat has been shown each object as, by object id. */
export class SeatNames {
  readonly #names = new Map<number, string>();
  #players: readonly { readonly id: number; readonly name: string }[] = [];

  /** Learn every name in a view this seat was shown. */
  see(view: PlayerView): void {
    this.#players = view.players;
    for (const card of everyCard(view)) this.#names.set(card.object.id, label(card));
  }

  /** What an object was last seen as, or `#<id>` for one this seat never saw. */
  object(ref: ObjectRef): string {
    return this.#names.get(ref.id) ?? `#${String(ref.id)}`;
  }

  /** What a player is called. */
  player(id: number): string {
    return this.#players.find((it) => it.id === id)?.name ?? `seat ${String(id)}`;
  }
}

/** `Savannah Lions`, or `Soldier token`. */
function label(card: CardView): string {
  return card.token ? `${card.name} token` : card.name;
}

/**
 * The events as lines, for the seat `viewer`, with the bookkeeping left out.
 *
 * A turn opens with a `Turn N (Name):` line and the rest are indented under it.
 */
export function renderActions(
  events: readonly GameEvent[],
  names: SeatNames,
  viewer: number,
): string[] {
  const lines: string[] = [];
  for (const event of events) {
    if (event.kind === 'turnBegan') {
      lines.push(`Turn ${String(event.number)} (${names.player(event.active)}):`);
      continue;
    }
    const line = describe(event, names, viewer);
    if (line !== undefined) lines.push(`  ${line}`);
  }
  return lines;
}

/** One event in words, or `undefined` for bookkeeping. */
function describe(event: GameEvent, names: SeatNames, viewer: number): string | undefined {
  const who = (id: number): string => names.player(id);
  const it = (ref: ObjectRef): string => names.object(ref);
  const from = (ref: ObjectRef | null | undefined): string =>
    ref == null ? '' : ` from ${names.object(ref)}`;

  switch (event.kind) {
    case 'mulliganTaken':
      return `${who(event.player)} took mulligan ${String(event.taken)}`;
    case 'handKept':
      return `${who(event.player)} kept, ${String(event.toBottom)} to the bottom`;
    case 'cardDrawn':
      return event.player === viewer
        ? `${who(event.player)} drew ${it(event.object)}`
        : `${who(event.player)} drew a card`;
    case 'drewFromEmptyLibrary':
      return `${who(event.player)} drew from an empty library`;
    case 'landPlayed':
      return `${who(event.player)} played ${it(event.object)}`;
    case 'spellCast':
      return `${who(event.player)} cast ${it(event.object)}`;
    case 'abilityActivated':
      return `${who(event.player)} activated ${it(event.source)}`;
    case 'abilityTriggered':
      return `${it(event.source)} triggered`;
    case 'becameTarget':
      return `${it(event.source)} targets ${it(event.object)}`;
    case 'resolved':
      return `${it(event.object)} resolved`;
    case 'countered':
      return `${it(event.object)} was countered`;
    case 'fizzled':
      return `${it(event.object)} fizzled`;
    case 'attackersDeclared':
      return event.attackers.length === 0
        ? undefined
        : `${who(event.player)} attacked with ${event.attackers.map(it).join(', ')}`;
    case 'blockersDeclared':
      return event.blockers.length === 0
        ? `${who(event.player)} did not block`
        : `${who(event.player)} blocked with ${event.blockers.map(it).join(', ')}`;
    case 'becameBlocked':
      return `${it(event.object)} was blocked`;
    case 'playerDamaged':
      return `${who(event.player)} took ${String(event.amount)} damage${from(event.source)}`;
    case 'objectDamaged':
      return `${it(event.object)} took ${String(event.amount)} damage${from(event.source)}`;
    case 'lifeGained':
      return `${who(event.player)} gained ${String(event.amount)} life`;
    case 'lifeLost':
      return `${who(event.player)} lost ${String(event.amount)} life`;
    case 'cardDiscarded':
      return `${who(event.player)} discarded ${it(event.object)}`;
    case 'cardMilled':
      return `${who(event.player)} milled ${it(event.object)}`;
    case 'cardsBottomed':
      return `${who(event.player)} put ${String(event.count)} card(s) on the bottom`;
    case 'countersAdded':
      return `${it(event.object)} got ${String(event.count)} ${event.counter} counter(s)`;
    case 'countersRemoved':
      return `${it(event.object)} lost ${String(event.count)} ${event.counter} counter(s)`;
    case 'tokenCreated':
      return `${who(event.controller)} created ${it(event.object)}`;
    case 'destroyed':
      return `${it(event.object)} was destroyed`;
    case 'died':
      return `${it(event.object)} died`;
    case 'sacrificed':
      return `${it(event.object)} was sacrificed`;
    case 'exiled':
      return `${it(event.object)} was exiled`;
    case 'attached':
      return `${it(event.object)} was attached to ${it(event.to)}`;
    case 'unattached':
      return `${it(event.object)} became unattached`;
    case 'controlChanged':
      return `${who(event.controller)} gained control of ${it(event.object)}`;
    case 'playerLost':
      return `${who(event.player)} lost the game (${event.reason})`;
    case 'gameStarted':
    case 'libraryShuffled':
    case 'handDealt':
    case 'turnBegan':
    case 'stepBegan':
    case 'stepEnded':
    case 'priorityPassed':
    case 'manaPoolEmptied':
    case 'zoneChanged':
    case 'ceasedToExist':
    case 'tapped':
    case 'untapped':
    case 'manaAdded':
    case 'manaSpent':
    case 'gameEnded':
      return undefined;
  }
}
