/**
 * The benchmark files, as the app reads them.
 *
 * Two writers make them, and both are only ever read here:
 *
 * - `arena compare` writes a {@link Comparison} — `summary.json` with
 *   `pairs`, `pilotResults` and a row per match (`ComparisonReport` in
 *   `packages/arena/src/compare.ts`);
 * - `arena run`, `mtg-engine run-match` and the deck builder's `simulate_deck`
 *   write one directory per opponent holding a {@link MatchSummary}
 *   (`packages/arena/src/summary.ts`, the Rust runner writes the same shape)
 *   and a {@link SupportReport} (what the decks had to drop).
 *
 * The shapes are restated rather than imported so the app does not depend on
 * the orchestrator, and every field is checked on the way in: a file from a
 * newer writer that lost a field fails with a sentence naming it rather than
 * drawing a NaN.
 *
 * Pure functions only — no filesystem — so this is what the unit tests hold.
 */

/** Wins, losses and draws from one side, and the games that never finished. */
export interface Tally {
  readonly games: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly failed: number;
}

/** One pilot pair over every deck pair; counts from the first pilot's side. */
export interface PairResult extends Tally {
  readonly pilots: readonly [string, string];
  readonly deckPairs: number;
  readonly gamesPerDeckPair: number;
  readonly winRate: number;
  readonly meanTurns: number;
  readonly turnLimitGames: number;
}

/** One pilot over every game it sat in. */
export interface PilotResult {
  readonly pilot: string;
  readonly games: number;
  readonly decisionsPerGame: number;
  readonly callsPerGame: number;
  /** `null` for a pilot that never calls a model. */
  readonly meanLatencyMs: number | null;
  readonly costUsd: number;
  readonly costPerGameUsd: number;
  readonly fallbacks: number;
  readonly concessions: number;
}

/** One match of a comparison: `pilot` flew `deck`, `opponentPilot` flew `opponent`. */
export interface MatchRow extends Tally {
  readonly pilot: string;
  readonly opponentPilot: string;
  readonly deck: string;
  readonly opponent: string;
  readonly meanTurns: number;
  readonly costUsd: number;
}

/** What `arena compare` wrote. */
export interface Comparison {
  readonly decks: readonly string[];
  readonly pilots: readonly string[];
  readonly seed: string;
  readonly turnLimit: number;
  readonly allowPartial: boolean;
  readonly cardsHash: string;
  readonly droppedCards: Readonly<Record<string, number>>;
  readonly startedAt: string;
  readonly totalCostUsd: number;
  readonly skippedMatches: number;
  readonly stoppedBecause: string | null;
  readonly pairs: readonly PairResult[];
  readonly pilotResults: readonly PilotResult[];
  readonly matches: readonly MatchRow[];
  /** `arena annotate`'s blunder index, per pilot reviewed; `null` for a run never annotated. */
  readonly blunders: BlunderIndex | null;
}

/** One pilot's review: decisions looked at, and the blunders found in them (every severity). */
export interface PilotBlunders {
  readonly decisions: number;
  readonly blunders: number;
}

export type BlunderIndex = ReadonlyMap<string, PilotBlunders>;

/** One match of a deck against one opponent. */
export interface MatchSummary extends Tally {
  readonly deck: string;
  readonly opponent: string;
  readonly pilot: string;
  readonly opponentPilot: string;
  readonly seed: string;
  readonly meanTurns: number;
  readonly costUsd: number;
  readonly cardsHash: string;
  readonly turnLimit: number;
}

/** A card a deck played without, and how many copies. */
export interface StrippedCard {
  readonly name: string;
  readonly count: number;
}

/** What each deck of a match had to drop to be played. */
export interface SupportReport {
  readonly decks: readonly {
    readonly deck: string;
    readonly runnable: boolean;
    readonly stripped: readonly StrippedCard[];
  }[];
}

/** `arena run`'s `run.json`: the run's own seed and when it started, which no match summary says. */
export interface RunFacts {
  readonly seed: string | null;
  readonly startedAt: string | null;
}

// --- Checking -----------------------------------------------------------------

export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function object(value: unknown, what: string): Json {
  if (!isRecord(value)) throw new Error(`${what} is not a JSON object`);
  return value;
}

export function num(record: Json, key: string, what: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${what} has no number \`${key}\``);
  }
  return value;
}

export function text(record: Json, key: string, what: string): string {
  const value = record[key];
  if (typeof value !== 'string') throw new Error(`${what} has no string \`${key}\``);
  return value;
}

function list(record: Json, key: string, what: string): unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) throw new Error(`${what} has no list \`${key}\``);
  return value;
}

function strings(record: Json, key: string, what: string): string[] {
  return list(record, key, what).map((item) => {
    if (typeof item !== 'string') throw new Error(`${what}'s \`${key}\` holds a non-string`);
    return item;
  });
}

