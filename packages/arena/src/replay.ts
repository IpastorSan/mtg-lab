/**
 * Proving that what a benchmark wrote down is what it played.
 *
 * A `game-<i>.json` is a *replay request* as well as a result: seed, decks and
 * decisions are the whole of a game, `cardsHash` says which cards those
 * decisions were made against, and `turnLimit` says when the game was called a
 * draw. Hand all of that back to the engine and it plays the same game again —
 * so verification is not a second opinion about the file, it is the engine
 * disagreeing with itself or not.
 *
 * # What is checked, and why not the hash alone
 *
 * The bridge answers a replay with `{ finalStateHash, eventCount, result }`. A
 * hash can only be compared against another hash of the same thing, and nothing
 * in a result file is one, so the two checks here are the ones the file *can*
 * answer: the replay must end the same way (winner, reason, turns, life totals)
 * and produce the same number of events. A decision list that was edited by a
 * byte — a different attacker, one card drawn differently — moves both, and a
 * decision list that was truncated cannot be replayed at all and comes back as
 * a `BridgeError` naming what it ran out of.
 *
 * # One bridge, many files
 *
 * A match is twenty files, and each one would otherwise pay for a `mtg-engine`
 * spawn and a `load_cards` of the whole compiled set. So the caller starts one
 * bridge with the right cards — {@link openCards} does it — and verifies every
 * file through it.
 *
 * ```ts
 * const engine = await openCards('data/cards/compiled');
 * const verdicts = await verifyReplays(gameFilesIn('data/benchmarks/2026-09-17-green'), engine);
 * await engine.stop();
 * ```
 */
import { readFileSync } from 'node:fs';

import { BridgeError, EngineClient } from '@mtg-lab/engine-client';

import type { GameOutcome, GameRecord } from './record.js';

/** What the bridge answered a replay with. `arena::ReplayResult`. */
export interface ReplayOutcome {
  /** The fingerprint of the final game state. */
  readonly finalStateHash: string;
  /** How many events the whole game produced. */
  readonly eventCount: number;
  /** How it ended. */
  readonly result: GameOutcome;
}

/** What one file came to when it was played again. */
export interface ReplayVerdict {
  /** The file that was verified. */
  readonly file: string;
  /** Whether it replayed and came out the same. */
  readonly ok: boolean;
  /** What the replay produced, when it produced anything. */
  readonly replayed?: ReplayOutcome;
  /** Why it did not, in one sentence, when it did not. */
  readonly problem?: string;
}

/**
 * Read a game file, checking that it is one.
 *
 * @throws if the file is not JSON, or is missing one of the fields a replay
 * needs — a file that cannot be replayed is worth saying so about before a
 * bridge is asked.
 */
export function readGameRecord(file: string): GameRecord {
  const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
  const record = parsed as Partial<GameRecord>;
  if (!Array.isArray(record.decisions) || !Array.isArray(record.decks)) {
    throw new Error(`${file} is not a game file: it has no decks and decisions to replay`);
  }
  if (typeof record.cardsHash !== 'string' || record.cardsHash === '') {
    throw new Error(
      `${file} does not say which cards it was played with, so it cannot be replayed`,
    );
  }
  if (typeof record.seed !== 'string') throw new Error(`${file} has no seed`);
  return record as GameRecord;
}

/** Start a bridge with these cards loaded, ready to verify a directory's worth of files. */
export async function openCards(cardsDir: string): Promise<EngineClient> {
  const engine = EngineClient.start();
  await engine.loadCards({ dir: cardsDir });
  return engine;
}

/**
 * Play one recorded game again and say whether it came out the same.
 *
 * Never throws for a bad file: a file that will not replay is a *verdict*, and
 * the whole point of running this over a directory is to see all of them.
 */
export async function verifyReplay(file: string, engine: EngineClient): Promise<ReplayVerdict> {
  let record: GameRecord;
  try {
    record = readGameRecord(file);
  } catch (error) {
    return { file, ok: false, problem: message(error) };
  }

  let replayed: ReplayOutcome;
  try {
    replayed = await engine.request<ReplayOutcome>('replay', {
      cardsHash: record.cardsHash,
      seed: record.seed,
      decks: record.decks,
      decisions: record.decisions,
      turnLimit: record.turnLimit,
    });
  } catch (error) {
    return {
      file,
      ok: false,
      problem: error instanceof BridgeError ? `${error.code}: ${error.message}` : message(error),
    };
  }

  const difference = differing(record, replayed);
  return difference === undefined
    ? { file, ok: true, replayed }
    : { file, ok: false, replayed, problem: difference };
}

/** The same, for a whole directory's worth of files, over one bridge. */
export async function verifyReplays(
  files: readonly string[],
  engine: EngineClient,
): Promise<ReplayVerdict[]> {
  const verdicts: ReplayVerdict[] = [];
  for (const file of files) verdicts.push(await verifyReplay(file, engine));
  return verdicts;
}

/** How a replay differed from the file, or `undefined` when it did not. */
function differing(record: GameRecord, replayed: ReplayOutcome): string | undefined {
  const events = record.events?.length ?? 0;
  if (replayed.eventCount !== events) {
    return `the replay produced ${String(replayed.eventCount)} events and the file has ${String(events)}`;
  }
  const before = record.result;
  const after = replayed.result;
  if (
    before.winner !== after.winner ||
    before.reason !== after.reason ||
    before.turns !== after.turns ||
    before.finalLife.join(',') !== after.finalLife.join(',')
  ) {
    return `the replay ended ${describe(after)} and the file says ${describe(before)}`;
  }
  return undefined;
}

/** One outcome, in a sentence, for a failure message. */
function describe(outcome: GameOutcome): string {
  const who = outcome.winner === null ? 'a draw' : `seat ${String(outcome.winner)}`;
  return `${who} (${outcome.reason}) at turn ${String(outcome.turns)} with ${outcome.finalLife.join('/')} life`;
}

/** Whatever was thrown, in one line. */
function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
