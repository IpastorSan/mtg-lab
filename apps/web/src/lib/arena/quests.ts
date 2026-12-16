/**
 * Quests and campaigns: the Arena's two readings of a run besides the duels.
 *
 * - A **quest** is a run that did not play everything it set out to: a
 *   comparison that stopped early (`skippedMatches`, `stoppedBecause` — MTG-47's
 *   `--resume` plays the rest) or a deck run with games that never finished.
 * - A **campaign** is a deck run read as a deck against a line of bosses, one
 *   per opponent, each defeated when the deck won more games than it lost.
 *
 * Pure: the runs come in already read.
 */

import type { DeckRun, Run, RunRef } from '../benchmarks/read';
import { slug, winRate, type Tally } from '../benchmarks/report';

/** A run that is not finished, and how far it got. */
export interface Quest {
  readonly ref: RunRef;
  readonly kind: Run['kind'];
  /** The pilots of a comparison, the deck of a deck run. */
  readonly title: string;
  /** What is missing, in a phrase. */
  readonly reason: string;
  /** Why it stopped, when the run says. */
  readonly stoppedBecause: string | null;
  readonly done: number;
  readonly planned: number;
  readonly costUsd: number;
}

function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/**
 * The runs that are partial or interrupted, in the order given.
 *
 * A comparison plans every ordered deck pair for every pilot pair, at the
 * pair's `gamesPerDeckPair`; what it has done is the games it counted. A deck
 * run plans the games its summaries count; done is those that finished.
 */
export function questsOf(runs: readonly Run[]): Quest[] {
  return runs.flatMap((run): Quest[] => {
    if (run.kind === 'compare') {
      const { report } = run;
      const allDeckPairs = report.decks.length * (report.decks.length - 1);
      const planned = report.pairs.reduce((sum, it) => sum + allDeckPairs * it.gamesPerDeckPair, 0);
      const done = report.pairs.reduce((sum, it) => sum + it.games, 0);
      if (report.skippedMatches === 0 && done >= planned) return [];
      return [
        {
          ref: run.ref,
          kind: 'compare',
          title: report.pilots.join(' · '),
          reason:
            report.skippedMatches > 0
              ? `${plural(report.skippedMatches, 'match', 'matches')} not played`
              : `${plural(planned - done, 'game', 'games')} not played`,
          stoppedBecause: report.stoppedBecause,
          done,
          planned,
          costUsd: report.totalCostUsd,
        },
      ];
    }
    if (run.total.failed === 0) return [];
    return [
      {
        ref: run.ref,
        kind: 'deck',
        title: run.deck,
        reason: `${plural(run.total.failed, 'game', 'games')} did not finish`,
        stoppedBecause: null,
        done: run.total.games - run.total.failed,
        planned: run.total.games,
        costUsd: run.costUsd,
      },
    ];
  });
}

/** One opponent of a campaign. */
export interface Boss {
  readonly name: string;
  /** The emblem's name: `emblem-<slug>`. */
  readonly slug: string;
  readonly tally: Tally;
  readonly winRate: number;
  /** The deck won more games than it lost against it. */
  readonly defeated: boolean;
  /** The matchup page. */
  readonly segments: readonly string[];
}

export interface Campaign {
  readonly ref: RunRef;
  readonly deck: string;
  readonly pilot: string;
  readonly opponentPilot: string;
  readonly startedAt: string | null;
  readonly total: Tally;
  readonly bosses: readonly Boss[];
}

export function campaignOf(run: DeckRun): Campaign {
  return {
    ref: run.ref,
    deck: run.deck,
    pilot: run.pilot,
    opponentPilot: run.opponentPilot,
    startedAt: run.startedAt,
    total: run.total,
    bosses: run.matchups.map((it) => ({
      name: it.opponent,
      slug: slug(it.opponent),
      tally: it,
      winRate: winRate(it),
      defeated: it.wins > it.losses,
      segments: it.segments,
    })),
  };
}

/**
 * Every deck run as a campaign: the newest first, the benchmarks before the
 * deck builder's simulations, then by deck name.
 */
export function campaignsOf(runs: readonly Run[]): Campaign[] {
  return runs
    .filter((run): run is DeckRun => run.kind === 'deck')
    .map(campaignOf)
    .sort(
      (a, b) =>
        (b.startedAt ?? '').slice(0, 10).localeCompare((a.startedAt ?? '').slice(0, 10)) ||
        a.ref.source.localeCompare(b.ref.source) ||
        a.deck.localeCompare(b.deck),
    );
}
