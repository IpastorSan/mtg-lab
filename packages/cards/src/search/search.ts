/**
 * Hybrid card search: structured filters, then BM25 and kNN fused by rank.
 *
 * Both retrievers run *inside* the filter rather than before it — a kNN over the
 * whole pool cut down to "black, three mana or less" afterwards keeps a handful
 * of its fifty — and each returns its own top `LIST_DEPTH`. Reciprocal-rank
 * fusion then scores a card `Σ weight / (RRF_K + rank)` over the lists it is in,
 * which needs no calibration between a BM25 score and a distance, and puts a
 * card both retrievers agree on above one that only one of them found.
 *
 * Words carry what embeddings miss (a card name, "Ward"), and embeddings carry
 * what words miss ("removal" against "destroy target creature"). With no vectors
 * in the pool the search says so and runs on words alone; with no words it is a
 * filter, listed cheapest first.
 */

import type { DatabaseSync } from 'node:sqlite';

import { str } from '../db/rows.js';
import {
  cardSummaries,
  ftsWords,
  listCards,
  RELEVANCE,
  type CardFilter as PoolCardFilter,
  type CardSummary,
  type Param,
} from '../pool/queries.js';
import { createEmbedder, type Embedder } from './embed.js';
import { poolFilterSql, toPoolFilter, type CardFilter, type FilterContext } from './filters.js';
import { vectorBlob } from './vec.js';

/** The RRF constant: how little rank 1 is worth over rank 10. 60 is the paper's. */
export const RRF_K = 60;

/** How many candidates each retriever contributes to the fusion. */
export const LIST_DEPTH = 50;

/**
 * What bge-small-en-v1.5 wants in front of a short query it compares against
 * passages; the cards were embedded as passages, without it.
 */
const QUERY_INSTRUCTION = 'Represent this sentence for searching relevant passages: ';

/** Words too common to say anything in a BM25 OR-query. */
const STOP_WORDS: ReadonlySet<string> = new Set(
  'a an and any are as at be by for from i in into is it its of on or that the this to with'.split(
    ' ',
  ),
);

/** How much each retriever's ranks count in the fusion. Both default to 1. */
export interface SearchWeights {
  readonly text?: number;
  readonly vector?: number;
}

export interface SearchOptions extends FilterContext {
  /** What to look for, in words. Empty lists the filter. */
  readonly query?: string;
  readonly filter?: CardFilter;
  /**
   * The pool's own filter, used as it is in place of `filter`: for a caller
   * that already speaks it, as the catalogue does. Its `text` is not read — the
   * query is `query`.
   */
  readonly poolFilter?: PoolCardFilter;
  readonly limit?: number;
  readonly weights?: SearchWeights;
  /**
   * Embeds the query. Defaults to the local model the pool's vectors were
   * computed with, loaded only when there are vectors to compare against.
   */
  readonly embedder?: Embedder;
}

/** `hybrid` and `text` rank by the query; `filter` had none and lists by mana value. */
export type SearchMode = 'hybrid' | 'text' | 'filter';

export interface SearchHit {
  readonly card: CardSummary;
  /** The fused score; 0 for a filter-only listing. */
  readonly score: number;
  /** 1-based place in the BM25 list, when the card is in it. */
  readonly ftsRank?: number;
  /** 1-based place in the kNN list, when the card is in it. */
  readonly vecRank?: number;
  /** Copies held across every printing. */
  readonly owned: number;
}

export interface SearchResult {
  /** `text` when the pool has no vectors yet (`cards embed`). */
  readonly mode: SearchMode;
  readonly hits: readonly SearchHit[];
}

export const DEFAULT_SEARCH_LIMIT = 20;

/**
 * Search the pool. Needs a connection from `openVecDb` once the pool has
 * vectors; one from `openPoolDb` is enough for a pool without them.
 */
export async function searchCards(
  db: DatabaseSync,
  options: SearchOptions = {},
): Promise<SearchResult> {
  const filter = options.poolFilter ?? toPoolFilter(options.filter ?? {}, options);
  const limit = Math.max(1, Math.trunc(options.limit ?? DEFAULT_SEARCH_LIMIT));
  const query = options.query?.trim() ?? '';

  if (query === '') {
    const page = listCards(db, {
      filter: { ...filter, text: '' },
      sort: 'mana-value',
      pageSize: limit,
    });
    return {
      mode: 'filter',
      hits: page.cards.map((card) => ({ card, score: 0, owned: card.owned })),
    };
  }

  const { where, params } = poolFilterSql(filter);
  const textList = textRanking(db, query, where, params);

  const model = embeddingModel(db);
  let vectorList: string[] = [];
  if (model !== null) {
    const embedder = options.embedder ?? (await sharedEmbedder(model));
    const [vector] = await embedder.embed([`${QUERY_INSTRUCTION}${query}`]);
    if (vector === undefined) throw new Error('the embedder returned no vector for the query');
    vectorList = vectorRanking(db, vector, where, params);
  }

  const fused = fuse(textList, vectorList, options.weights ?? {}).slice(0, limit);
  const cards = cardSummaries(
    db,
    fused.map((entry) => entry.oracleId),
  );
  const hits = fused.flatMap(({ oracleId, ...ranks }) => {
    const card = cards.get(oracleId);
    return card === undefined ? [] : [{ card, ...ranks, owned: card.owned }];
  });
  return { mode: model === null ? 'text' : 'hybrid', hits };
}

