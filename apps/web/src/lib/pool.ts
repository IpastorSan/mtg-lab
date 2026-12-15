import 'server-only';

/**
 * The catalogue's one door to `data/cards.sqlite`.
 *
 * Everything here runs on the server and nothing writes: the connection is
 * opened read-only, so a mistake in a page is a SQLite error rather than a
 * half-edited pool. The queries themselves live in `@mtg-lab/cards` — this
 * module only decides which file to open and keeps the handle alive between
 * requests.
 */

import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import {
  DEFAULT_DB_PATH,
  facetCounts,
  getCard,
  listCards,
  openPoolDb,
  type CardDetail,
  type CardListPage,
  type FacetCounts,
  type ListCardsOptions,
} from '@mtg-lab/cards';

import {
  openVecDb,
  searchCards,
  type SearchOptions,
  type SearchResult,
} from '@mtg-lab/cards/search';
import { openPool, type CardPool } from '@mtg-lab/deckbuilder';

import { repoFile } from './repo';

function poolPath(): string {
  const override = process.env['MTG_LAB_POOL_DB'];
  if (override !== undefined && override !== '') return resolve(override);
  try {
    return repoFile(DEFAULT_DB_PATH);
  } catch {
    throw new Error(
      `no ${DEFAULT_DB_PATH} above ${process.cwd()} — run \`pnpm cards build\`, ` +
        'or point MTG_LAB_POOL_DB at one',
    );
  }
}

/**
 * One connection per process, kept on `globalThis` because `next dev` re-
 * evaluates modules on every edit and a fresh handle per edit would leak them.
 */
const handle = globalThis as typeof globalThis & {
  __mtgLabPool?: DatabaseSync;
  __mtgLabSearchPool?: DatabaseSync;
  __mtgLabSearches?: Map<string, Promise<SearchResult>>;
  __mtgLabFacets?: FacetCounts;
  __mtgLabDeckPool?: CardPool;
};

function db(): DatabaseSync {
  handle.__mtgLabPool ??= openPoolDb(poolPath(), { readOnly: true });
  return handle.__mtgLabPool;
}

/**
 * The same file with sqlite-vec loaded, for search alone. A second handle
 * rather than the first one opened differently: the extension is native code,
 * and if it will not load, the search box should say so while the grid, the
 * drawer and the deck panel go on working.
 */
function searchDb(): DatabaseSync {
  handle.__mtgLabSearchPool ??= openVecDb(poolPath(), { readOnly: true });
  return handle.__mtgLabSearchPool;
}

/** How many recent searches are kept. A handful: paging and opening cards revisit the last one. */
const SEARCHES_KEPT = 16;

/**
 * Hybrid search — the filter, then BM25 and kNN fused by rank. On a pool with
 * no vectors yet it answers on words alone and its `mode` says `text`.
 *
 * Recent answers are kept, by query and filter: turning a page, opening a card
 * or toggling the ranks re-renders the page with the same search, and each
 * would otherwise embed the query and scan the vectors again for hits it
 * already has. The pool cannot change under them for the reason the facets
 * cannot. A search that fails is forgotten, so a reload tries again.
 */
export function searchPool(options: SearchOptions): Promise<SearchResult> {
  const searches = (handle.__mtgLabSearches ??= new Map<string, Promise<SearchResult>>());
  const key = JSON.stringify([options.query, options.filter, options.poolFilter, options.limit]);

  let search = searches.get(key);
  if (search === undefined) {
    search = searchCards(searchDb(), options);
    void search.catch(() => searches.delete(key));
    if (searches.size >= SEARCHES_KEPT) searches.delete(searches.keys().next().value ?? '');
  } else {
    searches.delete(key); // re-inserted below, as the most recent
  }
  searches.set(key, search);
  return search;
}

/** One page of the catalogue grid. */
export function queryCards(options: ListCardsOptions): CardListPage {
  return listCards(db(), options);
}

/** One card for the detail drawer, or `null` when the id is not in the pool. */
export function queryCard(oracleId: string): CardDetail | null {
  return getCard(db(), oracleId);
}

/**
 * The counts the filter panel labels its controls with.
 *
 * Cached for the life of the process, next to the connection: they are counts of
 * the whole pool, and the pool is a file that only changes when `cards build`
 * rewrites it — at which point the server is restarted anyway.
 */
export function queryFacets(): FacetCounts {
  handle.__mtgLabFacets ??= facetCounts(db());
  return handle.__mtgLabFacets;
}

/**
 * The pool as the deck builder reads it: every card's facts, in memory, so a
 * deck of sixty is resolved, measured and validated with map lookups. Kept for
 * the life of the process for the same reason the facets are.
 */
export function queryDeckPool(): CardPool {
  handle.__mtgLabDeckPool ??= openPool(db());
  return handle.__mtgLabDeckPool;
}
