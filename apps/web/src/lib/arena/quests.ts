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

import {
  shortfallOf,
  type DeckRun,
  type Run,
  type RunRef,
  type Shortfall,
} from '../benchmarks/read';
import { slug, winRate, type Tally } from '../benchmarks/report';

/** A run that is not finished, how far it got and what it has cost. */
export interface Quest extends Shortfall {
  readonly ref: RunRef;
  /** The pilots of a comparison, the deck of a deck run. */
  readonly title: string;
  /** Why it stopped, when the run says. */
  readonly stoppedBecause: string | null;
  readonly costUsd: number;
}

/** The runs that are partial or interrupted (`shortfallOf`), in the order given. */
export function questsOf(runs: readonly Run[]): Quest[] {
  return runs.flatMap((run): Quest[] => {
    const shortfall = shortfallOf(run);
    if (shortfall === null) return [];
    return [
      run.kind === 'compare'
        ? {
            ...shortfall,
            ref: run.ref,
            title: run.report.pilots.join(' · '),
            stoppedBecause: run.report.stoppedBecause,
            costUsd: run.report.totalCostUsd,
          }
        : {
            ...shortfall,
            ref: run.ref,
            title: run.deck,
            stoppedBecause: null,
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

function campaignOf(run: DeckRun): Campaign {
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