export function tally(record: Json, what: string): Tally {
  return {
    games: num(record, 'games', what),
    wins: num(record, 'wins', what),
    losses: num(record, 'losses', what),
    draws: num(record, 'draws', what),
    failed: num(record, 'failed', what),
  };
}

/**
 * The `blunders` index `arena annotate` writes into a comparison
 * (`packages/arena/src/annotate.ts`): per pilot, the decisions reviewed and the
 * blunders found, every severity added up — the `per100.total` the annotator
 * prints, kept as counts so runs can be added together.
 */
function parseBlunderIndex(index: Json): BlunderIndex {
  const pilots = object(index['pilots'], 'the blunder index’s pilots');
  return new Map(
    Object.entries(pilots).map(([pilot, entry]) => {
      const what = `the blunder index for ${pilot}`;
      const review = object(entry, what);
      const counts = Object.values(object(review['blunders'], `${what}’s blunders`));
      const blunders = counts.reduce<number>(
        (sum, count) => sum + (typeof count === 'number' && Number.isFinite(count) ? count : 0),
        0,
      );
      return [pilot, { decisions: num(review, 'decisions', what), blunders }];
    }),
  );
}

/** Is this `summary.json` a comparison rather than one match? */
export function isComparison(value: unknown): boolean {
  return isRecord(value) && Array.isArray(value['pairs']) && Array.isArray(value['pilotResults']);
}

/** Read `arena compare`'s `summary.json`, or throw saying what is missing. */
export function parseComparison(value: unknown): Comparison {
  const what = 'the comparison';
  const report = object(value, what);
  const dropped = isRecord(report['droppedCards']) ? report['droppedCards'] : {};
  const stopped = report['stoppedBecause'];
  return {
    decks: strings(report, 'decks', what),
    pilots: strings(report, 'pilots', what),
    seed: text(report, 'seed', what),
    turnLimit: num(report, 'turnLimit', what),
    allowPartial: report['allowPartial'] === true,
    cardsHash: text(report, 'cardsHash', what),
    droppedCards: Object.fromEntries(
      Object.entries(dropped).filter((entry): entry is [string, number] => {
        return typeof entry[1] === 'number';
      }),
    ),
    startedAt: text(report, 'startedAt', what),
    totalCostUsd: num(report, 'totalCostUsd', what),
    skippedMatches: num(report, 'skippedMatches', what),
    stoppedBecause: typeof stopped === 'string' ? stopped : null,
    blunders: isRecord(report['blunders']) ? parseBlunderIndex(report['blunders']) : null,
    pairs: list(report, 'pairs', what).map((item, index) => {
      const at = `pair ${String(index + 1)}`;
      const pair = object(item, at);
      const pilots = strings(pair, 'pilots', at);
      if (pilots.length !== 2) throw new Error(`${at} does not name two pilots`);
      return {
        ...tally(pair, at),
        pilots: [pilots[0] ?? '', pilots[1] ?? ''] as const,
        deckPairs: num(pair, 'deckPairs', at),
        gamesPerDeckPair: num(pair, 'gamesPerDeckPair', at),
        winRate: num(pair, 'winRate', at),
        meanTurns: num(pair, 'meanTurns', at),
        turnLimitGames: num(pair, 'turnLimitGames', at),
      };
    }),
    pilotResults: list(report, 'pilotResults', what).map((item, index) => {
      const at = `pilot ${String(index + 1)}`;
      const pilot = object(item, at);
      const latency = pilot['meanLatencyMs'];
      return {
        pilot: text(pilot, 'pilot', at),
        games: num(pilot, 'games', at),
        decisionsPerGame: num(pilot, 'decisionsPerGame', at),
        callsPerGame: num(pilot, 'callsPerGame', at),
        meanLatencyMs: typeof latency === 'number' ? latency : null,
        costUsd: num(pilot, 'costUsd', at),
        costPerGameUsd: num(pilot, 'costPerGameUsd', at),
        fallbacks: num(pilot, 'fallbacks', at),
        concessions: num(pilot, 'concessions', at),
      };
    }),
    matches: list(report, 'matches', what).map((item, index) => {
      const at = `match ${String(index + 1)}`;
      const match = object(item, at);
      return {
        ...tally(match, at),
        pilot: text(match, 'pilot', at),
        opponentPilot: text(match, 'opponentPilot', at),
        deck: text(match, 'deck', at),
        opponent: text(match, 'opponent', at),
        meanTurns: num(match, 'meanTurns', at),
        costUsd: num(match, 'costUsd', at),
      };
    }),
  };
}

