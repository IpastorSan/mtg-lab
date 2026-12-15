/**
 * Built decks on disk: `data/decks/built/<slug>.json`, one deck per file,
 * two-space JSON with a trailing newline like everything else under `data/`,
 * so a deck the builder rewrites diffs as the cards that changed.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from '@mtg-lab/engine-client';

import { createDeck, slugify, type Deck, type DeckEntry } from './deck.js';

/** Where built decks live, relative to the repository root. */
export const BUILT_DIR = 'data/decks/built';

export interface StoreOptions {
  /** The repository root. Defaults to `MTG_LAB_DECKS_ROOT`, then the one this package is in. */
  readonly root?: string;
}

/**
 * The root decks are stored under: the one given, else `MTG_LAB_DECKS_ROOT` —
 * which moves every front end's decks at once, so a scripted run can write
 * somewhere it throws away — else this checkout.
 */
export function rootOf(options: StoreOptions = {}): string {
  const fromEnv = process.env['MTG_LAB_DECKS_ROOT'];
  return options.root ?? (fromEnv === undefined || fromEnv === '' ? repoRoot() : fromEnv);
}

export interface SaveOptions extends StoreOptions {
  /** Stamped as `updatedAt`. Defaults to the current time. */
  readonly now?: Date;
}

/** A slug is a file name, so it is kept to one that cannot leave the directory. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Whether a string is a slug a deck could be stored under — safe to use as a file name. */
export function isDeckSlug(slug: string): boolean {
  return SLUG.test(slug);
}

function deckPath(slug: string, root: string, extension = 'json'): string {
  if (!isDeckSlug(slug)) throw new Error(`${JSON.stringify(slug)} is not a deck slug`);
  return join(root, BUILT_DIR, `${slug}.${extension}`);
}

/**
 * The file a deck is stored in, absolute.
 *
 * @throws if the slug is not a plain file name
 */
export function deckFile(slug: string, options: StoreOptions = {}): string {
  return deckPath(slug, rootOf(options));
}

/** Write a deck under its slug, stamping `updatedAt`, and return what was written. */
export function saveDeck(deck: Deck, options: SaveOptions = {}): Deck {
  const path = deckPath(deck.slug, rootOf(options));
  const saved: Deck = { ...deck, updatedAt: (options.now ?? new Date()).toISOString() };
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(saved, null, 2)}\n`);
  return saved;
}

/**
 * Write a deck's Arena import text (`toArenaText`) beside its JSON, as `<slug>.txt`, and
 * return the file's absolute path. Only the `.json` is the deck: the text is
 * an export, rewritten whenever the deck is exported again.
 */
export function saveArenaText(deck: Deck, text: string, options: StoreOptions = {}): string {
  const path = deckPath(deck.slug, rootOf(options), 'txt');
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
  return path;
}

/**
 * Read one saved deck.
 *
 * @throws if there is no deck under that slug, or the file is not a deck
 */
export function loadDeck(slug: string, options: StoreOptions = {}): Deck {
  const path = deckPath(slug, rootOf(options));
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isDeck(parsed)) throw new Error(`${path} is not a deck`);
  return parsed;
}

/**
 * Delete one saved deck. Renaming is a save under the new slug followed by
 * this, since the slug is the file name.
 *
 * @throws if there is no deck under that slug
 */
export function deleteDeck(slug: string, options: StoreOptions = {}): void {
  rmSync(deckPath(slug, rootOf(options)));
}

/**
 * `name` if no saved deck has its slug yet, otherwise `name 2`, `name 3` … —
 * the first that is free, so a new or copied deck never overwrites another.
 *
 * @throws if the name has nothing a slug can be made of
 */
export function unusedName(name: string, options: StoreOptions = {}): string {
  const root = rootOf(options);
  for (let n = 1; ; n += 1) {
    const candidate = n === 1 ? name : `${name} ${String(n)}`;
    if (!existsSync(deckPath(slugify(candidate), root))) return candidate;
  }
}

/**
 * Save a copy of a deck — its cards, strategy and notes — as a new deck under
 * the first free form of `name`, and return the copy.
 */
export function copyDeck(deck: Deck, name: string, options: SaveOptions = {}): Deck {
  const fresh = createDeck(unusedName(name, options), {
    strategy: deck.strategy,
    notes: deck.notes,
    ...(options.now === undefined ? {} : { now: options.now }),
  });
  return saveDeck({ ...fresh, main: deck.main, sideboard: deck.sideboard }, options);
}

/**
 * Rename a saved deck. A name that slugs the same rewrites the file in place;
 * any other moves it to the first free form of the new name's slug and
 * deletes the old file, so a rename never overwrites another deck.
 */
export function renameDeck(deck: Deck, name: string, options: SaveOptions = {}): Deck {
  if (slugify(name) === deck.slug) return saveDeck({ ...deck, name }, options);
  const free = unusedName(name, options);
  const saved = saveDeck({ ...deck, name: free, slug: slugify(free) }, options);
  deleteDeck(deck.slug, options);
  return saved;
}

/** The slug of every saved deck, sorted, without reading the decks. */
export function listDeckSlugs(options: StoreOptions = {}): string[] {
  let files: string[];
  try {
    files = readdirSync(join(rootOf(options), BUILT_DIR));
  } catch {
    return [];
  }
  return files
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''))
    .sort();
}

/** Every saved deck, by slug. */
export function listDecks(options: StoreOptions = {}): Deck[] {
  const root = rootOf(options);
  return listDeckSlugs({ root }).map((slug) => loadDeck(slug, { root }));
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isEntry(value: unknown): value is DeckEntry {
  if (!isObject(value)) return false;
  const { oracleId, name, count, printing } = value;
  return (
    (oracleId === null || typeof oracleId === 'string') &&
    typeof name === 'string' &&
    typeof count === 'number' &&
    Number.isInteger(count) &&
    count > 0 &&
    (printing === undefined ||
      (isObject(printing) &&
        typeof printing['set'] === 'string' &&
        typeof printing['collectorNumber'] === 'string'))
  );
}

/** Whether a parsed file has the shape of a deck. */
export function isDeck(value: unknown): value is Deck {
  if (!isObject(value)) return false;
  const strings = ['name', 'slug', 'strategy', 'notes', 'createdAt', 'updatedAt'] as const;
  return (
    strings.every((key) => typeof value[key] === 'string') &&
    value['format'] === 'standard' &&
    Array.isArray(value['main']) &&
    value['main'].every(isEntry) &&
    Array.isArray(value['sideboard']) &&
    value['sideboard'].every(isEntry)
  );
}
