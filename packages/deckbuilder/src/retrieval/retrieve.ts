/**
 * The deck builder's retrieval, end to end: read the ask (intent), search the
 * pool with what it means, nudge the order by the roles it hinted at, and let
 * Clef put the top of the list in order (rerank).
 *
 * Every Clef step is optional and every one fails soft to the step before it:
 * with no classifier this is the plain hybrid search, with the deck's colours
 * as the filter when a deck is open. A filter the builder set by hand always
 * wins over one read from the ask.
 *
 * Reading the ask narrows the search, and a narrow search can come back short
 * — the role tags are a classifier's, and miss some cards. When it returns
 * fewer than were asked for, the rest is filled from a search with only the
 * builder's own filter and the colours, so a wrong guess costs order, not
 * cards.
 */
import type { DatabaseSync } from 'node:sqlite';

import { cardTags } from '@mtg-lab/cards';
import type { Classifier } from '@mtg-lab/cards/clef';
import {
  RRF_K,
  searchCards,
  type CardFilter,
  type Embedder,
  type SearchHit,
  type SearchMode,
} from '@mtg-lab/cards/search';

import type { DeckContext } from './deck.js';
import { classifyAsk, type Intent } from './intent.js';
import { MAX_RERANK, rerank } from './rerank.js';

/**
 * What a sure boost is worth: a rank-one place in one retriever's list, so a
 * boost reorders neighbours but never lifts a card from the bottom to the top.
 */
const BOOST_WEIGHT = 1 / (RRF_K + 1);

export interface RetrieveOptions {
  readonly query: string;
  /** The builder's own filter; wins over anything read from the ask. */
  readonly filter?: CardFilter;
  readonly limit: number;
  /** The open deck, when the search should read it. */
  readonly deck?: DeckContext | null;
  /** Clef, or a function making it on first use; none means plain search. */
  readonly classifier?: Classifier | (() => Classifier) | null;
  /** Read the ask into filters and boosts. Default on with a classifier. */
  readonly intent?: boolean;
  /** Let Clef order the top hits. Default on with a classifier. */
  readonly rerank?: boolean;
  readonly batchSize?: number;
  readonly embedder?: Embedder;
  readonly intentCacheDir?: string;
  readonly rerankCacheDir?: string;
}

export type RetrievedHit = SearchHit & {
  /** Clef's probability the card answers the ask, when it was reranked. */
  readonly explain?: number;
};

export interface RetrieveResult {
  readonly mode: SearchMode;
  readonly hits: readonly RetrievedHit[];
  /** The filter the search ran with. */
  readonly filter: CardFilter;
  /** What the ask was read as, when it was. */
  readonly intent: Intent | null;
  readonly reranked: boolean;
  /** Whether the narrow search came back short and was filled from a wider one. */
  readonly widened: boolean;
  readonly costUsd: number;
  /** Why a Clef step was skipped, when one was asked for and could not run. */
  readonly clefError: string | null;
}

/** Hits in boosted order: each card's score plus the boosts of the roles it is tagged with. */
export function applyBoosts<H extends SearchHit>(
  hits: readonly H[],
  tags: ReadonlyMap<string, readonly string[]>,
  boosts: Readonly<Record<string, number | undefined>>,
): H[] {
  const boosted = (hit: H) =>
    hit.score +
    BOOST_WEIGHT *
      (tags.get(hit.card.oracleId) ?? []).reduce((total, tag) => total + (boosts[tag] ?? 0), 0);
  return hits
    .map((hit, index) => ({ hit, index, score: boosted(hit) }))
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ hit }) => hit);
}

export async function retrieve(
  db: DatabaseSync,
  options: RetrieveOptions,
): Promise<RetrieveResult> {
  const query = options.query.trim();
  const explicit = options.filter ?? {};
  const deck = options.deck ?? null;
  const deckColors: CardFilter =
    deck !== null && deck.colors.length > 0 ? { colors: deck.colors } : {};
  let clefError: string | null = null;
  let costUsd = 0;

  let made: Classifier | null = null;
  const connect = (): Classifier | null => {
    const source = options.classifier ?? null;
    if (source === null || typeof source !== 'function') return source;
    if (made === null) {
      try {
        made = source();
      } catch (error) {
        clefError = error instanceof Error ? error.message : String(error);
        return null;
      }
    }
    return made;
  };
  const wantsClef = query !== '' && options.classifier != null;

  let intent: Intent | null = null;
  if (wantsClef && options.intent !== false) {
    const classifier = connect();
    if (classifier !== null) {
      try {
        const read = await classifyAsk(classifier, query, {
          deck,
          ...(options.intentCacheDir === undefined ? {} : { cacheDir: options.intentCacheDir }),
        });
        intent = read;
        costUsd += read.costUsd;
      } catch (error) {
        clefError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  const wide: CardFilter = { ...deckColors, ...colorsOf(intent?.filter), ...explicit };
  const filter: CardFilter = { ...deckColors, ...intent?.filter, ...explicit };
  const doRerank = wantsClef && options.rerank !== false;
  const depth = doRerank ? Math.max(options.limit, MAX_RERANK) : options.limit;
  const search = (with_: CardFilter) =>
    searchCards(db, {
      query,
      filter: with_,
      limit: depth,
      ...(options.embedder === undefined ? {} : { embedder: options.embedder }),
    });

  const result = await search(filter);
  let hits: SearchHit[] = [...result.hits];
  let widened = false;
  if (intent !== null && hits.length < options.limit && narrower(filter, wide)) {
    const seen = new Set(hits.map((hit) => hit.card.oracleId));
    const more = (await search(wide)).hits.filter((hit) => !seen.has(hit.card.oracleId));
    hits = [...hits, ...more].slice(0, depth);
    widened = more.length > 0;
  }

  if (intent !== null && Object.keys(intent.boosts).length > 0 && result.mode !== 'filter') {
    const tags = cardTags(
      db,
      hits.map((hit) => hit.card.oracleId),
    );
    hits = applyBoosts(hits, tags, intent.boosts);
  }

  let out: RetrievedHit[] = hits;
  let reranked = false;
  if (doRerank && hits.length > 1) {
    const classifier = connect();
    if (classifier !== null) {
      try {
        const ordered = await rerank(classifier, hits, query, {
          deck,
          ...(options.batchSize === undefined ? {} : { batchSize: options.batchSize }),
          ...(options.rerankCacheDir === undefined ? {} : { cacheDir: options.rerankCacheDir }),
        });
        out = [...ordered.hits];
        costUsd += ordered.costUsd;
        reranked = true;
      } catch (error) {
        clefError = error instanceof Error ? error.message : String(error);
      }
    }
  }

  return {
    mode: result.mode,
    hits: out.slice(0, options.limit),
    filter,
    intent,
    reranked,
    widened,
    costUsd,
    clefError,
  };
}

function colorsOf(filter: CardFilter | undefined): CardFilter {
  return filter?.colors === undefined ? {} : { colors: filter.colors };
}

/** Whether `filter` sets anything `wide` does not. */
function narrower(filter: CardFilter, wide: CardFilter): boolean {
  return Object.keys(filter).some((key) => !(key in wide));
}
