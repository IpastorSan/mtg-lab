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
import { join } from 'node:path';

import {
  BUILT_DIR,
  colorPips,
  colorSources,
  CURVE_TOP,
  curve,
  frontFaceName,
  fromListJson,
  isLand,
  isLegal,
  landCount,
  listDecks,
  loadDeck,
  totalCards,
  toArenaText,
  validateDeck,
  type CardFacts,
  type Deck,
  type StoreOptions,
} from '@mtg-lab/deckbuilder';

import type { DeckCard, DeckGroup, DeckView } from './deck-view';
import { queryDeckPool } from './pool';
import { repoFile } from './repo';

/** The cookie the open deck rides in, so the catalogue and the Decks page agree. */
export const CURRENT_DECK_COOKIE = 'mtg-lab.deck';

const STARTERS_DIR = 'data/decks/starters';
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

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
  if ((kind !== 'built' && kind !== 'starter') || slug === undefined || !SLUG.test(slug)) {
    return null;
  }
  return { kind, slug };
}

/**
 * Where built decks are written. `MTG_LAB_DECKS_ROOT` moves them — the e2e
 * suite points it at a scratch directory so a test run never writes into
 * `data/decks/built/` — and otherwise it is the repository the TUI reads.
 */
export function storeOptions(): StoreOptions {
  const root = process.env['MTG_LAB_DECKS_ROOT'];
  return root === undefined || root === '' ? {} : { root };
}

/** The deck under this id, or `null` when its file has gone. */
export function readDeck(id: DeckId): Deck | null {
  try {
    if (id.kind === 'built') return loadDeck(id.slug, storeOptions());
    return fromListJson(repoFile(`${STARTERS_DIR}/${id.slug}.json`), queryDeckPool());
  } catch {
    return null;
  }
}

/** Every built deck, by slug. */
export function builtDecks(): Deck[] {
  return listDecks(storeOptions());
}

/** Every starter deck, by file name. They are the benchmark, so they are only ever read. */
export function starterDecks(): { id: DeckId; deck: Deck }[] {
  const dir = repoFile(STARTERS_DIR);
  return readdirSync(dir)
    .filter((file) => file.endsWith('.json'))
    .sort()
    .map((file) => ({ kind: 'starter' as const, slug: file.replace(/\.json$/, '') }))
    .flatMap((id) => {
      const deck = readDeck(id);
      return deck === null ? [] : [{ id, deck }];
    });
}

function groupOf(card: CardFacts): DeckGroup {
  if (isLand(card)) return 'lands';
  return /\bCreature\b/.test(frontFaceName(card.typeLine)) ? 'creatures' : 'spells';
}

/** A card as a deck line would show it, or `null` when the pool does not know it. */
export function deckCard(oracleId: string): DeckCard | null {
  const card = queryDeckPool().byId(oracleId);
  if (card === undefined) return null;
  return { oracleId, name: card.name, manaCost: card.manaCost, group: groupOf(card) };
}

/** A count and a legality at a glance, for the Decks list. */
export function deckSummary(deck: Deck): { total: number; legal: boolean } {
  return {
    total: totalCards(deck),
    legal: isLegal(validateDeck(deck, queryDeckPool())),
  };
}

/**
 * Everything the panel draws, worked out once on the server: the lines with
 * their problems attached, the curve, pips against sources, and the export.
 */
export function deckView(deck: Deck, id: DeckId): DeckView {
  const pool = queryDeckPool();
  const violations = validateDeck(deck, pool);
  const problemsOf = (name: string): string[] =>
    violations.filter((found) => found.card === name).map((found) => found.message);

  const root = storeOptions().root;
  const path =
    id.kind === 'starter'
      ? `${STARTERS_DIR}/${id.slug}.json`
      : join(root ?? '', BUILT_DIR, `${id.slug}.json`);

  const buckets = curve(deck, pool);
  return {
    id: formatDeckId(id),
    name: deck.name,
    slug: deck.slug,
    readOnly: id.kind === 'starter',
    path,
    lines: deck.main.map((entry) => {
      const card = entry.oracleId === null ? undefined : pool.byId(entry.oracleId);
      const name = card?.name ?? entry.name;
      return {
        oracleId: entry.oracleId,
        name,
        manaCost: card?.manaCost ?? '',
        group: card === undefined ? 'spells' : groupOf(card),
        count: entry.count,
        problems: problemsOf(name),
      };
    }),
    total: totalCards(deck),
    lands: landCount(deck, pool),
    // The panel stops at 6+: a seven-drop bar of its own is a bar of zeros in
    // almost every Standard deck.
    curve: [...buckets.slice(0, 6), buckets.slice(6, CURVE_TOP + 1).reduce((a, b) => a + b, 0)],
    pips: colorPips(deck, pool),
    sources: colorSources(deck, pool),
    legal: isLegal(violations),
    deckProblems: violations
      .filter((found) => found.card === undefined)
      .map((found) => ({ message: found.message, error: found.severity === 'error' })),
    arenaText: toArenaText(deck),
  };
}
