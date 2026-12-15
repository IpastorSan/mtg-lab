/**
 * The deck every deck-builder tool and the arena share, and the pure helpers
 * that edit and measure it.
 *
 * A deck is keyed by *oracle* card, not by printing: four Shocks are four
 * Shocks whatever set they came from, and Standard legality is a property of
 * the oracle card. The printing rides along only so an export can name one.
 *
 * Every helper returns a new deck and never touches the clock: `updatedAt` is
 * the store's to set when it writes, so the same edits give the same value.
 */
import { CARD_COLORS, type CardColor } from '@mtg-lab/cards/options';

import {
  frontFaceName,
  foldName,
  type CardFacts,
  type CardPool,
  type FactsPrinting,
} from './pool.js';

/** One Arena printing: `(SET) 123` in Arena text, `[SET:123]` in a list. */
export type Printing = FactsPrinting;

/** One line of a deck: a card and how many copies of it. */
export interface DeckEntry {
  /**
   * The card's oracle id, or `null` when the pool does not know the name. The
   * pool is Standard-only, so that is what a rotated or Universes Beyond card
   * looks like on import; it stays in the deck so validation can name it rather
   * than the import quietly dropping it.
   */
  readonly oracleId: string | null;
  readonly name: string;
  readonly count: number;
  readonly printing?: Printing;
}

export interface Deck {
  readonly name: string;
  readonly slug: string;
  readonly format: 'standard';
  readonly strategy: string;
  readonly notes: string;
  readonly main: readonly DeckEntry[];
  readonly sideboard: readonly DeckEntry[];
  /** ISO 8601. */
  readonly createdAt: string;
  /** ISO 8601. */
  readonly updatedAt: string;
}

/** Which half of a deck an edit is about. */
export type Zone = 'main' | 'sideboard';

/** What an edit needs to know about a card: who it is, and a printing if any. */
export type CardRef = Omit<DeckEntry, 'count'>;

/** `Cat Attack!` → `cat-attack`: the file name a deck is stored under. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export interface NewDeckOptions {
  readonly strategy?: string;
  readonly notes?: string;
  /** Defaults to the current time. */
  readonly now?: Date;
}

/** An empty Standard deck. */
export function createDeck(name: string, options: NewDeckOptions = {}): Deck {
  const at = (options.now ?? new Date()).toISOString();
  return {
    name,
    slug: slugify(name),
    format: 'standard',
    strategy: options.strategy ?? '',
    notes: options.notes ?? '',
    main: [],
    sideboard: [],
    createdAt: at,
    updatedAt: at,
  };
}

/**
 * Whether an entry is this card: by oracle id when both have one, by folded
 * name otherwise, so an unresolved card can still be edited.
 */
export function isSameCard(entry: CardRef, card: CardRef): boolean {
  if (entry.oracleId !== null && card.oracleId !== null) return entry.oracleId === card.oracleId;
  return foldName(entry.name) === foldName(card.name);
}

/**
 * Set a card's copies in one zone. 0 removes it; a card not yet in the deck is
 * appended, and one already there keeps its place and its printing.
 *
 * @throws RangeError if the count is not a whole number ≥ 0
 */
export function setCount(deck: Deck, card: CardRef, count: number, zone: Zone = 'main'): Deck {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`a card count must be a whole number ≥ 0, not ${String(count)}`);
  }
  const entries = deck[zone];
  const index = entries.findIndex((entry) => isSameCard(entry, card));
  if (index === -1 && count === 0) return deck;
  let next: DeckEntry[];
  if (index === -1) {
    next = [...entries, toEntry(card, count)];
  } else if (count === 0) {
    next = entries.filter((_, at) => at !== index);
  } else {
    next = entries.map((entry, at) => (at === index ? { ...entry, count } : entry));
  }
  return { ...deck, [zone]: next };
}

function toEntry(card: CardRef, count: number): DeckEntry {
  return {
    oracleId: card.oracleId,
    name: card.name,
    count,
    ...(card.printing === undefined ? {} : { printing: card.printing }),
  };
}

/** How many copies of a card a zone holds. */
export function countOf(deck: Deck, card: CardRef, zone: Zone = 'main'): number {
  return deck[zone].find((entry) => isSameCard(entry, card))?.count ?? 0;
}

/** Add copies of a card. */
export function addCard(deck: Deck, card: CardRef, count = 1, zone: Zone = 'main'): Deck {
  return setCount(deck, card, countOf(deck, card, zone) + count, zone);
}

/** Take copies of a card out; taking more than there are removes it. */
export function removeCard(deck: Deck, card: CardRef, count = 1, zone: Zone = 'main'): Deck {
  return setCount(deck, card, Math.max(0, countOf(deck, card, zone) - count), zone);
}

/** Cards in a zone, copies counted. */
export function totalCards(deck: Deck, zone: Zone = 'main'): number {
  return deck[zone].reduce((total, entry) => total + entry.count, 0);
}

/** The pool's facts for each main-deck entry it knows, with the entry's copies. */
function known(deck: Deck, pool: CardPool): { card: CardFacts; count: number }[] {
  return deck.main.flatMap((entry) => {
    const card = cardOf(entry, pool);
    return card === undefined ? [] : [{ card, count: entry.count }];
  });
}

