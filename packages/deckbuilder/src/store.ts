/**
 * Built decks on disk: `data/decks/built/<slug>.json`, one deck per file,
 * two-space JSON with a trailing newline like everything else under `data/`,
 * so a deck the builder rewrites diffs as the cards that changed.
 */
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from '@mtg-lab/engine-client';

import type { Deck, DeckEntry } from './deck.js';

/** Where built decks live, relative to the repository root. */
export const BUILT_DIR = 'data/decks/built';

export interface StoreOptions {
  /** The repository root. Defaults to the one this package is in. */
  readonly root?: string;
}

export interface SaveOptions extends StoreOptions {
  /** Stamped as `updatedAt`. Defaults to the current time. */
  readonly now?: Date;
}

/** A slug is a file name, so it is kept to one that cannot leave the directory. */
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

function deckPath(slug: string, root: string): string {
  if (!SLUG.test(slug)) throw new Error(`${JSON.stringify(slug)} is not a deck slug`);
  return join(root, BUILT_DIR, `${slug}.json`);
}

/** Write a deck under its slug, stamping `updatedAt`, and return what was written. */
export function saveDeck(deck: Deck, options: SaveOptions = {}): Deck {
  const path = deckPath(deck.slug, options.root ?? repoRoot());
  const saved: Deck = { ...deck, updatedAt: (options.now ?? new Date()).toISOString() };
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(saved, null, 2)}\n`);
  return saved;
}

/**
 * Read one saved deck.
 *
 * @throws if there is no deck under that slug, or the file is not a deck
 */
export function loadDeck(slug: string, options: StoreOptions = {}): Deck {
  const path = deckPath(slug, options.root ?? repoRoot());
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isDeck(parsed)) throw new Error(`${path} is not a deck`);
  return parsed;
}

/** Every saved deck, by slug. */
export function listDecks(options: StoreOptions = {}): Deck[] {
  const root = options.root ?? repoRoot();
  let files: string[];
  try {
    files = readdirSync(join(root, BUILT_DIR));
  } catch {
    return [];
  }
  return files
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''))
    .sort()
    .map((slug) => loadDeck(slug, { root }));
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
