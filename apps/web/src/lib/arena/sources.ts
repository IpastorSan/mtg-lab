/**
 * The two benchmark files the Arena reads besides the runs themselves:
 *
 * - the **blunder index** `arena annotate` writes into a comparison's
 *   `summary.json` under `blunders` (`packages/arena/src/annotate.ts`): per
 *   pilot, the decisions reviewed and the blunders found by severity;
 * - a self-play run's **`final.json`** (`training/src/mtg_policy/selfplay.py`,
 *   `promote`): the promoted generation played on a held-out seed against
 *   greedy and against the policy it started from.
 *
 * Both are restated and checked here, as `report.ts` does for the runs, so a
 * file from a newer writer fails with a sentence rather than a NaN. Pure.
 */

import type { Tally } from '../benchmarks/report';

type Json = Record<string, unknown>;

function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function object(value: unknown, what: string): Json {
  if (!isRecord(value)) throw new Error(`${what} is not a JSON object`);
  return value;
}

function num(record: Json, key: string, what: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${what} has no number \`${key}\``);
  }
  return value;
}

function text(record: Json, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`${what} has no string \`${key}\``);
  return value;
}

/** One pilot's review: decisions looked at, and the blunders found in them. */
export interface PilotBlunders {
  readonly decisions: number;
  readonly blunders: number;
}

/** A comparison's blunder index, per pilot reviewed. */
export type BlunderIndex = ReadonlyMap<string, PilotBlunders>;

/**
 * The `blunders` index of a comparison's `summary.json`, or `null` when the
 * run was never annotated. Blunders are every severity counted together —
 * minor, major and game-losing — which is the `per100.total` the annotator
 * prints, recomputed from the counts so runs can be added up.
 */
export function parseBlunderIndex(value: unknown): BlunderIndex | null {
  if (!isRecord(value) || !isRecord(value['blunders'])) return null;
  const pilots = object(value['blunders']['pilots'], 'the blunder index’s pilots');
  return new Map(
    Object.entries(pilots).map(([pilot, entry]) => {
      const what = `the blunder index for ${pilot}`;
      const review = object(entry, what);
      const counts = object(review['blunders'], `${what}’s blunders`);
      const blunders = Object.values(counts).reduce<number>(
        (sum, count) => sum + (typeof count === 'number' && Number.isFinite(count) ? count : 0),
        0,
      );
      return [pilot, { decisions: num(review, 'decisions', what), blunders }];
    }),
  );
}

/** What a self-play run's promoted generation did on its held-out seed. */
export interface SelfPlayFinal {
  readonly generation: number;
  readonly seed: string;
  readonly gamesPerPair: number;
  readonly trainingGames: number;
  readonly greedy: Tally;
  /** Against the policy the run started from (`--init`). */
  readonly init: Tally;
}

function tallyOf(record: Json, what: string): Tally {
  return {
    games: num(record, 'games', what),
    wins: num(record, 'wins', what),
    losses: num(record, 'losses', what),
    draws: num(record, 'draws', what),
    failed: num(record, 'failed', what),
  };
}

/** Read a self-play `final.json`, or throw saying what is missing. */
export function parseSelfPlayFinal(value: unknown): SelfPlayFinal {
  const what = 'final.json';
  const file = object(value, what);
  const final = object(file['final'], `${what}’s final`);
  return {
    generation: num(file, 'generation', what),
    seed: text(final, 'seed', `${what}’s final`),
    gamesPerPair: num(final, 'gamesPerPair', `${what}’s final`),
    trainingGames: num(file, 'trainingGames', what),
    greedy: tallyOf(object(final['greedy'], `${what}’s final.greedy`), `${what}’s final.greedy`),
    init: tallyOf(object(final['init'], `${what}’s final.init`), `${what}’s final.init`),
  };
}
