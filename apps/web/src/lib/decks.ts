import 'server-only';

/**
 * The app's door to decks: which one is open, reading it, and turning it into
 * what the panel draws.
 *
 * Every rule comes from `@mtg-lab/deckbuilder` — the TUI agent edits the same
 * files through the same functions, so a deck saved here opens there unchanged
 * and the two can never disagree about whether it is legal. This module only
 * decides *which* deck, and where the files are.
 */

import { readdirSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';

import { STARTERS_DIR } from '@mtg-lab/cards/starters';
import {
  cardGroup,
  colorPips,
  colorSources,
  curve,
  deckFile,
  DECK_SIZE,
  fromListJson,
  isDeckSlug,
  isLegal,
  landCount,
  listDecks,
  loadDeck,
  totalCards,
  toArenaText,
  validateDeck,
  type Deck,
  type StoreOptions,
} from '@mtg-lab/deckbuilder';

import { cookies } from 'next/headers';

import type { DeckCard, DeckView } from './deck-view';
import { queryDeckPool } from './pool';
import { repoFile } from './repo';

/** The cookie the open deck rides in, so the catalogue and the Decks page agree. */
export const CURRENT_DECK_COOKIE = 'mtg-lab.deck';

export interface DeckId {
  readonly kind: 'built' | 'starter';
  readonly slug: string;
}

export function formatDeckId(id: DeckId): string {
  return `${id.kind}:${id.slug}`;
}

/** `built:<slug>` or `starter:<slug>`; anything else is no deck. */
export function parseDeckId(value: string | undefined): DeckId | null {
  const [kind, slug] = value?.split(':', 2) ?? [];
  if ((kind !== 'built' && kind !== 'starter') || slug === undefined || !isDeckSlug(slug)) {
    return null;
  }
  return { kind, slug };
}

/** The repository, found the way the pool is: up from the working directory. */
export function repoRoot(): string {
  return dirname(repoFile('pnpm-workspace.yaml'));
}

/**
 * Where built decks are written. `MTG_LAB_DECKS_ROOT` moves them — the e2e
 * suite points it at a scratch directory so a test run never writes into
 * `data/decks/built/` — and otherwise it is the repository the TUI reads.
 *
 * The root is always passed, never left to the deck builder's default: that
 * default finds the repo from the package's own file, and the bundler does not
 * keep a file location for it to start from.
 */
export function storeOptions(): StoreOptions {
  const root = process.env['MTG_LAB_DECKS_ROOT'];
  return { root: root === undefined || root === '' ? repoRoot() : root };
}

const handle = globalThis as typeof globalThis & {
  __mtgLabStarters?: ReadonlyMap<string, Deck>;
};

/**
 * The starter decks by slug, resolved against the pool once per process: they
 * are the benchmark's fixed corpus, and they change only when the scraper is
 * re-run — after which the server is restarted, like after `cards build`.
 *
 * Listed here rather than through `listStarterDecks`, which finds the repo
 * from its own file's location, for the reason {@link storeOptions} gives.
 */
function starters(): ReadonlyMap<string, Deck> {
  handle.__mtgLabStarters ??= new Map(
    readdirSync(repoFile(STARTERS_DIR))
      .filter((file) => file.endsWith('.json'))
      .sort()
      .map((file) => [
        basename(file, '.json'),
        fromListJson(join(repoFile(STARTERS_DIR), file), queryDeckPool()),
      ]),
  );
  return handle.__mtgLabStarters;
}

/** The deck under this id, or `null` when its file has gone. */
export function readDeck(id: DeckId): Deck | null {
  if (id.kind === 'starter') return starters().get(id.slug) ?? null;
  try {
    return loadDeck(id.slug, storeOptions());
  } catch {
    return null;
  }
}

/** Every built deck, by slug. */
export function builtDecks(): { id: DeckId; deck: Deck }[] {
  return listDecks(storeOptions()).map((deck) => ({
    id: { kind: 'built', slug: deck.slug },
    deck,
  }));
}

/** Every starter deck, by file name. They are the benchmark, so they are only ever read. */
export function starterDecks(): { id: DeckId; deck: Deck }[] {
  return [...starters()].map(([slug, deck]) => ({ id: { kind: 'starter', slug }, deck }));
}

/** A card as a deck line would show it, or `null` when the pool does not know it. */
export function deckCard(oracleId: string): DeckCard | null {
  const card = queryDeckPool().byId(oracleId);
  if (card === undefined) return null;
  return { oracleId, name: card.name, manaCost: card.manaCost, group: cardGroup(card) };
}

/** A count and a legality at a glance, for the Decks list. */
export function deckSummary(deck: Deck): { total: number; legal: boolean } {
  return {
    total: totalCards(deck),
    legal: isLegal(validateDeck(deck, queryDeckPool())),
  };
}

/** The file a deck lives in, relative to the repository when it is inside it. */
function displayPath(id: DeckId): string {
  if (id.kind === 'starter') return `${STARTERS_DIR}/${id.slug}.json`;
  const file = deckFile(id.slug, storeOptions());
  const inside = relative(repoRoot(), file);
  return inside.startsWith('..') ? file : inside;
}

/**
 * Everything the panel draws, worked out once on the server: the lines with
 * their problems attached, the curve, pips against sources, and the export.
 */
export function deckView(deck: Deck, id: DeckId): DeckView {
  const pool = queryDeckPool();
  const violations = validateDeck(deck, pool);
  const buckets = curve(deck, pool);

  return {
    id: formatDeckId(id),
    name: deck.name,
    slug: deck.slug,
    readOnly: id.kind === 'starter',
    path: displayPath(id),
    size: DECK_SIZE,
    lines: deck.main.map((entry) => {
      const card = entry.oracleId === null ? undefined : pool.byId(entry.oracleId);
      const name = card?.name ?? entry.name;
      return {
        oracleId: entry.oracleId,
        name,
        manaCost: card?.manaCost ?? '',
        group: card === undefined ? 'spells' : cardGroup(card),
        count: entry.count,
        problems: violations.filter((found) => found.card === name).map((found) => found.message),
      };
    }),
    total: totalCards(deck),
    lands: landCount(deck, pool),
    // The panel stops at 6+: a seven-drop bar of its own is a bar of zeros in
    // almost every Standard deck.
    curve: [...buckets.slice(0, 6), buckets.slice(6).reduce((a, b) => a + b, 0)],
    pips: colorPips(deck, pool),
    sources: colorSources(deck, pool),
    legal: isLegal(violations),
    deckProblems: violations
      .filter((found) => found.card === undefined)
      .map((found) => ({ message: found.message, error: found.severity === 'error' })),
    arenaText: toArenaText(deck),
  };
}

/** The deck the `mtg-lab.deck` cookie has open, as the panel draws it, or `null` for none. */
export async function openDeckView(): Promise<DeckView | null> {
  const id = parseDeckId((await cookies()).get(CURRENT_DECK_COOKIE)?.value);
  const deck = id === null ? null : readDeck(id);
  return id === null || deck === null ? null : deckView(deck, id);
}
