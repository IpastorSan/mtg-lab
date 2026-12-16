/**
 * Benchmark runs on disk, and what each came to.
 *
 * A run is a directory under one of two roots, and its shape says its kind:
 *
 * - **a pilot comparison** has a `summary.json` with `pairs` in it, and its
 *   games under `games/<pilot>-vs-<pilot>/<deck>--<opponent>/` — `arena compare`;
 * - **a deck run** has one directory per opponent, each with a match
 *   `summary.json`, a `support-report.json` and its games — `arena run` (which
 *   adds a `run.json`), `mtg-engine run-match`, and under the simulations root
 *   `simulate_deck`'s last run of each deck.
 *
 * Game files are gitignored, so a run may come with none of them: every number
 * that needs them (turn-limit draws, the game lists) says "not on disk" rather
 * than zero. Files are read through {@link readCached}, so a page visit
 * re-reads only what changed since the last one.
 *
 * No `server-only` marker: the roots are passed in, and the unit tests pass the
 * committed fixtures.
 */

import { readdirSync, statSync, type Stats } from 'node:fs';
import { join } from 'node:path';

import { readCached } from '../file-cache';
import type { GameSummary } from '../replay/game-file';
import { gameSummaryOf } from '../replay/read-summary';
import {
  isComparison,
  parseComparison,
  parseMatchSummary,
  parseRunFacts,
  parseSupportReport,
  slug,
  sumTallies,
  winRateMatrix,
  type Comparison,
  type MatchSummary,
  type MatrixCell,
  type StrippedCard,
  type SupportReport,
  type Tally,
} from './report';

/** Where runs are read from: `data/benchmarks` and the deck builder's simulations. */
export interface RunRoots {
  readonly benchmarks: string;
  readonly simulations: string;
}

export type RunSource = keyof RunRoots;

const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const GAME_FILE = /^game-(\d+)\.json$/;
/** The URL segment that puts a run under the simulations root. */
const SIMULATIONS = 'simulations';

/** A run's address: where it lives, and its URL under `/benchmarks/`. */
export interface RunRef {
  readonly source: RunSource;
  readonly name: string;
  /** The URL segments under `/benchmarks/`. */
  readonly segments: readonly string[];
}

function refOf(source: RunSource, name: string): RunRef {
  return { source, name, segments: source === 'simulations' ? [SIMULATIONS, name] : [name] };
}

/** One deck against one opponent, and where its games are. */
export interface Matchup extends Tally {
  readonly deck: string;
  readonly opponent: string;
  readonly pilot: string;
  readonly opponentPilot: string;
  readonly meanTurns: number;
  readonly costUsd: number;
  /** Copies each side played without; `null` when nothing says. */
  readonly dropped: { readonly deck: number; readonly opponent: number } | null;
  /** Games that ended as a draw at the turn limit; `null` when the games are not on disk. */
  readonly turnLimitDraws: number | null;
  /** The URL segments of its game list under `/benchmarks/`. */
  readonly segments: readonly string[];
}

/** A pilot comparison, ready to draw. */
export interface CompareRun {
  readonly kind: 'compare';
  readonly ref: RunRef;
  readonly report: Comparison;
  readonly matrix: MatrixCell[][];
  /** The matches, one group per pilot pair, in the report's pair order. */
  readonly groups: readonly {
    readonly pilots: readonly [string, string];
    readonly matchups: readonly Matchup[];
  }[];
  /** Run on partial decks: the numbers compare pilots, they do not measure decks. */
  readonly smokeTest: boolean;
}

/** A deck against a list of opponents, ready to draw. */
export interface DeckRun {
  readonly kind: 'deck';
  readonly ref: RunRef;
  readonly deck: string;
  readonly pilot: string;
  readonly opponentPilot: string;
  readonly seed: string;
  readonly turnLimit: number;
  readonly cardsHash: string;
  readonly startedAt: string | null;
  readonly total: Tally;
  readonly meanTurns: number;
  readonly turnLimitDraws: number | null;
  readonly costUsd: number;
  readonly matchups: readonly Matchup[];
  /** What the deck itself played without. */
  readonly stripped: readonly StrippedCard[];
  /** A deck on either side was not whole. */
  readonly smokeTest: boolean;
  /** Opponent directories that could not be read, and why. */
  readonly problems: readonly string[];
}

