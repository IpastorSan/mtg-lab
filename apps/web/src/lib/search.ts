import 'server-only';

/**
 * What the catalogue grid shows for its URL: a listing when the search box is
 * empty, the hybrid search when it is not.
 *
 * A listing is SQL all the way down — filtered, sorted and paged by the pool.
 * A search cannot be: reciprocal-rank fusion happens in JavaScript over two
 * lists of at most `LIST_DEPTH` each, so the most it can ever return is both
 * lists, and the catalogue asks for exactly that and pages through it here.
 * Sorting a search by anything but its own order sorts those hits — "the best
 * matches, by name" — rather than every card the words touched.
 */

import type { CardSummary } from '@mtg-lab/cards';
import { CARD_RARITIES, type CardSortKey } from '@mtg-lab/cards/options';
import { LIST_DEPTH, type SearchHit, type SearchMode } from '@mtg-lab/cards/search';

import { PAGE_SIZE, toCardFilter, toSearchFilter, type CatalogueParams } from './catalogue-params';
import { queryCards, searchPool } from './pool';

/** Where a hit's place came from: what the learning-aid toggle shows. */
export type HitRanks = Pick<SearchHit, 'score' | 'ftsRank' | 'vecRank'>;

export interface CatalogueResults {
  readonly cards: readonly CardSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  /** Which retrievers answered a search; `null` for a listing. */
  readonly mode: Exclude<SearchMode, 'filter'> | null;
  /** Every hit's ranks by oracle id, the pages not shown included; empty for a listing. */
  readonly ranks: ReadonlyMap<string, HitRanks>;
}

/** Both retrievers' lists, whole: everything fusion can rank. */
const SEARCH_DEPTH = 2 * LIST_DEPTH;

export async function catalogueResults(
  params: CatalogueParams,
  simulatable: readonly string[],
): Promise<CatalogueResults> {
  if (params.text === '') {
    const listing = queryCards({
      filter: toCardFilter(params, simulatable),
      sort: params.sort,
      direction: params.direction,
      page: params.page,
      pageSize: PAGE_SIZE,
    });
    return { ...listing, mode: null, ranks: new Map() };
  }

  const result = await searchPool({
    query: params.text,
    filter: toSearchFilter(params, simulatable),
    limit: SEARCH_DEPTH,
  });
  const hits = sortHits(result.hits, params.sort);
  if (params.direction === 'desc') hits.reverse();

  const start = (params.page - 1) * PAGE_SIZE;
  return {
    cards: hits.slice(start, start + PAGE_SIZE).map((hit) => hit.card),
    total: hits.length,
    page: params.page,
    pageCount: Math.ceil(hits.length / PAGE_SIZE),
    mode: result.mode === 'filter' ? null : result.mode,
    ranks: new Map(
      hits.map(({ card, score, ftsRank, vecRank }) => [
        card.oracleId,
        {
          score,
          ...(ftsRank === undefined ? {} : { ftsRank }),
          ...(vecRank === undefined ? {} : { vecRank }),
        },
      ]),
    ),
  };
}

/** Ascending, by the key the toolbar asks for; `relevance` is the search's own order. */
function sortHits(hits: readonly SearchHit[], sort: CardSortKey): SearchHit[] {
  const byName = (a: SearchHit, b: SearchHit) => a.card.name.localeCompare(b.card.name);
  const by = (key: (hit: SearchHit) => number) => (a: SearchHit, b: SearchHit) =>
    key(a) - key(b) || byName(a, b);

  switch (sort) {
    case 'relevance':
      return [...hits];
    case 'name':
      return hits.toSorted(byName);
    case 'mana-value':
      return hits.toSorted(by((hit) => hit.card.manaValue));
    case 'rarity':
      return hits.toSorted(
        by((hit) => CARD_RARITIES.indexOf(hit.card.rarityBest as (typeof CARD_RARITIES)[number])),
      );
    case 'owned':
      return hits.toSorted(by((hit) => hit.owned));
  }
}
