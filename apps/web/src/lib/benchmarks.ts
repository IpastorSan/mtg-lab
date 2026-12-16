import 'server-only';

/**
 * The app's door to benchmark runs: `data/benchmarks/` (or
 * `MTG_LAB_BENCHMARKS_DIR`) and the deck builder's simulations, the same two
 * places the replay viewer reads games from, so every game a run lists opens
 * in it. The reading itself is `lib/benchmarks/read.ts`.
 */

import { readArena as arena } from './arena/read';
import { listRuns as list, readBenchmark as read, type RunRoots } from './benchmarks/read';
import { sourceDir } from './replays';

function roots(): RunRoots {
  return { benchmarks: sourceDir('benchmarks'), simulations: sourceDir('simulations') };
}

/** Every run on disk, newest first. */
export function listRuns(): ReturnType<typeof list> {
  return list(roots());
}

/** Everything the Arena adds up: the runs, blunder indexes and self-play results. */
export function readArena(): ReturnType<typeof arena> {
  return arena(roots());
}

/** What `/benchmarks/<segments>` shows. */
export function readBenchmark(segments: readonly string[]): ReturnType<typeof read> {
  return read(roots(), segments);
}
