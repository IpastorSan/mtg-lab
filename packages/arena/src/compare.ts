/**
 * The pilot comparison: every pilot against every other, on the same decks and
 * the same seeds, so a choice between pilots is made from numbers.
 *
 * # What is played
 *
 * For each *pair* of distinct pilots `(p, q)` and each *ordered* pair of
 * distinct decks `(a, b)`, one match: `p` flies `a`, `q` flies `b`. Ordered, so
 * that over the whole round-robin each pilot flies each deck against each other
 * deck — a pilot that drew the stronger half of the decks would otherwise look
 * like the stronger pilot. Within a match `runMatch` alternates the seats in
 * pairs, as it does for `arena run`.
 *
 * Mirrors (`greedy` against `greedy`) are not played: pooled over both orders of
 * every deck pair a mirror comes to one half by construction, and says nothing
 * about the pilot.
 *
 * # The same seeds across pilots
 *
 * A match's seed is named after its two decks and nothing else
 * ({@link matchSeed}), so game `i` of Cat Attack against Reckless Raid is dealt
 * the same shuffles whichever pilots are flying it. A pair with a paid pilot
 * plays fewer games ({@link CompareOptions.paidGames}) — those are the first
 * games of the free pairs' matches, seed for seed, not a different sample.
 *
 * # What is kept
 *
 * Each match writes its games under `games/`, which the comparison's own
 * `.gitignore` keeps out of git; what is committed is `summary.json` and the
 * `README.md` table rendered from it, both built from one
 * {@link ComparisonReport} so that the file and the table cannot disagree.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { EngineClient } from '@mtg-lab/engine-client';
import { PilotApiError } from '@mtg-lab/pilots';

import { type PilotName, type Seat, isPaidPilot } from './agents.js';
import { type LoadedDeck, strippedCount } from './deck.js';
import { gameFile, slug, writeJson } from './paths.js';
import type { GameRecord } from './record.js';
import { DEFAULT_TURN_LIMIT, runMatch } from './run-match.js';
import { Semaphore } from './semaphore.js';
import { type MatchSummary, dollars, percent } from './summary.js';

/** Two pilots that play each other; the first flies the first deck of every match. */
export type PilotPair = readonly [PilotName, PilotName];

/** Every pair of distinct pilots, in the order they were named. */
export function pilotPairs(pilots: readonly PilotName[]): PilotPair[] {
  return pilots.flatMap((first, index) =>
    pilots.slice(index + 1).map((second): PilotPair => [first, second]),
  );
}

/** Every ordered pair of distinct decks: ten decks are ninety pairs. */
export function deckPairs<T>(decks: readonly T[]): [T, T][] {
  return decks.flatMap((first, i) =>
    decks.flatMap((second, j): [T, T][] => (i === j ? [] : [[first, second]])),
  );
}

/** The seed of one deck pair's match: the same for every pilot pair. */
export function matchSeed(seed: string, deck: string, opponent: string): string {
  return `${seed}-${slug(deck)}-vs-${slug(opponent)}`;
}

/** How many games a pilot pair plays per deck pair. */
export function gamesFor(pair: PilotPair, games: number, paidGames: number): number {
  return pair.some(isPaidPilot) ? paidGames : games;
}

/** How a comparison is set up. */
export interface CompareOptions {
  /** The decks of the round-robin, at least two. */
  readonly decks: readonly LoadedDeck[];
  /** One seat per pilot, at least two, distinct; built once and shared by every pair. */
  readonly seats: readonly Seat[];
  /** Games per ordered deck pair for a pair of free pilots. */
  readonly games: number;
  /** Games per ordered deck pair for a pair with a paid pilot in it. */
  readonly paidGames: number;
  /** The comparison seed; every match seed follows from it. */
  readonly seed: string;
  /** How many games to play at once, across matches. */
  readonly parallelism: number;
  /** Where `summary.json`, `README.md` and `games/` go. */
  readonly outDir: string;
  /** The compiled cards every worker loads. */
  readonly cardsDir: string;
  /** The turn a game is a draw after. */
  readonly turnLimit?: number;
  /** Run even with cards the engine cannot play, and say so in the report. */
  readonly allowPartial?: boolean;
  /**
   * Start no further match once the run has spent this much, in dollars. The
   * matches already playing finish, so the bill can pass it by what they cost.
   */
  readonly maxCostUsd?: number;
  /**
   * Keep every match already on disk that is whole — all its games, none
   * thrown, no decision answered by a fallback, no seat conceded, played on the
   * cards `cardsDir` holds now — and play only the rest. Its seed is its decks', so a kept match is the match a fresh run
   * would play.
   */
  readonly resume?: boolean;
  /** Called as each match finishes, for a progress line. */
  readonly onMatch?: (match: MatchRow) => void;
}

