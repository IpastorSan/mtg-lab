import 'server-only';

/**
 * What the catalogue grid shows for its URL: a listing when the search box is
 * empty, the hybrid search when it is not.
 *
 * Both read the same pool filter (`toCardFilter`), so a sidebar control means
 * the same thing with words in the box as without. A search returns at most
 * both retrievers' lists, and the catalogue asks for all of it: in its own
 * order it is paged here, and in any other order the pool sorts and pages
 * those hits exactly as it would a listing — "the best matches, by name".
 */

import type { CardSummary } from '@mtg-lab/cards';
import { LIST_DEPTH, type SearchHit, type SearchMode } from '@mtg-lab/cards/search';

import { PAGE_SIZE, toCardFilter, type CatalogueParams } from './catalogue-params';
import { queryCards, searchPool } from './pool';

/** Where a hit's place came from: what the learning-aid toggle shows. */
export type HitRanks = Pick<SearchHit, 'score' | 'ftsRank' | 'vecRank'>;

/** The modes a search with words in it answers in. */
export type RankedMode = Exclude<SearchMode, 'filter'>;

export interface CatalogueResults {
  readonly cards: readonly CardSummary[];
  readonly total: number;
  readonly page: number;
  readonly pageCount: number;
  /** Which retrievers answered a search; `null` for a listing. */
  readonly mode: RankedMode | null;
  /** Every hit's ranks by oracle id, the pages not shown included; empty for a listing. */
  readonly ranks: ReadonlyMap<string, HitRanks>;
}

/** Both retrievers' lists, whole: everything fusion can rank. */
const SEARCH_DEPTH = 2 * LIST_DEPTH;

export async function catalogueResults(
  params: CatalogueParams,
  simulatable: readonly string[],
): Promise<CatalogueResults> {
  const filter = toCardFilter(params, simulatable);
  const paging = { page: params.page, pageSize: PAGE_SIZE };
  if (params.text === '') {
    const listing = queryCards({
      filter,
      sort: params.sort,
      direction: params.direction,
      ...paging,
    });
    return { ...listing, mode: null, ranks: new Map() };
  }

  const { mode, hits } = await searchPool({
    query: params.text,
    poolFilter: filter,
    limit: SEARCH_DEPTH,
  });
  const ranks = new Map(hits.map((hit) => [hit.card.oracleId, hit]));
  // Never `filter`: the query has words in it, which is what that mode lacks.
  const ranked = mode === 'filter' ? 'text' : mode;

  if (params.sort !== 'relevance') {
    const listing = queryCards({
      filter: { oracleIds: [...ranks.keys()] },
      sort: params.sort,
      direction: params.direction,
      ...paging,
    });
    return { ...listing, mode: ranked, ranks };
  }

  const ordered = params.direction === 'desc' ? hits.toReversed() : hits;
  const pageCount = Math.max(1, Math.ceil(hits.length / PAGE_SIZE));
  const page = Math.min(params.page, pageCount);
  const start = (page - 1) * PAGE_SIZE;
  return {
    cards: ordered.slice(start, start + PAGE_SIZE).map((hit) => hit.card),
    total: hits.length,
    page,
    pageCount,
    mode: ranked,
    ranks,
  };
}