export type Run = CompareRun | DeckRun;

/** One game of a matchup. */
export interface GameRow {
  readonly index: number;
  /** The path under `/replays/`. */
  readonly replayPath: string;
  readonly summary: GameSummary | null;
  readonly problem: string | null;
  /** From the matchup's deck's side. */
  readonly outcome: 'won' | 'lost' | 'drawn' | null;
}

/** A matchup and its games. */
export interface MatchupGames {
  readonly kind: 'matchup';
  readonly run: Run;
  readonly matchup: Matchup;
  readonly games: readonly GameRow[];
}

/** A run in the index. */
export interface RunListing {
  readonly ref: RunRef;
  readonly kind: 'compare' | 'deck';
  /** The pilots for a comparison, the deck for a deck run. */
  readonly title: string;
  readonly detail: string;
  /** ISO 8601, when anything says. */
  readonly startedAt: string | null;
  readonly games: number;
  readonly costUsd: number;
  readonly smokeTest: boolean;
  /** What is missing from it, in a phrase; `null` for a whole run. */
  readonly incomplete: string | null;
}

/** A run that could not be read, and why. */
export interface RunProblem {
  readonly ref: RunRef;
  readonly problem: string;
}

// --- The filesystem -------------------------------------------------------------

function subdirectories(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && SEGMENT.test(entry.name))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function gameFiles(dir: string): { index: number; file: string }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      const match = GAME_FILE.exec(name);
      return match === null ? [] : [{ index: Number(match[1]), file: join(dir, name) }];
    })
    .sort((a, b) => a.index - b.index);
}

function rootOf(roots: RunRoots, source: RunSource): string {
  return roots[source];
}

// --- Games ----------------------------------------------------------------------

function outcomeOf(summary: GameSummary, deck: string): GameRow['outcome'] {
  if (summary.winner === null) return 'drawn';
  // A mirror counts as seat zero, as the arena's own summary counts it.
  const seat = summary.decks[0] === deck ? 0 : 1;
  return summary.winner === seat ? 'won' : 'lost';
}

/** The games of a match directory, from `deck`'s side. */
function gamesIn(
  source: RunSource,
  root: string,
  relative: readonly string[],
  deck: string,
): GameRow[] {
  return gameFiles(join(root, ...relative)).map(({ index, file }) => {
    const summary = gameSummaryOf(file);
    const read = typeof summary === 'string' ? null : summary;
    return {
      index,
      replayPath: [source, ...relative, `game-${String(index)}`].join('/'),
      summary: read,
      problem: typeof summary === 'string' ? summary : null,
      outcome: read === null ? null : outcomeOf(read, deck),
    };
  });
}

/** Turn-limit draws, when every game that finished is on disk to count them. */
function turnLimitDraws(tally: Tally, games: readonly GameRow[]): number | null {
  const read = games.flatMap((game) => (game.summary === null ? [] : [game.summary]));
  if (tally.games - tally.failed === 0 || read.length < tally.games - tally.failed) return null;
  return read.filter((game) => game.winner === null && game.reason === 'turnLimit').length;
}

// --- Comparisons ----------------------------------------------------------------

function compareMatchups(ref: RunRef, report: Comparison): CompareRun['groups'] {
  return report.pairs.map((pair) => {
    const pairDir = pair.pilots.join('-vs-');
    const matchups = report.matches
      .filter((row) => row.pilot === pair.pilots[0] && row.opponentPilot === pair.pilots[1])
      .map((row): Matchup => {
        const known = (deck: string): number | undefined => report.droppedCards[deck];
        const dropped =
          report.allowPartial || known(row.deck) !== undefined
            ? { deck: known(row.deck) ?? 0, opponent: known(row.opponent) ?? 0 }
            : null;
        return {
          ...row,
          dropped,
          turnLimitDraws: null,
          segments: [...ref.segments, pairDir, `${slug(row.deck)}--${slug(row.opponent)}`],
        };
      });
    return { pilots: pair.pilots, matchups };
  });
}

function compareRun(ref: RunRef, report: Comparison): CompareRun {
  return {
    kind: 'compare',
    ref,
    report,
    matrix: winRateMatrix(report),
    groups: compareMatchups(ref, report),
    smokeTest: report.allowPartial && Object.values(report.droppedCards).some((n) => n > 0),
  };
}

// --- Deck runs ------------------------------------------------------------------