/** One pilot pair, over every deck pair. Counts are from the first pilot's side. */
export interface PairResult {
  readonly pilots: PilotPair;
  /** Ordered deck pairs played, out of every one of them. */
  readonly deckPairs: number;
  /** Games per ordered deck pair. */
  readonly gamesPerDeckPair: number;
  readonly games: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  /** Games that threw instead of finishing. */
  readonly failed: number;
  /** The first pilot's wins over all games, draws and failures in the denominator. */
  readonly winRate: number;
  /** Mean turns over the games that finished. */
  readonly meanTurns: number;
  /** Games that ended because they reached the turn limit. */
  readonly turnLimitGames: number;
}

/** One pilot, over every game it sat in. */
export interface PilotResult {
  readonly pilot: string;
  readonly games: number;
  /** Questions the engine asked it per game, autopilot answers included. */
  readonly decisionsPerGame: number;
  /** Model calls per game; zero for a pilot that asks nobody. */
  readonly callsPerGame: number;
  /** Mean wall-clock time of a model decision, in milliseconds; `null` with no model. */
  readonly meanLatencyMs: number | null;
  readonly costUsd: number;
  readonly costPerGameUsd: number;
  /** Decisions answered by a recovery rule because the model did not answer. */
  readonly fallbacks: number;
  /** Games the pilot conceded as `pilot_error`. */
  readonly concessions: number;
}

/** One match, in a line. */
export interface MatchRow {
  readonly pilot: string;
  readonly opponentPilot: string;
  readonly deck: string;
  readonly opponent: string;
  readonly games: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly failed: number;
  readonly meanTurns: number;
  readonly costUsd: number;
}

/** The whole comparison: what `summary.json` holds and the table is rendered from. */
export interface ComparisonReport {
  readonly decks: readonly string[];
  readonly pilots: readonly string[];
  readonly seed: string;
  readonly turnLimit: number;
  readonly allowPartial: boolean;
  /** The fingerprint of the cards every game was played with. */
  readonly cardsHash: string;
  /** The decks' dropped card copies by deck name, when decks were partial. */
  readonly droppedCards: Readonly<Record<string, number>>;
  readonly startedAt: string;
  readonly seconds: number;
  readonly totalCostUsd: number;
  /** Matches not played; zero for a whole comparison. */
  readonly skippedMatches: number;
  /** Why they were not: the budget, or the error that stopped the run. */
  readonly stoppedBecause: string | null;
  readonly pairs: readonly PairResult[];
  readonly pilotResults: readonly PilotResult[];
  readonly matches: readonly MatchRow[];
}

/**
 * Everything the report is counted from.
 *
 * A pair's wins, losses and turns are the sums of its matches' own summaries,
 * so a game is won or lost by exactly one rule (`summariseMatch`'s); the game
 * records are read only for what a match summary does not split by pilot.
 */
export class ComparisonTally {
  readonly #pairs = new Map<string, PairTally>();
  readonly #pilots = new Map<string, PilotTally>();

  /** Count one finished game of a pair: the turn limit, and each pilot's books. */
  addGame(pair: PilotPair, record: GameRecord): void {
    if (record.result.reason === 'turnLimit') this.#pair(pair).turnLimitGames += 1;
    for (const agent of record.agents) {
      const pilot = this.#pilot(agent.name);
      pilot.games += 1;
      pilot.decisions += agent.decisions;
      pilot.calls += agent.calls;
      pilot.costUsd += agent.costUsd;
      if (agent.concession !== null) pilot.concessions += 1;
    }
    for (const entry of record.pilotLog) {
      const name = record.agents.find((agent) => agent.player === entry.player)?.name;
      if (name === undefined) continue;
      const pilot = this.#pilot(name);
      if (entry.response.recovery !== undefined) pilot.fallbacks += 1;
      if (!entry.auto) {
        pilot.timed += 1;
        pilot.latencyMs += entry.latencyMs;
      }
    }
  }

  /** Count one match as a whole, from its summary line. */
  addMatch(pair: PilotPair, row: MatchRow): void {
    this.#pair(pair).rows.push(row);
  }

