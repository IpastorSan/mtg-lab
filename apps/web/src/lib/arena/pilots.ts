/**
 * The Arena's pilots: who they are, every result they have against another
 * pilot, their rating, and the stats on their character sheet — all of it
 * added up from the files, never invented.
 *
 * Where each number comes from:
 *
 * | Stat | Source |
 * | --- | --- |
 * | record, win rate, rating | every pilot-vs-pilot result ({@link duelsOf}) |
 * | decisions per game, cost per game | `pilotResults` of each comparison, weighted by games |
 * | blunders per 100 decisions | the `blunders` index of each annotated comparison |
 *
 * A stat with no source for a pilot is `null` and its bar is not drawn. Pure:
 * the filesystem side is `read.ts`.
 */

import type { PortraitId } from '@/components/codex/portrait';

import type { CompareRun, Run, RunRef } from '../benchmarks/read';
import { slug, sumTallies, winRate, type Tally } from '../benchmarks/report';
import { fitRatings } from './elo';
import type { BlunderIndex, SelfPlayFinal } from './sources';

/** What the Arena calls a pilot, and whose bust it wears. */
export interface Character {
  readonly title: string;
  readonly portrait: PortraitId | null;
}

/**
 * The cast (game-ui-plan.md § Arena). The policy pilots are named after their
 * weights file; a pilot not listed here keeps its own name and the initial
 * portrait.
 */
const CHARACTERS: Readonly<Record<string, Character>> = {
  greedy: { title: 'Greedy the Quartermaster', portrait: 'greedy' },
  random: { title: 'Random the Fool', portrait: 'random' },
  clef: { title: 'Clef the Oracle', portrait: 'clef' },
  'greedy-v1': { title: 'The Apprentice', portrait: 'policy' },
  'selfplay-v1': { title: 'The Veteran', portrait: 'selfplay' },
  llm: { title: 'The Scholar', portrait: 'llm' },
};

export function characterOf(pilot: string): Character {
  return CHARACTERS[pilot] ?? { title: pilot, portrait: null };
}

/**
 * A self-play run's two policies. `final.json` names neither: the promoted
 * generation is written to `selfplay`'s `--promote` and it started from
 * `--init`, whose defaults are these (`selfplay.py`), and the one run on disk
 * used both (its README and `data/policies/selfplay-v1.json`'s recipe).
 */
export const SELFPLAY_PILOT = 'selfplay-v1';
export const SELFPLAY_INIT = 'greedy-v1';

/** Where a number came from: the file, and the run page when there is one. */
export interface Source {
  /** The file under the benchmarks root, e.g. `2026-12-15-pilots/summary.json`. */
  readonly file: string;
  /** The run's URL segments under `/benchmarks/`; `null` for a file with no page. */
  readonly segments: readonly string[] | null;
}

/** One pair's games in one run, from `pilot`'s side. */
export interface Duel extends Tally {
  readonly pilot: string;
  readonly opponent: string;
  readonly source: Source;
}

/** Everything the Arena reads. */
export interface ArenaSources {
  readonly runs: readonly Run[];
  readonly blunders: readonly { readonly ref: RunRef; readonly index: BlunderIndex }[];
  readonly selfPlay: readonly { readonly name: string; readonly final: SelfPlayFinal }[];
}

function fileOf(ref: RunRef, file: string): string {
  return `${ref.source === 'simulations' ? 'simulations/' : ''}${ref.name}/${file}`;
}

/** Just the counts of something that carries them. */
function tallyOf({ games, wins, losses, draws, failed }: Tally): Tally {
  return { games, wins, losses, draws, failed };
}

/** Turn a duel round to `pilot`'s side. */
export function sideOf(duel: Duel, pilot: string): Duel {
  if (duel.pilot === pilot) return duel;
  return {
    ...duel,
    pilot: duel.opponent,
    opponent: duel.pilot,
    wins: duel.losses,
    losses: duel.wins,
  };
}

/**
 * Every result of one pilot against another, in a fixed order (by file, then
 * pair): a comparison's pairs, a deck run between two different pilots, and a
 * self-play run's final games. A pilot against itself is a deck test, not a
 * duel, and is left out.
 */
