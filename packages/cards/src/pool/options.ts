/**
 * What you can ask the pool for, and what it answers by default.
 *
 * Split out of `queries.ts` because the browser needs it. The query module
 * imports `node:sqlite`, so anything that touches it is server-only; a filter
 * panel still has to know that there are five colours and that they are ordered
 * WUBRG, and the alternative — a second list of them in the web app — is a
 * divergence that shows up as a filter that silently matches nothing rather than
 * as a type error. Nothing here imports anything, which is what makes it safe to
 * bundle: `@mtg-lab/cards/options`.
 */

/** Colours a card can be filtered by. `C` means "no colour identity at all". */
export const CARD_COLORS = ['W', 'U', 'B', 'R', 'G', 'C'] as const;
export type CardColor = (typeof CARD_COLORS)[number];

/**
 * Wildcard rarities, cheapest first. This is `rarity_best` — the cheapest rarity
 * the card was ever printed at on Arena — because that is the wildcard you would
 * actually spend, not the rarity of any one printing.
 */
export const CARD_RARITIES = ['basic', 'common', 'uncommon', 'rare', 'mythic'] as const;
export type CardRarity = (typeof CARD_RARITIES)[number];

/** The card types worth filtering by, in the order a filter should list them. */
export const CARD_TYPES = [
  'Creature',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
  'Land',
  'Planeswalker',
  'Battle',
  'Kindred',
] as const;
export type CardType = (typeof CARD_TYPES)[number];

export type CardSortKey = 'relevance' | 'name' | 'mana-value' | 'rarity' | 'owned';
export type SortDirection = 'asc' | 'desc';

/** Every sort, in the order a control should offer them. */
export const CARD_SORTS = ['relevance', 'name', 'mana-value', 'rarity', 'owned'] as const;

/**
 * A search box with something in it is asking for the best match; an empty one
 * has nothing to rank by, so it gets the shelf order.
 */
export function defaultSort(text: string): CardSortKey {
  return text.trim() === '' ? 'name' : 'relevance';
}

/** Owned counts read best largest-first; everything else reads smallest-first. */
export function defaultDirection(sort: CardSortKey): SortDirection {
  return sort === 'owned' ? 'desc' : 'asc';
}

/**
 * Relevance is BM25 over the search index, so it only means anything while
 * there is a term to score against. Asking for it without one gets `name`.
 */
export function effectiveSort(sort: CardSortKey, text: string): CardSortKey {
  return sort === 'relevance' && text.trim() === '' ? 'name' : sort;
}
