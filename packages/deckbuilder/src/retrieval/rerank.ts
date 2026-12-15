/**
 * The search's top hits, put back in order by Clef.
 *
 * Clef reads one text and answers up to 64 questions about it, so a batch of
 * candidates is one call: the text is the ask, the open deck's summary and the
 * candidates' cards, numbered, and the questions are one yes/no per candidate
 * — "is card #3 what the ask is looking for, in this deck?". The probability of
 * yes is the new order and comes back as `explain`, so the builder can see how
 * sure the order is. Batches run together; the client's own pacing keeps them
 * under its rate.
 *
 * Small batches read better than one long one: Clef's attention spreads thin
 * over thirty cards' text, and the eval (`eval/retrieval.eval.ts`) is where
 * the batch size was chosen. Answers are cached under
 * `~/.cache/mtg-lab/rerank/`, keyed by the whole text — ask, deck and
 * candidates — and the questions, so the same search twice costs nothing.
 */
import { join } from 'node:path';

import type { Classifier, Question } from '@mtg-lab/cards/clef';
import type { SearchHit } from '@mtg-lab/cards/search';

import { classifyCached, RETRIEVAL_CACHE_ROOT } from './cache.js';
import type { DeckContext } from './deck.js';

export const DEFAULT_RERANK_CACHE_DIR = join(RETRIEVAL_CACHE_ROOT, 'rerank');

/** The most hits worth reranking: past thirty the search's own order is noise anyway. */
export const MAX_RERANK = 30;

/** Candidates per Clef call. */
export const DEFAULT_BATCH_SIZE = 10;

export type Reranked<H> = H & {
  /** Clef's probability that the card answers the ask, 0–1. */
  readonly explain: number;
};

export interface RerankResult<H> {
  readonly hits: readonly Reranked<H>[];
  readonly costUsd: number;
  /** Calls made to Clef; cached batches are not counted. */
  readonly calls: number;
}

export interface RerankOptions {
  readonly deck?: DeckContext | null;
  readonly batchSize?: number;
  readonly cacheDir?: string;
}

/** One candidate as Clef reads it: its number, name, cost, type and text. */
function candidateText(index: number, hit: SearchHit): string {
  const { card } = hit;
  const head = `#${String(index + 1)} ${card.name} ${card.manaCost} — ${card.typeLine}`.replace(
    /\s+—/,
    ' —',
  );
  return card.oracleText === '' ? head : `${head}\n${card.oracleText}`;
}

/** The text one batch is read as. */
export function rerankState(
  ask: string,
  deck: DeckContext | null,
  batch: readonly SearchHit[],
): string {
  return [
    `Ask: ${ask.trim()}`,
    ...(deck === null ? [] : [deck.summary]),
    '',
    'Candidate cards:',
    ...batch.map((hit, index) => candidateText(index, hit)),
  ].join('\n');
}

/** One yes/no per candidate, `c1`…`cN`. */
export function rerankQuestions(batch: readonly SearchHit[]): Record<string, Question> {
  return Object.fromEntries(
    batch.map((hit, index) => [
      `c${String(index + 1)}`,
      {
        type: 'noul',
        instructions: `Is card #${String(index + 1)}, ${hit.card.name}, what the ask is looking for, in this deck?`,
      } satisfies Question,
    ]),
  );
}

/**
 * The first {@link MAX_RERANK} hits in Clef's order, best first; ties keep the
 * search's order. Hits past that are dropped — the caller asked for a page.
 */
export async function rerank<H extends SearchHit>(
  classifier: Classifier,
  hits: readonly H[],
  ask: string,
  options: RerankOptions = {},
): Promise<RerankResult<H>> {
  const deck = options.deck ?? null;
  const size = Math.max(1, Math.min(64, Math.trunc(options.batchSize ?? DEFAULT_BATCH_SIZE)));
  const cacheDir = options.cacheDir ?? DEFAULT_RERANK_CACHE_DIR;
  const top = hits.slice(0, MAX_RERANK);

  const batches: H[][] = [];
  for (let at = 0; at < top.length; at += size) batches.push(top.slice(at, at + size));

  const answered = await Promise.all(
    batches.map(async (batch) => {
      const result = await classifyCached(
        classifier,
        rerankState(ask, deck, batch),
        rerankQuestions(batch),
        cacheDir,
      );
      const scored = batch.map((hit, index) => {
        const answer = result.answers[`c${String(index + 1)}`];
        return { ...hit, explain: answer?.type === 'noul' ? answer.noul : 0 };
      });
      return { scored, costUsd: result.costUsd, called: !result.cached };
    }),
  );

  const reranked = answered
    .flatMap((batch) => batch.scored)
    .map((hit, index) => ({ hit, index }))
    .sort((a, b) => b.hit.explain - a.hit.explain || a.index - b.index)
    .map(({ hit }) => hit);
  return {
    hits: reranked,
    costUsd: answered.reduce((total, batch) => total + batch.costUsd, 0),
    calls: answered.filter((batch) => batch.called).length,
  };
}