  /** The report, with the run's own facts around the counts. */
  report(
    context: Omit<ComparisonReport, 'pairs' | 'pilotResults' | 'matches' | 'totalCostUsd'>,
  ): ComparisonReport {
    const pairs = [...this.#pairs.values()].map(({ pilots, rows, turnLimitGames }): PairResult => {
      const total = (pick: (row: MatchRow) => number): number =>
        rows.reduce((sum, row) => sum + pick(row), 0);
      const games = total((row) => row.games);
      const wins = total((row) => row.wins);
      const failed = total((row) => row.failed);
      const finished = games - failed;
      return {
        pilots,
        deckPairs: rows.length,
        gamesPerDeckPair: rows.length === 0 ? 0 : games / rows.length,
        games,
        wins,
        losses: total((row) => row.losses),
        draws: total((row) => row.draws),
        failed,
        winRate: games === 0 ? 0 : wins / games,
        meanTurns:
          finished === 0 ? 0 : total((row) => row.meanTurns * (row.games - row.failed)) / finished,
        turnLimitGames,
      };
    });
    const pilotResults = context.pilots.map((name): PilotResult => {
      const pilot = this.#pilot(name);
      const per = (value: number): number => (pilot.games === 0 ? 0 : value / pilot.games);
      return {
        pilot: name,
        games: pilot.games,
        decisionsPerGame: per(pilot.decisions),
        callsPerGame: per(pilot.calls),
        meanLatencyMs: pilot.timed === 0 ? null : pilot.latencyMs / pilot.timed,
        costUsd: pilot.costUsd,
        costPerGameUsd: per(pilot.costUsd),
        fallbacks: pilot.fallbacks,
        concessions: pilot.concessions,
      };
    });
    const key = (row: MatchRow): string =>
      [row.pilot, row.opponentPilot, row.deck, row.opponent].join('\0');
    return {
      ...context,
      totalCostUsd: pilotResults.reduce((sum, pilot) => sum + pilot.costUsd, 0),
      pairs,
      pilotResults,
      // Matches finish in whatever order the pool lets them; the file should not.
      matches: [...this.#pairs.values()]
        .flatMap((pair) => pair.rows)
        .sort((left, right) => key(left).localeCompare(key(right))),
    };
  }

  #pair(pilots: PilotPair): PairTally {
    const key = pilots.join(' vs ');
    let tally = this.#pairs.get(key);
    if (tally === undefined) {
      tally = { pilots, rows: [], turnLimitGames: 0 };
      this.#pairs.set(key, tally);
    }
    return tally;
  }

  #pilot(name: string): PilotTally {
    let tally = this.#pilots.get(name);
    if (tally === undefined) {
      tally = {
        games: 0,
        decisions: 0,
        calls: 0,
        costUsd: 0,
        concessions: 0,
        fallbacks: 0,
        timed: 0,
        latencyMs: 0,
      };
      this.#pilots.set(name, tally);
    }
    return tally;
  }
}

/** A pair's match lines, and the one count they do not carry. */
interface PairTally {
  readonly pilots: PilotPair;
  readonly rows: MatchRow[];
  turnLimitGames: number;
}

/** One pilot's books, summed over its games. */
interface PilotTally {
  games: number;
  decisions: number;
  calls: number;
  costUsd: number;
  concessions: number;
  fallbacks: number;
  /** Model decisions with a latency, the denominator of the mean. */
  timed: number;
  latencyMs: number;
}

/**
 * Play the comparison and write it down.
 *
 * Matches run several at once — a paid pair plays two games a match, and one
 * match at a time would leave most of `parallelism` idle — but never more games
 * at once than `parallelism`: each match gets `min(parallelism, games)` bridges
 * and as many matches run as that leaves room for.
 */
