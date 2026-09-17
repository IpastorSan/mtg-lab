/**
 * Where the starter decks are, and which of them the Standard benchmark means.
 *
 * `data/decks/starters/` is the benchmark's corpus: fifteen decks scraped from
 * the Arena client, of which the Standard-legal ones — every card Standard-legal
 * and none from a Universes Beyond set — are what `docs/plan.md` measures the
 * engine against. Which those are is decided by `scripts/scrape-starters.ts` and
 * written into that directory's README as a table, so this module reads the
 * table rather than restating it: a second copy of the list would be right once.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot } from '@mtg-lab/engine-client';

import { slugify } from '../compile/text.js';

/** Where the starter decks live, relative to the repository root. */
export const STARTERS_DIR = 'data/decks/starters';

/** Every starter deck file, absolute, in name order. */
export function listStarterDecks(): string[] {
  return starterNames().map((name) => deckPath(name));
}

/** The Standard-legal ones of those, absolute, in name order. */
export function listStandardStarters(): string[] {
  const standard = new Set(standardDeckNames());
  return starterNames()
    .filter((name) => standard.has(name))
    .map((name) => deckPath(name));
}

/**
 * The decks the README's table calls `standard`.
 *
 * A row is `| Deck Name | Colors | Resolved | Standard-legal | Universes Beyond |
 * Benchmark tier |`, and the tier is the last cell. The name is slugged to the
 * file it came from, which is how the scraper named the files in the first
 * place.
 */
export function standardDeckNames(): string[] {
  let readme: string;
  try {
    readme = readFileSync(join(repoRoot(), STARTERS_DIR, 'README.md'), 'utf8');
  } catch {
    return [];
  }

  const names: string[] = [];
  for (const line of readme.split('\n')) {
    const cells = line.split('|').map((cell) => cell.trim());
    if (cells.length < 8 || cells[cells.length - 2] !== 'standard') continue;
    const name = cells[1] ?? '';
    if (name === '' || name === 'Deck' || name.startsWith('---')) continue;
    names.push(slugify(name));
  }
  return names;
}

function deckPath(name: string): string {
  return join(repoRoot(), STARTERS_DIR, `${name}.json`);
}

function starterNames(): string[] {
  return readdirSync(join(repoRoot(), STARTERS_DIR))
    .filter((name) => name.endsWith('.json'))
    .map((name) => name.replace(/\.json$/, ''))
    .sort();
}