/**
 * A query as BM25 terms: every word that is not a stop word, any of them may
 * match, and a plural also finds its singular (`destroys` finds "Destroy
 * target"). Quoted, so nothing typed is read as FTS5 syntax.
 */
export function toFtsAnyQuery(text: string): string {
  const terms = new Set(
    ftsWords(text)
      .filter((word) => !STOP_WORDS.has(word))
      .map((word) =>
        word.length > 3 && word.endsWith('s') ? `"${word.slice(0, -1)}"*` : `"${word}"`,
      ),
  );
  return [...terms].join(' OR ');
}

function textRanking(
  db: DatabaseSync,
  query: string,
  where: string,
  params: readonly Param[],
): string[] {
  const match = toFtsAnyQuery(query);
  if (match === '') return [];
  return db
    .prepare(
      `SELECT c.oracle_id FROM cards_fts JOIN cards c ON c.rowid = cards_fts.rowid
       WHERE cards_fts MATCH ? AND ${where}
       ORDER BY ${RELEVANCE}, c.name LIMIT ?`,
    )
    .all(match, ...params, LIST_DEPTH)
    .map((row) => str(row, 'oracle_id'));
}

/**
 * The filtered cards nearest the query. An exact scan rather than `vec0`'s own
 * kNN, which cannot see the filter: the pool is a few thousand rows, and the
 * scan over them costs a few milliseconds.
 */
function vectorRanking(
  db: DatabaseSync,
  vector: Float32Array,
  where: string,
  params: readonly Param[],
): string[] {
  return db
    .prepare(
      `SELECT c.oracle_id FROM cards c JOIN cards_vec v ON v.oracle_id = c.oracle_id
       WHERE ${where}
       ORDER BY vec_distance_l2(v.embedding, ?), c.name LIMIT ?`,
    )
    .all(...params, vectorBlob(vector), LIST_DEPTH)
    .map((row) => str(row, 'oracle_id'));
}

/**
 * Loaded models, one per id, kept for the life of the process: loading one
 * takes a second or two and a deck builder searches many times a session. The
 * promise is kept, so two searches started together share one load.
 */
const embedders = new Map<string, Promise<Embedder>>();

function sharedEmbedder(model: string): Promise<Embedder> {
  let embedder = embedders.get(model);
  if (embedder === undefined) {
    embedder = createEmbedder(model);
    embedders.set(model, embedder);
  }
  return embedder;
}

/**
 * The model most of the pool's vectors were computed with, or `null` when it
 * has none. Read from `card_embed_meta`, which `cards embed` writes next to
 * every vector, so finding out needs no extension loaded.
 */
function embeddingModel(db: DatabaseSync): string | null {
  const row = db
    .prepare('SELECT model FROM card_embed_meta GROUP BY model ORDER BY COUNT(*) DESC LIMIT 1')
    .get();
  return row === undefined ? null : str(row, 'model');
}

interface Ranks {
  score: number;
  ftsRank?: number;
  vecRank?: number;
}

type Fused = Readonly<Ranks> & { readonly oracleId: string };

/** Reciprocal-rank fusion of the two lists, best first. */
export function fuse(
  textList: readonly string[],
  vectorList: readonly string[],
  weights: SearchWeights,
): Fused[] {
  const entries = new Map<string, Ranks>();
  const add = (list: readonly string[], weight: number, key: 'ftsRank' | 'vecRank') => {
    list.forEach((oracleId, index) => {
      const entry = entries.get(oracleId) ?? { score: 0 };
      entry.score += weight / (RRF_K + index + 1);
      entry[key] = index + 1;
      entries.set(oracleId, entry);
    });
  };
  add(textList, weights.text ?? 1, 'ftsRank');
  add(vectorList, weights.vector ?? 1, 'vecRank');

  // Ties (a card fifth in one list against one fifth in the other) keep the
  // better single rank first, then the text list's order, so output is stable.
  const best = (entry: Ranks) => Math.min(entry.ftsRank ?? Infinity, entry.vecRank ?? Infinity);
  return [...entries]
    .map(([oracleId, entry]) => ({ oracleId, ...entry }))
    .sort((a, b) => b.score - a.score || best(a) - best(b));
}