export async function runComparison(options: CompareOptions): Promise<ComparisonReport> {
  if (options.decks.length < 2) throw new Error('a comparison needs at least two decks');
  const pilots = options.seats.map((seat) => seat.pilot);
  if (pilots.length < 2 || new Set(pilots).size !== pilots.length) {
    throw new Error(`a comparison needs at least two distinct pilots, not ${pilots.join(', ')}`);
  }
  const turnLimit = options.turnLimit ?? DEFAULT_TURN_LIMIT;
  const seatOf = new Map(options.seats.map((seat) => [seat.pilot, seat]));

  const startedAt = new Date();
  const started = performance.now();
  const tally = new ComparisonTally();
  let spent = 0;
  let skipped = 0;
  let stoppedBecause: string | null = null;
  const cardsHash = await cardsHashOf(options.cardsDir);

  for (const pair of pilotPairs(pilots)) {
    const games = gamesFor(pair, options.games, options.paidGames);
    const workers = Math.min(options.parallelism, games);
    const pool = new Semaphore(Math.max(1, Math.floor(options.parallelism / workers)));
    const pairDir = join(options.outDir, 'games', pair.join('-vs-'));
    const [agentA, agentB] = pair.map((pilot) => seatOf.get(pilot)) as [Seat, Seat];

    await Promise.all(
      deckPairs(options.decks).map(([deckA, deckB]) =>
        pool.run(async () => {
          const outDir = join(pairDir, `${slug(deckA.deck.name)}--${slug(deckB.deck.name)}`);
          let played = options.resume === true ? keptMatch(outDir, games, cardsHash) : undefined;
          if (played === undefined) {
            if (spent >= (options.maxCostUsd ?? Infinity))
              stoppedBecause ??= 'the --max-cost budget was spent';
            if (stoppedBecause !== null) {
              skipped += 1;
              return;
            }
            try {
              const { summary, files } = await runMatch({
                deckA,
                deckB,
                agentA,
                agentB,
                games,
                seed: matchSeed(options.seed, deckA.deck.name, deckB.deck.name),
                parallelism: workers,
                outDir,
                cardsDir: options.cardsDir,
                turnLimit,
                allowPartial: options.allowPartial ?? false,
              });
              played = { summary, records: files.map(readRecord) };
            } catch (error) {
              // A pilot the provider refuses refuses every later match the same
              // way: stop starting them, and report what was played.
              if (!(error instanceof PilotApiError)) throw error;
              stoppedBecause ??= error.message;
              skipped += 1;
              return;
            }
          }
          const { summary, records } = played;
          for (const record of records) tally.addGame(pair, record);
          const row: MatchRow = {
            pilot: summary.pilot,
            opponentPilot: summary.opponentPilot,
            deck: summary.deck,
            opponent: summary.opponent,
            games: summary.games,
            wins: summary.wins,
            losses: summary.losses,
            draws: summary.draws,
            failed: summary.failed,
            meanTurns: summary.turns.mean,
            costUsd: summary.costUsd,
          };
          spent += row.costUsd;
          tally.addMatch(pair, row);
          options.onMatch?.(row);
        }),
      ),
    );
  }

  const dropped = Object.fromEntries(
    options.decks
      .map((deck) => [deck.deck.name, strippedCount(deck)])
      .filter(([, count]) => count !== 0),
  ) as Record<string, number>;

  const report = tally.report({
    decks: options.decks.map((deck) => deck.deck.name),
    pilots,
    seed: options.seed,
    turnLimit,
    allowPartial: options.allowPartial ?? false,
    droppedCards: dropped,
    startedAt: startedAt.toISOString(),
    seconds: (performance.now() - started) / 1000,
    cardsHash,
    skippedMatches: skipped,
    stoppedBecause,
  });
  writeJson(join(options.outDir, 'summary.json'), report);
  writeFileSync(join(options.outDir, 'README.md'), renderComparison(report));
  writeFileSync(
    join(options.outDir, '.gitignore'),
    '# One directory per match, every game of it: the summary and the table are what a diff shows.\ngames/\n',
  );
  return report;
}

/** The fingerprint the bridge gives a card directory, which every game file records. */
async function cardsHashOf(dir: string): Promise<string> {
  const engine = EngineClient.start();
  try {
    await engine.loadCards({ dir });
    return (await engine.cardsHash()).cardsHash;
  } finally {
    await engine.stop();
  }
}

/** One game file, as written. */
function readRecord(file: string): GameRecord {
  return JSON.parse(readFileSync(file, 'utf8')) as GameRecord;
}

/** A match already on disk that a resumed run may keep, or nothing. */
function keptMatch(
  dir: string,
  games: number,
  cardsHash: string,
): { summary: MatchSummary; records: GameRecord[] } | undefined {
  const summaryFile = join(dir, 'summary.json');
  if (!existsSync(summaryFile)) return undefined;
  const summary = JSON.parse(readFileSync(summaryFile, 'utf8')) as MatchSummary;
  const whole = summary.games === games && summary.failed === 0 && summary.pilotErrors === 0;
  if (!whole || summary.cardsHash !== cardsHash) {
    return undefined;
  }
  const files = Array.from({ length: games }, (_, index) => gameFile(dir, index));
  if (!files.every((file) => existsSync(file))) return undefined;
  const records = files.map(readRecord);
  const clean = records.every((record) =>
    record.pilotLog.every((entry) => entry.response.recovery === undefined),
  );
  return clean ? { summary, records } : undefined;
}

