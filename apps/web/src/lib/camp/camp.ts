/**
 * What Camp says about the runs, worked out from runs already read: which one
 * is the last, its headline, which have finished, and who leads the ladder.
 * Every sentence is a sum over a `summary.json`; nothing is estimated. Pure:
 * the reading and the file times are `read.ts`'s.
 */

import { characterOf, duelsOf, sideOf, type PilotSheet } from '../arena/pilots';
import { listing, plural, shortfallOf, startedAtOf, type Run } from '../benchmarks/read';
import { percent, sumTallies, winRate, type Tally } from '../benchmarks/report';
import type { ArenaFacts } from './milestones';

/** A run and when its newest summary was written (ms since the epoch; 0 when unknown). */
export interface DatedRun {
  readonly run: Run;
  readonly writtenAt: number;
}

/** `<source>:<name>`: a run's key across both roots. */
export function runKey(run: Run): string {
  return `${run.ref.source}:${run.ref.name}`;
}

/**
 * The newest run: the latest start day first (a run named by its date says
 * only the day), then the summary written last, then the full start time.
 */
export function newestRun(runs: readonly DatedRun[]): DatedRun | null {
  const keyed = runs.map((it) => ({ it, started: startedAtOf(it.run) ?? '' }));
  let best: (typeof keyed)[number] | undefined;
  for (const candidate of keyed) {
    const order =
      best === undefined
        ? 1
        : candidate.started.slice(0, 10).localeCompare(best.started.slice(0, 10)) ||
          candidate.it.writtenAt - best.it.writtenAt ||
          candidate.started.localeCompare(best.started);
    if (order > 0) best = candidate;
  }
  return best?.it ?? null;
}

function wonOf(tally: Tally): string {
  return `${String(tally.wins)} of ${String(tally.games)} (${percent(winRate(tally))})`;
}

/**
 * A run in a sentence. A deck run: what the deck won against how many
 * opponents. A comparison: the pilot with the best win rate over its duels,
 * each turned to its side as the ladder turns them (`duelsOf`, `sideOf`).
 */
export function headlineOf(run: Run): string {
  if (run.kind === 'deck') {
    return `${run.deck} won ${wonOf(run.total)} against ${plural(run.matchups.length, 'opponent', 'opponents')}`;
  }
  const duels = duelsOf({ runs: [run], selfPlay: [] });
  const best = run.report.pilots
    .map((pilot) => ({
      pilot,
      tally: sumTallies(
        duels
          .filter((it) => it.pilot === pilot || it.opponent === pilot)
          .map((it) => sideOf(it, pilot)),
      ),
    }))
    .filter((it) => it.tally.games > 0)
    .sort((x, y) => winRate(y.tally) - winRate(x.tally) || x.pilot.localeCompare(y.pilot))[0];
  if (best === undefined) return `${run.report.pilots.join(' · ')}: no games between pilots`;
  return `${characterOf(best.pilot).title} won ${wonOf(best.tally)}`;
}

/** The ladder's leader: the sheet ranked first, if anyone is rated. */
export function leaderOf(sheets: readonly PilotSheet[]): PilotSheet | null {
  return sheets.find((sheet) => sheet.rank === 1) ?? null;
}

/** The runs with nothing left to play, and the ladder's leader: what the milestones watch. */
export function arenaFactsOf(runs: readonly Run[], leader: PilotSheet | null): ArenaFacts {
  return {
    finished: runs
      .filter((run) => shortfallOf(run) === null)
      .map((run) => ({ key: runKey(run), title: listing(run).title })),
    leader: leader === null ? null : { id: leader.id, title: leader.character.title },
  };
}