/** The pool's facts for a deck entry, or `undefined` when the pool does not know it. */
export function cardOf(entry: DeckEntry, pool: CardPool): CardFacts | undefined {
  return entry.oracleId === null ? undefined : pool.byId(entry.oracleId);
}

/**
 * Whether a card is a land, judged by its front face: a modal spell with a land
 * on the back is cast far more than it is played, so it counts as a spell.
 */
export function isLand(card: CardFacts): boolean {
  return /\bLand\b/.test(frontFaceName(card.typeLine));
}

/** The three sections a decklist is printed in, in the order it is printed. */
export type CardGroup = 'creatures' | 'spells' | 'lands';

/**
 * Which section of a decklist a card is printed in, judged by its front face
 * like {@link isLand}: lands, then creatures, and everything else a spell.
 */
export function cardGroup(card: CardFacts): CardGroup {
  if (isLand(card)) return 'lands';
  return /\bCreature\b/.test(frontFaceName(card.typeLine)) ? 'creatures' : 'spells';
}

/** The highest mana value {@link curve} gives a bucket of its own. */
export const CURVE_TOP = 7;

/**
 * Non-land main-deck cards by mana value: index `n` holds the copies costing
 * `n`, and the last index holds everything at `top` ({@link CURVE_TOP} unless
 * given) or more. Cards the pool does not know are left out.
 */
export function curve(deck: Deck, pool: CardPool, top = CURVE_TOP): number[] {
  const buckets = new Array<number>(top + 1).fill(0);
  for (const { card, count } of known(deck, pool)) {
    if (isLand(card)) continue;
    const at = Math.min(top, Math.max(0, Math.floor(card.manaValue)));
    buckets[at] = (buckets[at] ?? 0) + count;
  }
  return buckets;
}

/**
 * The mean mana value of the main deck's non-land cards, copies counted, or 0
 * when it has none. Cards the pool does not know are left out, as in {@link curve}.
 */
export function averageManaValue(deck: Deck, pool: CardPool): number {
  let spells = 0;
  let total = 0;
  for (const { card, count } of known(deck, pool)) {
    if (isLand(card)) continue;
    spells += count;
    total += card.manaValue * count;
  }
  return spells === 0 ? 0 : total / spells;
}

/** Whether a card is a basic land, by its front face's supertype. */
export function isBasicLand(card: CardFacts): boolean {
  return /\bBasic\b/.test(frontFaceName(card.typeLine)) && isLand(card);
}

/** A colour a mana symbol can be: every filter colour but colourless. */
export type Color = Exclude<CardColor, 'C'>;

/** The five colours, in WUBRG order. */
export const COLORS = CARD_COLORS.filter((color): color is Color => color !== 'C');

/**
 * Coloured mana symbols across the main deck's costs, copies counted: what the
 * lands have to be able to pay. A hybrid `{W/U}` counts for both colours and a
 * Phyrexian `{W/P}` for its colour; every face's cost is counted, since an
 * adventure or a split card can be cast either way.
 */
export function colorPips(deck: Deck, pool: CardPool): Record<Color, number> {
  const pips: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const { card, count } of known(deck, pool)) {
    for (const [, symbol = ''] of card.manaCost.matchAll(/\{([^}]+)\}/g)) {
      for (const part of symbol.split('/')) {
        if ((COLORS as readonly string[]).includes(part)) pips[part as Color] += count;
      }
    }
  }
  return pips;
}

/** The colours a deck is in: those its costs have a pip of, WUBRG order. */
export function deckColors(deck: Deck, pool: CardPool): Color[] {
  const pips = colorPips(deck, pool);
  return COLORS.filter((color) => pips[color] > 0);
}

/** Lands in the main deck, copies counted. */
export function landCount(deck: Deck, pool: CardPool): number {
  return known(deck, pool).reduce(
    (total, { card, count }) => total + (isLand(card) ? count : 0),
    0,
  );
}

/** Which colour each basic land type taps for, whatever its text says. */
export const BASIC_TYPES: Readonly<Record<string, Color>> = {
  Plains: 'W',
  Island: 'U',
  Swamp: 'B',
  Mountain: 'R',
  Forest: 'G',
};

/** The colours one land can make: its basic types, and every `Add …` clause in its text. */
function landColors(card: CardFacts): Set<Color> {
  const made = new Set<Color>();
  for (const word of frontFaceName(card.typeLine).split(/\s+/)) {
    const color = BASIC_TYPES[word];
    if (color !== undefined) made.add(color);
  }
  for (const [clause] of card.oracleText.matchAll(/\badd\b[^.\n]*/gi)) {
    if (/\bany (?:one )?colou?r|combination of colou?rs/i.test(clause)) return new Set(COLORS);
    for (const [, symbol = ''] of clause.matchAll(/\{([WUBRG])\}/g)) made.add(symbol as Color);
  }
  return made;
}

/**
 * Lands that can make each colour, copies counted: what {@link colorPips} is
 * read against. A dual counts once for each of its colours, and a land that
 * makes "any color" counts for all five, so the five numbers can sum to more
 * than the land count. Basic land types count even with the reminder text
 * gone, since the type is what makes the mana.
 */
export function colorSources(deck: Deck, pool: CardPool): Record<Color, number> {
  const sources: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  for (const { card, count } of known(deck, pool)) {
    if (!isLand(card)) continue;
    for (const color of landColors(card)) sources[color] += count;
  }
  return sources;
}
