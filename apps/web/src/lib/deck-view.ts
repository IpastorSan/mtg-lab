/**
 * The deck as the page draws it: what `lib/decks.ts` works out on the server,
 * in a shape a client component can hold, plus the one edit the browser makes
 * on its own — a count moving before the server has said so.
 *
 * Nothing here imports the deck builder. Its model pulls in `node:sqlite`
 * through the pool, so the browser gets the answers (curve, pips, violations,
 * the Arena text) already computed, and only ever guesses a count.
 */

/** The colours a mana symbol can be, in WUBRG order. Mirrors the deck builder's. */
export const DECK_COLORS = ['W', 'U', 'B', 'R', 'G'] as const;
export type DeckColor = (typeof DECK_COLORS)[number];

/** The three sections a decklist is printed in, in the order it is printed. */
export const DECK_GROUPS = [
  { value: 'creatures', label: 'Creatures' },
  { value: 'spells', label: 'Spells' },
  { value: 'lands', label: 'Lands' },
] as const;
export type DeckGroup = (typeof DECK_GROUPS)[number]['value'];

/** What a line needs to be drawn, and all an optimistic add has to know. */
export interface DeckCard {
  readonly oracleId: string;
  readonly name: string;
  readonly manaCost: string;
  readonly group: DeckGroup;
}

export interface DeckLine {
  /** The oracle id, or `null` for a card the pool does not know. */
  readonly oracleId: string | null;
  readonly name: string;
  readonly manaCost: string;
  readonly group: DeckGroup;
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
  /** Where the file is, relative to the repository root. */
  readonly path: string;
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

export const DECK_SIZE = 60;

/**
 * The deck as it will be once an edit lands: the line's count moved, the line
 * added or dropped, and the total with it. Curve, pips and validation stay as
 * they were until the server answers — they are the deck builder's to compute,
 * and a guess at them would be a second implementation of its rules.
 */
export function applyCountChange(view: DeckView, card: DeckCard, delta: number): DeckView {
  const at = view.lines.findIndex((line) => line.oracleId === card.oracleId);
  const before = at === -1 ? 0 : (view.lines[at]?.count ?? 0);
  const count = Math.max(0, before + delta);
  const lines =
    at === -1
      ? count === 0
        ? view.lines
        : [...view.lines, { ...card, count, problems: [] }]
      : count === 0
        ? view.lines.filter((_, index) => index !== at)
        : view.lines.map((line, index) => (index === at ? { ...line, count } : line));
  return { ...view, lines, total: view.total + count - before };
}

/** A deck that does not exist yet: what the panel shows while the first add is in flight. */
export function emptyView(name: string): DeckView {
  return {
    id: '',
    name,
    slug: '',
    readOnly: false,
    path: '',
    lines: [],
    total: 0,
    lands: 0,
    curve: [0, 0, 0, 0, 0, 0, 0],
    pips: { W: 0, U: 0, B: 0, R: 0, G: 0 },
    sources: { W: 0, U: 0, B: 0, R: 0, G: 0 },
    legal: false,
    deckProblems: [],
    arenaText: '',
  };
}
