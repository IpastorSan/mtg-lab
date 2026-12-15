/**
 * Every decision an LLM pilot made, written down.
 *
 * This log is the project's raw material twice over: the blunder annotator
 * reads it to label play quality, and Phase 5 fine-tunes on it. So it records
 * the whole exchange — the prompt as the model saw it and the answer as the
 * model gave it, not the `Decision` the answer was turned into — plus what it
 * cost and how long it took. A line that cannot be replayed is a line that
 * cannot be learned from.
 *
 * The sink is pluggable because the two callers want different things: a test
 * wants the lines in memory, an arena wants one `decisions.jsonl` per game on
 * disk. Both are here; the pilot itself only knows {@link DecisionSink}.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { type DecisionRequest, encodeRecord } from '@mtg-lab/engine-client';

import type { TokenUsage } from './pricing.js';

/** One line of the decision log. */
export interface PilotDecisionEntry {
  /** The game it belongs to. */
  readonly gameId: string;
  /** Which seat was asked. */
  readonly player: number;
  /** The turn it was made in. */
  readonly turn: number;
  /** Which question the engine asked. */
  readonly requestKind: DecisionRequest['kind'];
  /** The prompt, exactly as the model was shown it. */
  readonly render: string;
  /** The model's structured answer, or the reason there was not one. */
  readonly response: PilotResponse;
  /** Which model answered: a Claude model, or a classifier such as `clef-flash`. */
  readonly model: string;
  /** Which revision of `prompts/pilot.md` (or of Clef's questions) it was flying on. */
  readonly promptVersion: string;
  /** What it spent. */
  readonly usage: TokenUsage;
  /** What that cost, in dollars. */
  readonly costUsd: number;
  /** Wall-clock time from asking to having a `Decision`, in milliseconds. */
  readonly latencyMs: number;
  /** Whether the pilot answered this itself, without reaching the model. */
  readonly auto: boolean;
}

/*
 * One thing this log is not, and MTG-26 has to know it: it is the *pilot's*
 * decisions, not the game's. Every question `withAutopilot` answers itself never
 * reaches `LlmAgent.decide` and so never reaches a sink — and in a real game
 * that is more than half of them. The autopilot keeps its own `LoggedDecision`
 * list in memory; joining the two into one per-game file is the arena's job, not
 * the pilot's, because only the arena sees both seats.
 */

/** What came back, or what went wrong instead. */
export interface PilotResponse {
  /**
   * The structured answer, exactly as the model gave it. For a classifier
   * pilot, the questions it was asked and the answers — probabilities and
   * confidence — exactly as they came back.
   *
   * The whole answer, including `reasoning`: a log line is a training example,
   * and a training example that has had a field lifted out of it and stored
   * beside itself is one more thing that can disagree with itself later.
   */
  readonly output?: unknown;
  /** Why the pilot had to answer without the model: `timeout`, `stall`, `invalid`, `conceded`. */
  readonly recovery?: PilotRecovery | undefined;
  /** What went wrong, in the words the retry was given. */
  readonly error?: string | undefined;
  /** How many times the model was asked for this one decision. */
  readonly attempts: number;
}

/** Which recovery rule produced an answer the model did not give. */
export type PilotRecovery = 'timeout' | 'stall' | 'invalid' | 'conceded';

/** Somewhere a decision log goes. */
export interface DecisionSink {
  /** Record one decision. Called once per decision, in order. */
  write(entry: PilotDecisionEntry): void;
}

/** A sink that keeps the log in memory; what a test and a short run want. */
export interface MemorySink extends DecisionSink {
  /** Every entry written so far, in order. */
  readonly entries: readonly PilotDecisionEntry[];
}

/** A {@link MemorySink}. */
export function memorySink(): MemorySink {
  const entries: PilotDecisionEntry[] = [];
  return { entries, write: (entry) => void entries.push(entry) };
}

/**
 * A sink that appends JSONL to one file, creating its directory.
 *
 * Synchronous appends on purpose: a decision already cost a network round trip
 * and hundreds of milliseconds, so the write is free by comparison, and a
 * crashed run leaves a log that is complete up to the crash rather than
 * whatever a buffer had got around to.
 */
export function jsonlSink(file: string): DecisionSink {
  mkdirSync(dirname(file), { recursive: true });
  return {
    write(entry: PilotDecisionEntry): void {
      appendFileSync(file, encodeRecord(entry));
    },
  };
}

/**
 * A sink that writes `<dir>/<gameId>/decisions.jsonl`, one file per game.
 *
 * The arena runs many games at once through one process, and a single log with
 * every game interleaved would have to be split again before anything could
 * read it. One file per game is what MTG-26 expects to find beside its
 * `game-<i>.json`.
 */
export function gameJsonlSink(dir: string): DecisionSink {
  const byGame = new Map<string, DecisionSink>();
  return {
    write(entry: PilotDecisionEntry): void {
      let sink = byGame.get(entry.gameId);
      if (sink === undefined) {
        sink = jsonlSink(join(dir, entry.gameId, 'decisions.jsonl'));
        byGame.set(entry.gameId, sink);
      }
      sink.write(entry);
    },
  };
}