interface OpponentDir {
  readonly name: string;
  readonly summary: MatchSummary;
  readonly support: SupportReport | null;
}

function droppedOf(support: SupportReport | null, deck: string): number | null {
  const found = support?.decks.find((it) => it.deck === deck);
  return found === undefined ? null : found.stripped.reduce((sum, card) => sum + card.count, 0);
}

function deckRun(roots: RunRoots, ref: RunRef, withGames: boolean): DeckRun | null {
  const root = rootOf(roots, ref.source);
  const dir = join(root, ref.name);
  const opponents: OpponentDir[] = [];
  const problems: string[] = [];
  for (const name of subdirectories(dir)) {
    const summaryFile = join(dir, name, 'summary.json');
    const summary = readCached(summaryFile, 'match-summary', parseMatchSummary);
    if (typeof summary === 'string') {
      // A directory with no summary is not a match (a deck builder's scratch,
      // a comparison's `games/`); one with a broken summary is worth saying.
      if (statOf(summaryFile) !== null) problems.push(`${name}: ${summary}`);
      continue;
    }
    const support = readCached(
      join(dir, name, 'support-report.json'),
      'support',
      parseSupportReport,
    );
    opponents.push({ name, summary, support: typeof support === 'string' ? null : support });
  }
  const first = opponents[0];
  if (first === undefined) return null;

  const matchups = opponents.map(({ name, summary, support }): Matchup => {
    const games = withGames ? gamesIn(ref.source, root, [ref.name, name], summary.deck) : [];
    const deckDropped = droppedOf(support, summary.deck);
    const opponentDropped = droppedOf(support, summary.opponent);
    return {
      ...summary,
      dropped:
        deckDropped === null && opponentDropped === null
          ? null
          : { deck: deckDropped ?? 0, opponent: opponentDropped ?? 0 },
      turnLimitDraws: withGames ? turnLimitDraws(summary, games) : null,
      segments: [...ref.segments, name],
    };
  });

  const total = sumTallies(matchups);
  const finished = matchups.reduce((sum, it) => sum + it.games - it.failed, 0);
  const counted = matchups.map((it) => it.turnLimitDraws);
  const facts = readCached(join(dir, 'run.json'), 'run-facts', parseRunFacts);
  const supports = opponents.flatMap((it) => (it.support === null ? [] : [it.support]));
  return {
    kind: 'deck',
    ref,
    deck: first.summary.deck,
    pilot: first.summary.pilot,
    opponentPilot: first.summary.opponentPilot,
    seed: runSeed(first.summary),
    turnLimit: first.summary.turnLimit,
    cardsHash: first.summary.cardsHash,
    startedAt: (typeof facts === 'string' ? null : facts.startedAt) ?? dateOf(ref.name, dir),
    total,
    meanTurns:
      finished === 0
        ? 0
        : matchups.reduce((sum, it) => sum + it.meanTurns * (it.games - it.failed), 0) / finished,
    turnLimitDraws: counted.every((it) => it !== null)
      ? counted.reduce((sum, it) => sum + it, 0)
      : null,
    costUsd: matchups.reduce((sum, it) => sum + it.costUsd, 0),
    matchups,
    stripped: first.support?.decks.find((it) => it.deck === first.summary.deck)?.stripped ?? [],
    smokeTest: supports.some((support) => support.decks.some((deck) => !deck.runnable)),
    problems,
  };
}

function statOf(file: string): Stats | null {
  try {
    return statSync(file);
  } catch {
    return null;
  }
}

/**
 * The run's seed. Every writer names a match's seed after the run's and the
 * opponent (`benchmark-cat-attack`, `deckbuilder-cat-attack`), so the run's is
 * what is left without the opponent; a seed that does not follow it is shown whole.
 */
function runSeed(summary: MatchSummary): string {
  const suffix = `-${slug(summary.opponent)}`;
  return summary.seed.endsWith(suffix) ? summary.seed.slice(0, -suffix.length) : summary.seed;
}

/** A run's date from its name (`2026-12-15-pilots`), or else when its directory last changed. */
function dateOf(name: string, dir: string): string | null {
  const named = /^(\d{4}-\d{2}-\d{2})/.exec(name);
  if (named?.[1] !== undefined) return named[1];
  const stats = statOf(dir);
  return stats === null ? null : stats.mtime.toISOString();
}

