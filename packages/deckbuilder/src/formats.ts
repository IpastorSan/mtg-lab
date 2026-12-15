/**
 * A deck in and out of the two list forms it travels in.
 *
 * - **Arena text**, what MTG Arena's Import/Export buttons speak:
 *   `Deck` / `Sideboard` headers and `4 Card Name (SET) 123` lines.
 * - **The list form** of `data/decks/starters/*.json`, mage-bench's
 *   `"4 [SET:123] Name"`, which the arena and the compiler already read
 *   through `@mtg-lab/cards/decks`. It is read back through that same parser
 *   rather than a second one, so a list this module writes is by construction
 *   one the arena can load.
 *
 * Importing never drops a card it cannot resolve: the entry stays, with a
 * `null` oracle id, for validation to name. Only a line that is not a decklist
 * line at all is an error.
 */
import { readFileSync } from 'node:fs';

import { distinctCards, readDeck } from '@mtg-lab/cards/decks';

import {
  addCard,
  createDeck,
  slugify,
  type CardRef,
  type Deck,
  type DeckEntry,
  type Printing,
  type Zone,
} from './deck.js';
import { frontFaceName, type CardPool } from './pool.js';

/** How an imported deck is named and dated, when the text does not say. */
export interface ImportOptions {
  readonly name?: string;
  readonly strategy?: string;
  /** Defaults to the current time. */
  readonly now?: Date;
}

/**
 * Arena names a multi-faced card by its front face — `Fable of the
 * Mirror-Breaker`, not both faces joined — and resolves it the same way on
 * import.
 */
function arenaLine(entry: DeckEntry): string {
  const printing =
    entry.printing === undefined
      ? ''
      : ` (${entry.printing.set}) ${entry.printing.collectorNumber}`;
  return `${String(entry.count)} ${frontFaceName(entry.name)}${printing}`;
}

/** The deck as Arena's importer reads it. The sideboard section only when there is one. */
export function toArenaText(deck: Deck): string {
  const lines = ['Deck', ...deck.main.map(arenaLine)];
  if (deck.sideboard.length > 0) lines.push('', 'Sideboard', ...deck.sideboard.map(arenaLine));
  return `${lines.join('\n')}\n`;
}

/** `4 Name`, `4x Name`, `4 Name (SET) 123`. */
const ARENA_LINE = /^(\d+)x?\s+(.+?)(?:\s+\(([A-Za-z0-9_]+)\)\s+(\S+))?$/;

/** Section headers Arena writes, and where their cards go. */
const SECTIONS: Readonly<Record<string, Zone | 'about'>> = {
  about: 'about',
  deck: 'main',
  commander: 'main',
  sideboard: 'sideboard',
  companion: 'sideboard',
};

/**
 * The card an imported line names, resolved where the pool can, with the
 * printing the line gave — or, when `usePrimary`, the card's primary one.
 */
function resolve(
  pool: CardPool,
  name: string,
  printing: Printing | undefined,
  usePrimary = false,
): CardRef {
  const card = pool.byName(name);
  const chosen = printing ?? (usePrimary ? card?.printings[0] : undefined);
  return {
    oracleId: card?.oracleId ?? null,
    name: card?.name ?? name,
    ...(chosen === undefined ? {} : { printing: chosen }),
  };
}

/**
 * Read Arena import text.
 *
 * Without headers, Arena's older form separates the sideboard from the main
 * deck with a blank line, so a blank line after main-deck cards means the same
 * as a `Sideboard` header — unless a `Deck` header has been seen, in which case
 * blank lines are only spacing. The same card on two lines is one entry, and
 * the first printing named wins.
 *
 * @throws on a line that is neither a header, `Name …` under `About`, nor a card
 */
export function fromArenaText(text: string, pool: CardPool, options: ImportOptions = {}): Deck {
  let name = options.name;
  let deck = createDeck('Imported deck', options);
  let zone: Zone | 'about' = 'main';
  let headed = false;

  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (line === '') {
      // `About` ends at its blank line; a headerless main deck ends at its first.
      if (zone === 'about') zone = 'main';
      else if (!headed && zone === 'main' && deck.main.length > 0) zone = 'sideboard';
      continue;
    }
    const section = SECTIONS[line.toLowerCase()];
    if (section !== undefined) {
      zone = section;
      headed ||= section === 'main';
      continue;
    }
    if (zone === 'about') {
      const named = /^name\s+(.+)$/i.exec(line)?.[1];
      if (named !== undefined) {
        name ??= named;
        continue;
      }
      zone = 'main';
    }
    const [, count, cardName, set, collectorNumber] = ARENA_LINE.exec(line) ?? [];
    if (count === undefined || cardName === undefined) {
      throw new Error(`line ${String(index + 1)}: cannot read ${JSON.stringify(raw)} as a card`);
    }
    const printing =
      set === undefined || collectorNumber === undefined ? undefined : { set, collectorNumber };
    deck = addCard(deck, resolve(pool, cardName, printing), Number(count), zone);
  }

  // The name may come after cards, under a trailing `About`, so it is set last.
  return name === undefined ? deck : { ...deck, name, slug: slugify(name) };
}

/** A deck in the starter decks' file shape. */
export interface ListJson {
  readonly name: string;
  readonly strategy: string;
  /** The main deck, `"4 [SET:123] Name"`. */
  readonly cards: readonly string[];
}

/**
 * The main deck in the list form the arena loads. The sideboard is not part of
 * that form — a benchmark plays the sixty — so it stays out.
 *
 * An entry without a printing gets the pool's primary one; a card the pool does
 * not know and that never had one is written `[]`, which the shared parser
 * still reads.
 */
export function toListJson(deck: Deck, pool: CardPool): ListJson {
  return {
    name: deck.name,
    strategy: deck.strategy,
    cards: deck.main.map((entry) => {
      const printing =
        entry.printing ??
        (entry.oracleId === null ? undefined : pool.byId(entry.oracleId)?.printings[0]);
      const at = printing === undefined ? '' : `${printing.set}:${printing.collectorNumber}`;
      return `${String(entry.count)} [${at}] ${entry.name}`;
    }),
  };
}

/**
 * Read a list-form deck file, such as `data/decks/starters/<deck>.json`.
 *
 * The shared parser keeps the count and the name and drops the printing — a
 * compiled card is per oracle card — so each card gets the pool's primary
 * printing instead of the one the file named.
 *
 * @throws if the file is not a deck or a line does not parse
 */
export function fromListJson(path: string, pool: CardPool, options: ImportOptions = {}): Deck {
  const list = readDeck(path);
  const parsed = JSON.parse(readFileSync(path, 'utf8')) as { strategy?: unknown };
  let deck = createDeck(options.name ?? list.name, {
    ...options,
    ...(typeof parsed.strategy === 'string' && options.strategy === undefined
      ? { strategy: parsed.strategy }
      : {}),
  });
  for (const { name, copies } of distinctCards(list)) {
    deck = addCard(deck, resolve(pool, name, undefined, true), copies);
  }
  return deck;
}
