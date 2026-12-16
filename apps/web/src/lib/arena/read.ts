/**
 * The Arena's files on disk: every run (`benchmarks/read.ts`, whose
 * comparisons carry their blunder index) and each self-play run's `final.json`
 * directly under the benchmarks root. Read through `readCached`, like the runs.
 * No `server-only`: the roots are passed in and the unit tests pass the
 * fixtures.
 */

import { join } from 'node:path';

import { readCached } from '../file-cache';
import { allRuns, subdirectories, type RunProblem, type RunRoots } from '../benchmarks/read';
import type { ArenaSources } from './pilots';
import { parseSelfPlayFinal } from './sources';

export function readArena(roots: RunRoots): ArenaSources & { problems: RunProblem[] } {
  const { runs, problems } = allRuns(roots);
  const selfPlay = subdirectories(roots.benchmarks).flatMap((name) => {
    const final = readCached(
      join(roots.benchmarks, name, 'final.json'),
      'selfplay',
      parseSelfPlayFinal,
    );
    if (final === null) return [];
    if (typeof final === 'string') {
      problems.push({ ref: { source: 'benchmarks', name, segments: [name] }, problem: final });
      return [];
    }
    return [{ name, final }];
  });
  return { runs, selfPlay, problems };
}
