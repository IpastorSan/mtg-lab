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
 * A directory that is neither is read as a **group** of runs one level down —
 * `2026-12-16-starters/<deck>/` (a deck run per starter) or
 * `2026-12-16-blunders/<run>/` (a comparison per annotated run) — and each of
 * those is addressed as `<group>/<run>`.
 *
 * Game files are gitignored, so a run may come with none of them: every number
 * that needs them (turn-limit draws, the game lists) says "not on disk" rather
 * than zero. Files are read through {@link readCached}, so a page visit
 * re-reads only what changed since the last one.
 *
 * No `server-only` marker: the roots are passed in, and the unit tests pass the
 * committed fixtures.
 */

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { readCached } from '../file-cache';
import type { GameSummary } from '../replay/game-file';
import { GAME_FILE, PATH_SEGMENT, gameSummaryOf } from '../replay/read-summary';
import {
  deckPairsOf,
  gamesOf,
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

/** The URL segment that puts a run under the simulations root. */
const SIMULATIONS = 'simulations';

/** A run's address: where it lives, and its URL under `/benchmarks/`. */
export interface RunRef {
  readonly source: RunSource;
  readonly name: string;
  /** The URL segments under `/benchmarks/`. */
  readonly segments: readonly string[];
}

/** `name` is a directory under the root, or `group/run` for a run one level down. */
function refOf(source: RunSource, name: string): RunRef {
  const parts = name.split('/');
  return { source, name, segments: source === 'simulations' ? [SIMULATIONS, ...parts] : parts };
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

/** The directories under `dir` a URL can name, sorted; none when it cannot be read. */
export function subdirectories(dir: string): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && PATH_SEGMENT.test(entry.name))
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
  const root = roots[ref.source];
  const dir = join(root, ref.name);
  const opponents: OpponentDir[] = [];
  const problems: string[] = [];
  for (const name of subdirectories(dir)) {
    const summaryFile = join(dir, name, 'summary.json');
    const summary = readCached(summaryFile, 'match-summary', parseMatchSummary);
    // A directory with no summary is not a match (a deck builder's scratch,
    // a comparison's `games/`); one with a broken summary is worth saying.
    if (summary === null) continue;
    if (typeof summary === 'string') {
      problems.push(`${name}: ${summary}`);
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
    seed: (typeof facts === 'string' ? null : facts?.seed) ?? runSeed(first.summary),
    turnLimit: first.summary.turnLimit,
    cardsHash: first.summary.cardsHash,
    startedAt: (typeof facts === 'string' ? null : facts?.startedAt) ?? dateOf(ref.name, dir),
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

/**
 * The run's seed when no `run.json` says it. Every writer names a match's seed after the run's and the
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
  try {
    return statSync(dir).mtime.toISOString();
  } catch {
    return null;
  }
}

// --- Reading a run --------------------------------------------------------------

/**
 * The run at `ref`, or `null` when there is none there, or the sentence saying
 * why its summary cannot be read. `withGames` reads the game files a deck run
 * needs for its turn-limit draws; the index does without.
 */
function runAt(roots: RunRoots, ref: RunRef, withGames: boolean): Run | string | null {
  const comparison = readCached(
    join(roots[ref.source], ref.name, 'summary.json'),
    'comparison',
    (value) => (isComparison(value) ? parseComparison(value) : null),
  );
  if (typeof comparison === 'string') return comparison;
  return comparison === null ? deckRun(roots, ref, withGames) : compareRun(ref, comparison);
}

/** When a run started, when anything says. */
export function startedAtOf(run: Run): string | null {
  return run.kind === 'compare' ? run.report.startedAt : run.startedAt;
}

/** `1 game`, `3 games`. */
export function plural(count: number, one: string, many: string): string {
  return `${String(count)} ${count === 1 ? one : many}`;
}

/** How far a run that stopped short got: what is missing, games done and planned. */
export interface Shortfall {
  readonly reason: string;
  readonly done: number;
  readonly planned: number;
}

/**
 * What a run did not play, or `null` for a whole run. A comparison plans every
 * ordered deck pair for every pilot pair at the pair's `gamesPerDeckPair`, and
 * has done the games it counted; a deck run plans the games its summaries
 * count, and has done the ones that finished.
 */
export function shortfallOf(run: Run): Shortfall | null {
  if (run.kind === 'compare') {
    const { report } = run;
    const all = deckPairsOf(report);
    const planned = report.pairs.reduce((sum, it) => sum + all * it.gamesPerDeckPair, 0);
    const done = gamesOf(report);
    if (report.skippedMatches === 0 && done >= planned) return null;
    return {
      reason:
        report.skippedMatches > 0
          ? `${plural(report.skippedMatches, 'match', 'matches')} not played`
          : `${plural(planned - done, 'game', 'games')} not played`,
      done,
      planned,
    };
  }
  const { failed, games } = run.total;
  if (failed === 0) return null;
  return {
    reason: `${plural(failed, 'game', 'games')} did not finish`,
    done: games - failed,
    planned: games,
  };
}

/** A run as the index lists it: title, detail, games, cost and what is missing. */
export function listing(run: Run): RunListing {
  const incomplete = shortfallOf(run)?.reason ?? null;
  const startedAt = startedAtOf(run);
  if (run.kind === 'compare') {
    const { report } = run;
    return {
      ref: run.ref,
      kind: 'compare',
      title: report.pilots.join(' · '),
      detail: `${String(report.decks.length)} decks, every ordered pair`,
      startedAt,
      games: gamesOf(report),
      costUsd: report.totalCostUsd,
      smokeTest: run.smokeTest,
      incomplete,
    };
  }
  return {
    ref: run.ref,
    kind: 'deck',
    title: run.deck,
    detail: `${run.pilot} vs ${run.opponentPilot}, ${plural(run.matchups.length, 'opponent', 'opponents')}`,
    startedAt,
    games: run.total.games,
    costUsd: run.costUsd,
    smokeTest: run.smokeTest,
    incomplete,
  };
}

/**
 * Every run under both roots, read whole but without its games — a group's runs
 * in place of the group — and the ones that cannot be read, apart.
 */
export function allRuns(roots: RunRoots): { runs: Run[]; problems: RunProblem[] } {
  const runs: Run[] = [];
  const problems: RunProblem[] = [];
  const visit = (ref: RunRef, nested: boolean): void => {
    const run = runAt(roots, ref, false);
    if (typeof run === 'string') problems.push({ ref, problem: run });
    else if (run !== null) runs.push(run);
    else if (!nested) {
      for (const child of subdirectories(join(roots[ref.source], ref.name))) {
        visit(refOf(ref.source, `${ref.name}/${child}`), true);
      }
    }
  };
  for (const source of ['benchmarks', 'simulations'] as const) {
    for (const name of subdirectories(roots[source])) visit(refOf(source, name), false);
  }
  return { runs, problems };
}

/** Every run under both roots, newest first; the ones that cannot be read, apart. */
export function listRuns(roots: RunRoots): { runs: RunListing[]; problems: RunProblem[] } {
  const { runs, problems } = allRuns(roots);
  return { runs: listingsOf(runs), problems };
}

/** The index's rows for runs already read, newest first. */
export function listingsOf(runs: readonly Run[]): RunListing[] {
  return runs.map(listing).sort((a, b) => (b.startedAt ?? '').localeCompare(a.startedAt ?? ''));
}

/**
 * A run's summaries without its games — what the index reads — for a caller
 * that wants a run's totals and not its per-game numbers: the loadout's last
 * simulation line, drawn on every deck edit. Only the source's own root is
 * read, so that is the one root it takes.
 */
export function readRunSummary(source: RunSource, root: string, name: string): Run | string | null {
  if (!PATH_SEGMENT.test(name)) return null;
  return runAt({ benchmarks: root, simulations: root }, refOf(source, name), false);
}

/**
 * What `/benchmarks/<segments>` shows: a run, one matchup's games, nothing
 * (`null`), or the sentence saying why the run cannot be read.
 */
export function readBenchmark(
  roots: RunRoots,
  segments: readonly string[],
): Run | MatchupGames | string | null {
  if (segments.length === 0 || !segments.every((segment) => PATH_SEGMENT.test(segment)))
    return null;
  const [head, ...tail] = segments;
  const [source, top, after] =
    head === SIMULATIONS
      ? (['simulations', tail[0], tail.slice(1)] as const)
      : (['benchmarks', head, tail] as const);
  if (top === undefined) return null;

  // A run at the top, or else a group's run one segment deeper.
  let rest: readonly string[] = after;
  let run = runAt(roots, refOf(source, top), rest.length === 0);
  const [child, ...below] = after;
  if (run === null && child !== undefined) {
    rest = below;
    run = runAt(roots, refOf(source, `${top}/${child}`), rest.length === 0);
  }
  if (run === null || typeof run === 'string' || rest.length === 0) return run;

  // A comparison keeps its matches under `games/<pair>/<match>`, a deck run
  // under `<opponent>`; the URL is the same path without the `games/`.
  const name = run.ref.name;
  const [matchups, gameDir] =
    run.kind === 'compare'
      ? [run.groups.flatMap((group) => group.matchups), [name, 'games', ...rest]]
      : [run.matchups, [name, ...rest]];
  const depth = run.kind === 'compare' ? 2 : 1;
  const matchup = matchups.find(
    (it) => rest.length === depth && it.segments.slice(-depth).join('/') === rest.join('/'),
  );
  if (matchup === undefined) return null;
  const games = gamesIn(source, roots[source], gameDir, matchup.deck);
  return {
    kind: 'matchup',
    run,
    matchup: { ...matchup, turnLimitDraws: turnLimitDraws(matchup, games) },
    games,
  };
}