/** The comparison as Markdown: the win-rate matrix, then the pairs, then the pilots. */
export function renderComparison(report: ComparisonReport): string {
  const pair = (row: string, column: string): PairResult | undefined =>
    report.pairs.find(
      (it) =>
        (it.pilots[0] === row && it.pilots[1] === column) ||
        (it.pilots[0] === column && it.pilots[1] === row),
    );
  const rateOf = (row: string, column: string): string => {
    if (row === column) return '—';
    const found = pair(row, column);
    if (found === undefined || found.games === 0) return '';
    const wins = found.pilots[0] === row ? found.wins : found.losses;
    return percent(wins / found.games);
  };

  const matrix = table(
    ['', ...report.pilots],
    report.pilots.map((row) => [row, ...report.pilots.map((column) => rateOf(row, column))]),
  );
  const pairs = table(
    [
      'Pair',
      'Deck pairs',
      'Games per deck pair',
      'Games',
      'W-L-D',
      'Win rate',
      'Mean turns',
      'Turn limit',
      'Failed',
    ],
    report.pairs.map((it) => [
      `${it.pilots[0]} vs ${it.pilots[1]}`,
      `${String(it.deckPairs)}/${String(report.decks.length * (report.decks.length - 1))}`,
      String(it.gamesPerDeckPair),
      String(it.games),
      `${String(it.wins)}-${String(it.losses)}-${String(it.draws)}`,
      percent(it.winRate),
      it.meanTurns.toFixed(1),
      String(it.turnLimitGames),
      String(it.failed),
    ]),
  );
  const pilots = table(
    [
      'Pilot',
      'Games',
      'Decisions/game',
      'Model calls/game',
      'Mean latency',
      'Cost',
      'Cost/game',
      'Fallbacks',
      'Concessions',
    ],
    report.pilotResults.map((it) => [
      it.pilot,
      String(it.games),
      it.decisionsPerGame.toFixed(1),
      it.callsPerGame.toFixed(1),
      it.meanLatencyMs === null ? 'no model' : `${it.meanLatencyMs.toFixed(0)} ms`,
      dollars(it.costUsd),
      dollars(it.costPerGameUsd),
      String(it.fallbacks),
      String(it.concessions),
    ]),
  );

  const dropped = Object.entries(report.droppedCards);
  const partial = report.allowPartial
    ? [
        '',
        `**Partial decks.** Run with \`--allow-partial\`: cards the engine cannot play yet were ` +
          `dropped, so the decks are not the decks Arena deals, and the numbers compare pilots on ` +
          `these decks rather than measure the decks.` +
          (dropped.length === 0
            ? ''
            : ` Copies dropped: ${dropped.map(([deck, count]) => `${deck} ${String(count)}`).join(', ')}.`),
      ]
    : [];

  return [
    `# Pilot comparison, ${report.startedAt.slice(0, 10)}`,
    '',
    `${String(report.decks.length)} decks (${report.decks.join(', ')}), every ordered pair of ` +
      `them for each pair of pilots, seats alternating, the same seeds across pilots. Seed ` +
      `\`${report.seed}\`, turn limit ${String(report.turnLimit)}, cards \`${report.cardsHash}\`, ` +
      `${dollars(report.totalCostUsd)} in all.`,
    ...partial,
    ...(report.skippedMatches === 0
      ? []
      : [
          '',
          `**Incomplete.** ${String(report.skippedMatches)} match(es) were not played: ` +
            `${report.stoppedBecause ?? 'the run stopped'}. \`--resume\` plays only those.`,
        ]),
    '',
    '## Win rate, row pilot against column pilot',
    '',
    matrix,
    '',
    'Wins over all games, draws in the denominator.',
    '',
    '## Pilot pairs',
    '',
    pairs,
    '',
    'W-L-D is from the first pilot’s side. Turn limit: games that ended as a draw at the limit.',
    '',
    '## Pilots',
    '',
    pilots,
    '',
    'Decisions count every question a pilot answered, the autopilot’s included; latency is per ' +
      'model call. Fallbacks are decisions a recovery rule answered because the model did not.',
    '',
  ].join('\n');
}

/** A Markdown table. */
function table(header: readonly string[], rows: readonly (readonly string[])[]): string {
  const line = (cells: readonly string[]): string => `| ${cells.join(' | ')} |`;
  return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}
