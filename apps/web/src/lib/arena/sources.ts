/**
 * A self-play run's **`final.json`** (`training/src/mtg_policy/selfplay.py`,
 * `promote`): the promoted generation played on a held-out seed against greedy
 * and against the policy it started from. The Arena reads only those two
 * results; it is checked with `report.ts`'s helpers, so a file from a newer
 * writer fails with a sentence rather than a NaN. Pure.
 */

import { object, tally, type Tally } from '../benchmarks/report';

/** What a self-play run's promoted generation did on its held-out seed. */
export interface SelfPlayFinal {
  readonly greedy: Tally;
  /** Against the policy the run started from (`--init`). */
  readonly init: Tally;
}

/** Read a self-play `final.json`, or throw saying what is missing. */
export function parseSelfPlayFinal(value: unknown): SelfPlayFinal {
  const final = object(object(value, 'final.json')['final'], 'final.json’s final');
  const side = (key: string) => {
    const what = `final.json’s final.${key}`;
    return tally(object(final[key], what), what);
  };
  return { greedy: side('greedy'), init: side('init') };
}
