/**
 * The deck as the page draws it: what `lib/decks.ts` works out on the server,
 * in a shape a client component can hold, plus the one edit the browser makes
 * on its own — a count moving before the server has said so.
 *
 * Nothing here imports the deck builder's entry point. Its model pulls in
 * `node:sqlite` through the pool, so the browser gets the answers (curve, pips,
 * violations, the Arena text, the deck size) already computed, and only ever
 * guesses a count. Type-only imports are erased, so they cost the bundle nothing.
 */

import { CARD_COLORS, type CardColor } from '@mtg-lab/cards/options';
import type { CardGroup } from '@mtg-lab/deckbuilder';

/** The colours a mana symbol can be, in WUBRG order: the filter's colours but colourless. */
export type DeckColor = Exclude<CardColor, 'C'>;
export const DECK_COLORS = CARD_COLORS.filter((color): color is DeckColor => color !== 'C');

/** The three sections a decklist is printed in, in the order it is printed. */
export const DECK_GROUPS: readonly { readonly value: CardGroup; readonly label: string }[] = [
  { value: 'creatures', label: 'Creatures' },
  { value: 'spells', label: 'Spells' },
  { value: 'lands', label: 'Lands' },
];

/** What a deck nobody named is called. */
export const UNTITLED_DECK = 'Untitled deck';

/** What a line needs to be drawn, and all an optimistic add has to know. */
export interface DeckCard {
  readonly oracleId: string;
  readonly name: string;
  readonly manaCost: string;
  /** What the loadout files the card under; 0 for a card the pool does not know. */
  readonly manaValue: number;
  readonly group: CardGroup;
}

export interface DeckLine extends Omit<DeckCard, 'oracleId'> {
  /** The oracle id, or `null` for a card the pool does not know. */
  readonly oracleId: string | null;
  readonly count: number;
  /** Validation messages about this card, errors first. */
  readonly problems: readonly string[];
}

export interface DeckView {
  /** The cookie value that opens this deck again (`built:<slug>` or `starter:<slug>`). */
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  /** Starter decks are the benchmark: they are read, never edited in place. */
  readonly readOnly: boolean;
  /** Where the file is, relative to the repository root when it is inside it. */
  readonly path: string;
  /** How many cards Standard asks for, from the validator rather than a second constant. */
  readonly size: number;
  readonly lines: readonly DeckLine[];
  readonly total: number;
  readonly lands: number;
  /** Non-land copies by mana value, 0 to 5 and then 6 and up. */
  readonly curve: readonly number[];
  readonly pips: Readonly<Record<DeckColor, number>>;
  readonly sources: Readonly<Record<DeckColor, number>>;
  readonly legal: boolean;
  /** Violations that are about the deck rather than one card. */
  readonly deckProblems: readonly { readonly message: string; readonly error: boolean }[];
  readonly arenaText: string;
  /** The deck's last `simulate_deck` run, or `null` when it has never been simulated. */
  readonly simulation: SimulationRecord | null;
}

/**
 * The last simulation the chat ran on a deck, as the loadout states it: read
 * from the games `simulate_deck` leaves in `data/decks/simulations/<slug>/`.
 */
export interface SimulationRecord {
  readonly games: number;
  readonly wins: number;
  /** Wins over all games, draws and failures counted, as the arena counts it. */
  readonly winRate: number;
  readonly opponents: number;
  readonly pilot: string;
  /** Whether it was run on the list as it stands, rather than an earlier one. */
  readonly current: boolean;
}

/** One row of the loadout: the non-land cards at one mana value, or the lands. */
export interface LoadoutRow {
  /** `0`…`5`, `6+` (six and up together, as the curve has it) or `lands`. */
  readonly key: string;
  readonly label: string;
  readonly lines: readonly DeckLine[];
  readonly count: number;
}

/** Where the curve, and so the loadout, stops counting: six and up are one row. */
export const LOADOUT_TOP = 6;

/** How many copies the lines hold between them. */
export function copiesIn(lines: readonly DeckLine[]): number {
  return lines.reduce((total, line) => total + line.count, 0);
}

/**
 * The deck as a game's inventory lays it out: one row per mana value, cheapest
 * first, then the lands. Rows with nothing in them are left out — an empty
 * shelf says nothing the curve above it has not already said — and within a
 * row the order is the deck's own.
 */
export function loadoutRows(lines: readonly DeckLine[]): LoadoutRow[] {
  // Buckets 0 … LOADOUT_TOP by mana value (the last is "and up"), then the lands.
  const buckets = Array.from({ length: LOADOUT_TOP + 2 }, (): DeckLine[] => []);
  for (const line of lines) {
    const at =
      line.group === 'lands'
        ? LOADOUT_TOP + 1
        : Math.min(LOADOUT_TOP, Math.max(0, Math.floor(line.manaValue)));
    buckets[at]?.push(line);
  }
  return buckets.flatMap((found, at) => {
    if (found.length === 0) return [];
    const key = at > LOADOUT_TOP ? 'lands' : at === LOADOUT_TOP ? `${String(at)}+` : String(at);
    const label = key === 'lands' ? 'Lands' : `${key} mana`;
    return [{ key, label, lines: found, count: copiesIn(found) }];
  });
}

/**
 * The deck as it will be once an edit lands: the line's count moved, the line
 * added or dropped, and the total with it. Curve, pips and validation stay as
 * they were until the server answers — they are the deck builder's to compute,
 * and a guess at them would be a second implementation of its rules.
 */
export function applyCountChange(view: DeckView, card: DeckCard, delta: number): DeckView {
  const before = view.lines.find((line) => line.oracleId === card.oracleId)?.count ?? 0;
  const count = Math.max(0, before + delta);
  const lines = (
    before === 0
      ? [...view.lines, { ...card, count, problems: [] }]
      : view.lines.map((line) => (line.oracleId === card.oracleId ? { ...line, count } : line))
  ).filter((line) => line.count > 0);
  return { ...view, lines, total: view.total + count - before };
}

const NO_COLORS = Object.fromEntries(DECK_COLORS.map((color) => [color, 0])) as Record<
  DeckColor,
  number
>;

/** A deck that does not exist yet: what the panel shows while the first add is in flight. */
export const EMPTY_VIEW: DeckView = {
  id: '',
  name: UNTITLED_DECK,
  slug: '',
  readOnly: false,
  path: '',
  size: 60,
  lines: [],
  total: 0,
  lands: 0,
  curve: [0, 0, 0, 0, 0, 0, 0],
  pips: NO_COLORS,
  sources: NO_COLORS,
  legal: false,
  deckProblems: [],
  arenaText: '',
  simulation: null,
};
