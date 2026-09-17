/**
 * Reading a deck list for the cards in it.
 *
 * `data/decks/starters/*.json` stores its list the way Arena and mage-bench
 * write one — `"4 [WAR:8] Charmed Stray"` — so the compiler only has to get the
 * count and the name back out. The set and collector number are the *printing*,
 * and a compiled card is per oracle card, so they are deliberately dropped here
 * rather than carried along to be ignored later.
 */

import { readFileSync } from 'node:fs';

/** `<count> [<SET>:<collector number>] <name>`. */
const ENTRY = /^\s*(\d+)\s+\[[^\]]*\]\s*(\S.*?)\s*$/;

/** One line of a deck list. */
export interface DeckEntry {
  readonly copies: number;
  readonly name: string;
}

/** A deck, as the compiler needs to see it. */
export interface Deck {
  readonly name: string;
  /** In printed order, one entry per line, duplicates folded by the caller. */
  readonly entries: readonly DeckEntry[];
}

/**
 * Read one deck file.
 *
 * A line that does not parse is a failure rather than a skip: a deck list with a
 * line the compiler cannot read is a deck that would quietly compile to 56
 * cards.
 *
 * @throws if the file is not a deck, or a line does not parse
 */
export function readDeck(path: string): Deck {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (parsed === null || typeof parsed !== 'object') throw new Error(`${path} is not a deck`);

  const deck = parsed as { name?: unknown; cards?: unknown };
  if (!Array.isArray(deck.cards)) throw new Error(`${path} has no \`cards\` list`);

  const entries = deck.cards.map((line) => {
    const match = ENTRY.exec(String(line));
    if (match === null) throw new Error(`${path}: cannot read deck line ${JSON.stringify(line)}`);
    return { copies: Number(match[1]), name: match[2] ?? '' };
  });

  return { name: typeof deck.name === 'string' ? deck.name : path, entries };
}

/**
 * The distinct cards of a deck with their total copies, in first-seen order.
 *
 * Distinct because a card is compiled once however many copies a deck plays;
 * with the copies kept because "how much of a deck is playable" is counted in
 * cards drawn, not in card names.
 */
export function distinctCards(deck: Deck): DeckEntry[] {
  const totals = new Map<string, number>();
  for (const entry of deck.entries) {
    totals.set(entry.name, (totals.get(entry.name) ?? 0) + entry.copies);
  }
  return [...totals].map(([name, copies]) => ({ name, copies }));
}