// --- Reading a run --------------------------------------------------------------

/**
 * The run at `ref`, or `null` when there is none there, or the sentence saying
 * why its summary cannot be read. `withGames` reads the game files a deck run
 * needs for its turn-limit draws; the index does without.
 */
function runAt(roots: RunRoots, ref: RunRef, withGames: boolean): Run | string | null {
  const summaryFile = join(rootOf(roots, ref.source), ref.name, 'summary.json');
  const comparison = readCached(summaryFile, 'comparison', (value) =>
    isComparison(value) ? parseComparison(value) : null,
  );
  if (typeof comparison === 'string') {
    if (statOf(summaryFile) !== null) return comparison;
  } else if (comparison !== null) {
    return compareRun(ref, comparison);
  }
  return deckRun(roots, ref, withGames);
}

function listing(run: Run): RunListing {
  if (run.kind === 'compare') {
    const { report } = run;
    const games = report.pairs.reduce((sum, pair) => sum + pair.games, 0);
    return {
      ref: run.ref,
      kind: 'compare',
      title: report.pilots.join(' · '),
      detail: `${String(report.decks.length)} decks, every ordered pair`,
      startedAt: report.startedAt,
      games,
      costUsd: report.totalCostUsd,
      smokeTest: run.smokeTest,
      incomplete:
        report.skippedMatches === 0
          ? null
          : `${String(report.skippedMatches)} ${report.skippedMatches === 1 ? 'match' : 'matches'} not played`,
    };
  }
  const opponents = run.matchups.length;
  return {
    ref: run.ref,
    kind: 'deck',
    title: run.deck,
    detail: `${run.pilot} vs ${run.opponentPilot}, ${String(opponents)} ${opponents === 1 ? 'opponent' : 'opponents'}`,
    startedAt: run.startedAt,
    games: run.total.games,
    costUsd: run.costUsd,
    smokeTest: run.smokeTest,
    incomplete:
      run.total.failed === 0
        ? null
        : `${String(run.total.failed)} ${run.total.failed === 1 ? 'game' : 'games'} did not finish`,
  };
}

/** Every run under both roots, newest first; the ones that cannot be read, apart. */
export function listRuns(roots: RunRoots): { runs: RunListing[]; problems: RunProblem[] } {
  const runs: RunListing[] = [];
  const problems: RunProblem[] = [];
  for (const source of ['benchmarks', 'simulations'] as const) {
    for (const name of subdirectories(rootOf(roots, source))) {
      const ref = refOf(source, name);
      const run = runAt(roots, ref, false);
      if (typeof run === 'string') problems.push({ ref, problem: run });
      else if (run !== null) runs.push(listing(run));
    }
  }
  runs.sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
  return { runs, problems };
}

/**
 * What `/benchmarks/<segments>` shows: a run, one matchup's games, nothing
 * (`null`), or the sentence saying why the run cannot be read.
 */
export function readBenchmark(
  roots: RunRoots,
  segments: readonly string[],
): Run | MatchupGames | string | null {
  if (segments.length === 0 || !segments.every((segment) => SEGMENT.test(segment))) return null;
  const [head, ...tail] = segments;
  const [source, name, rest] =
    head === SIMULATIONS
      ? (['simulations', tail[0], tail.slice(1)] as const)
      : (['benchmarks', head, tail] as const);
  if (name === undefined) return null;

  const run = runAt(roots, refOf(source, name), rest.length === 0);
  if (run === null || typeof run === 'string' || rest.length === 0) return run;

  // A comparison keeps its matches under `games/<pair>/<match>`, a deck run
  // under `<opponent>`; the URL is the same path without the `games/`.
  const [matchups, gameDir] =
    run.kind === 'compare'
      ? [run.groups.flatMap((group) => group.matchups), [name, 'games', ...rest]]
      : [run.matchups, [name, ...rest]];
  const depth = run.kind === 'compare' ? 2 : 1;
  const matchup = matchups.find(
    (it) => rest.length === depth && it.segments.slice(-depth).join('/') === rest.join('/'),
  );
  if (matchup === undefined) return null;
  const games = gamesIn(source, rootOf(roots, source), gameDir, matchup.deck);
  return {
    kind: 'matchup',
    run,
    matchup: { ...matchup, turnLimitDraws: turnLimitDraws(matchup, games) },
    games,
  };
}
