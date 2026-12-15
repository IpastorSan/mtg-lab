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
};