/** Read one match's `summary.json`, or throw saying what is missing. */
export function parseMatchSummary(value: unknown): MatchSummary {
  const what = 'the match summary';
  const summary = object(value, what);
  const turns = object(summary['turns'], `${what}'s turns`);
  return {
    ...tally(summary, what),
    deck: text(summary, 'deck', what),
    opponent: text(summary, 'opponent', what),
    pilot: text(summary, 'pilot', what),
    opponentPilot: text(summary, 'opponentPilot', what),
    seed: text(summary, 'seed', what),
    meanTurns: num(turns, 'mean', `${what}'s turns`),
    costUsd: num(summary, 'costUsd', what),
    cardsHash: text(summary, 'cardsHash', what),
    turnLimit: num(summary, 'turnLimit', what),
  };
}

/** Read a `support-report.json`, or throw saying what is missing. */
export function parseSupportReport(value: unknown): SupportReport {
  const what = 'the support report';
  const report = object(value, what);
  return {
    decks: list(report, 'decks', what).map((item, index) => {
      const at = `deck ${String(index + 1)} of the support report`;
      const deck = object(item, at);
      return {
        deck: text(deck, 'deck', at),
        runnable: deck['runnable'] === true,
        stripped: list(deck, 'stripped', at).map((card) => {
          const entry = object(card, `a card ${at} dropped`);
          return {
            name: text(entry, 'name', at),
            count: num(entry, 'count', at),
          };
        }),
      };
    }),
  };
}

/** Read `arena run`'s `run.json` for what the match summaries do not carry. */
export function parseRunFacts(value: unknown): RunFacts {
  const run = object(value, 'run.json');
  const maybe = (key: string): string | null => {
    const value = run[key];
    return typeof value === 'string' ? value : null;
  };
  return { seed: maybe('seed'), startedAt: maybe('startedAt') };
}

// --- Arithmetic ---------------------------------------------------------------

/** Wins over all games, draws and failures in the denominator, as both writers count it. */
export function winRate(tally: Tally): number {
  return tally.games === 0 ? 0 : tally.wins / tally.games;
}

/** Add tallies up. */
export function sumTallies(tallies: readonly Tally[]): Tally {
  return tallies.reduce<Tally>(
    (total, it) => ({
      games: total.games + it.games,
      wins: total.wins + it.wins,
      losses: total.losses + it.losses,
      draws: total.draws + it.draws,
      failed: total.failed + it.failed,
    }),
    { games: 0, wins: 0, losses: 0, draws: 0, failed: 0 },
  );
}

/** One cell of the win-rate matrix: the row pilot against the column pilot. */
export type MatrixCell =
  | { readonly kind: 'self' }
  | { readonly kind: 'unplayed' }
  | {
      readonly kind: 'played';
      /** The row pilot's wins over all games. */
      readonly rate: number;
      /** The row pilot's side of the pair's tally. */
      readonly tally: Tally;
      /** Ordered deck pairs played, out of every one. */
      readonly deckPairs: number;
      readonly allDeckPairs: number;
    };

/** Every ordered pair of different decks: what a comparison plays per pilot pair. */
export function deckPairsOf(report: Comparison): number {
  return report.decks.length * (report.decks.length - 1);
}

/** Games a comparison counted, over every pilot pair. */
export function gamesOf(report: Comparison): number {
  return report.pairs.reduce((sum, pair) => sum + pair.games, 0);
}

/**
 * The win-rate matrix `arena compare` prints: rows and columns in the order the
 * pilots were named, each cell the row pilot's wins over all its games against
 * the column pilot — the pair's counts read from whichever side the row is.
 */
export function winRateMatrix(report: Comparison): MatrixCell[][] {
  const allDeckPairs = deckPairsOf(report);
  return report.pilots.map((row) =>
    report.pilots.map((column): MatrixCell => {
      if (row === column) return { kind: 'self' };
      const pair = report.pairs.find(
        (it) =>
          (it.pilots[0] === row && it.pilots[1] === column) ||
          (it.pilots[0] === column && it.pilots[1] === row),
      );
      if (pair === undefined || pair.games === 0) return { kind: 'unplayed' };
      const flipped = pair.pilots[0] !== row;
      const tally: Tally = {
        games: pair.games,
        wins: flipped ? pair.losses : pair.wins,
        losses: flipped ? pair.wins : pair.losses,
        draws: pair.draws,
        failed: pair.failed,
      };
      return {
        kind: 'played',
        rate: winRate(tally),
        tally,
        deckPairs: pair.deckPairs,
        allDeckPairs,
      };
    }),
  );
}

/** A name as the arena writes it into a path (`slug` in `packages/arena/src/paths.ts`). */
export function slug(name: string): string {
  return name
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '');
}

/** A rate as the arena prints it: `77.0%`. */
export function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

/** `693-183-22`. */
export function record(tally: Tally): string {
  return `${String(tally.wins)}-${String(tally.losses)}-${String(tally.draws)}`;
}