export function duelsOf(sources: ArenaSources): Duel[] {
  const duels: Duel[] = [];
  for (const run of sources.runs) {
    if (run.kind === 'compare') {
      const source = { file: fileOf(run.ref, 'summary.json'), segments: run.ref.segments };
      for (const pair of run.report.pairs) {
        if (pair.games === 0 || pair.pilots[0] === pair.pilots[1]) continue;
        duels.push({ ...tallyOf(pair), pilot: pair.pilots[0], opponent: pair.pilots[1], source });
      }
    } else if (run.pilot !== run.opponentPilot && run.total.games > 0) {
      duels.push({
        ...tallyOf(run.total),
        pilot: run.pilot,
        opponent: run.opponentPilot,
        source: { file: fileOf(run.ref, '*/summary.json'), segments: run.ref.segments },
      });
    }
  }
  for (const { name, final } of sources.selfPlay) {
    const source = { file: `${name}/final.json`, segments: null };
    duels.push({ ...tallyOf(final.greedy), pilot: SELFPLAY_PILOT, opponent: 'greedy', source });
    duels.push({ ...tallyOf(final.init), pilot: SELFPLAY_PILOT, opponent: SELFPLAY_INIT, source });
  }
  return duels.sort(
    (a, b) =>
      a.source.file.localeCompare(b.source.file) ||
      a.pilot.localeCompare(b.pilot) ||
      a.opponent.localeCompare(b.opponent),
  );
}

/** A weighted mean and what it was taken over. */
export interface Measured {
  readonly value: number;
  /** Games (or reviewed decisions, for blunders) behind it. */
  readonly over: number;
}

/** One pilot's character sheet. */
export interface PilotSheet {
  readonly id: string;
  readonly slug: string;
  readonly character: Character;
  /** `null` for a pilot with no duel. */
  readonly rating: number | null;
  /** 1 for the highest rating; `null` when unrated. */
  readonly rank: number | null;
  /** Every duel added up, from this pilot's side. */
  readonly record: Tally;
  readonly winRate: number | null;
  readonly decisionsPerGame: Measured | null;
  /** US dollars a game, over every game a comparison counted for it. */
  readonly costPerGame: Measured | null;
  /** Blunders per 100 reviewed decisions. */
  readonly blundersPer100: Measured | null;
  /** Its duels, from its side, in {@link duelsOf}'s order. */
  readonly duels: readonly Duel[];
  /** Every run it played in, newest first. */
  readonly runs: readonly Run[];
}

function measured(parts: readonly { value: number; over: number }[]): Measured | null {
  const over = parts.reduce((sum, it) => sum + it.over, 0);
  if (over === 0) return null;
  return { value: parts.reduce((sum, it) => sum + it.value * it.over, 0) / over, over };
}

function pilotsIn(run: Run): string[] {
  return run.kind === 'compare' ? [...run.report.pilots] : [run.pilot, run.opponentPilot];
}

function startedAt(run: Run): string {
  return (run.kind === 'compare' ? run.report.startedAt : run.startedAt) ?? '';
}

/**
 * Every pilot the files name, as a character sheet, highest rating first, the
 * unrated after them by name. A pilot is "named" by sitting in a run or a duel.
 */
export function pilotSheets(sources: ArenaSources): PilotSheet[] {
  const duels = duelsOf(sources);
  const ratings = fitRatings(
    duels.map((it) => ({
      a: it.pilot,
      b: it.opponent,
      wins: it.wins,
      losses: it.losses,
      draws: it.draws,
    })),
  );
  const names = new Set([
    ...sources.runs.flatMap(pilotsIn),
    ...duels.flatMap((it) => [it.pilot, it.opponent]),
  ]);
  const compares = sources.runs.filter((run): run is CompareRun => run.kind === 'compare');
  const ranked = [...ratings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  const sheets = [...names].map((id): PilotSheet => {
    const own = duels
      .filter((it) => it.pilot === id || it.opponent === id)
      .map((it) => sideOf(it, id));
    const record = sumTallies(own);
    const results = compares.flatMap((run) =>
      run.report.pilotResults.filter((it) => it.pilot === id),
    );
    const reviews = sources.blunders.flatMap(({ index }) => {
      const review = index.get(id);
      return review === undefined ? [] : [review];
    });
    const decisions = reviews.reduce((sum, it) => sum + it.decisions, 0);
    const rank = ranked.findIndex(([name]) => name === id);
    return {
      id,
      slug: slug(id),
      character: characterOf(id),
      rating: ratings.get(id) ?? null,
      rank: rank === -1 ? null : rank + 1,
      record,
      winRate: record.games === 0 ? null : winRate(record),
      decisionsPerGame: measured(
        results.map((it) => ({ value: it.decisionsPerGame, over: it.games })),
      ),
      costPerGame: measured(
        results.map((it) => ({
          value: it.games === 0 ? 0 : it.costUsd / it.games,
          over: it.games,
        })),
      ),
      blundersPer100:
        decisions === 0
          ? null
          : {
              value: (reviews.reduce((sum, it) => sum + it.blunders, 0) / decisions) * 100,
              over: decisions,
            },
      duels: own,
      runs: sources.runs
        .filter((run) => pilotsIn(run).includes(id))
        .sort((a, b) => startedAt(b).localeCompare(startedAt(a))),
    };
  });
  return sheets.sort(
    (a, b) =>
      (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY) ||
      a.id.localeCompare(b.id),
  );
}
