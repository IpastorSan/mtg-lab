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
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { type PilotName, type Seat } from './agents.js';
import type { LoadedDeck } from './deck.js';
import { slug, writeJson } from './paths.js';
import type { GameRecord } from './record.js';
import { DEFAULT_TURN_LIMIT, runMatch } from './run-match.js';
import { Semaphore } from './semaphore.js';
import { dollars, percent } from './summary.js';

/** The pilots that cost money per decision, and so play {@link CompareOptions.paidGames}. */
export const PAID_PILOTS: readonly PilotName[] = ['haiku', 'sonnet', 'clef'];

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
  return pair.some((pilot) => PAID_PILOTS.includes(pilot)) ? paidGames : games;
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
  /** Called as each match finishes, for a progress line. */
  readonly onMatch?: (progress: MatchProgress) => void;
}

/** One match of the comparison, as it finished. */
export interface MatchProgress {
  readonly pilots: PilotPair;
  readonly deck: string;
  readonly opponent: string;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  readonly costUsd: number;
}

/** One pilot pair, over every deck pair. Counts are from the first pilot's side. */
export interface PairResult {
  readonly pilots: PilotPair;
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
  /** The decks' dropped card copies by deck name, when decks were partial. */
  readonly droppedCards: Readonly<Record<string, number>>;
  readonly startedAt: string;
  readonly seconds: number;
  readonly totalCostUsd: number;
  readonly pairs: readonly PairResult[];
  readonly pilotResults: readonly PilotResult[];
  readonly matches: readonly MatchRow[];
}

/** Everything the report is counted from, filled in game by game. */
export class ComparisonTally {
  readonly #pairs = new Map<string, MutablePair>();
  readonly #pilots = new Map<string, MutablePilot>();
  readonly #matches: MatchRow[] = [];

  /** Count one finished game of a pair. */
  addGame(pair: PilotPair, record: GameRecord): void {
    const tally = this.#pair(pair);
    tally.finished += 1;
    tally.turns += record.result.turns;
    if (record.result.reason === 'turnLimit') tally.turnLimitGames += 1;
    const winner = record.agents.find((agent) => agent.player === record.result.winner);
    if (winner === undefined) tally.draws += 1;
    else if (winner.name === pair[0]) tally.wins += 1;
    else tally.losses += 1;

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

  /** Count one match as a whole: its games that threw, and its line. */
  addMatch(pair: PilotPair, games: number, row: MatchRow): void {
    const tally = this.#pair(pair);
    tally.gamesPerDeckPair = games;
    tally.failed += row.failed;
    this.#matches.push(row);
  }

  /** The report, with the run's own facts around the counts. */
  report(
    context: Omit<ComparisonReport, 'pairs' | 'pilotResults' | 'matches' | 'totalCostUsd'>,
  ): ComparisonReport {
    const pairs = [...this.#pairs.values()].map((pair): PairResult => {
      const games = pair.finished + pair.failed;
      return {
        pilots: pair.pilots,
        gamesPerDeckPair: pair.gamesPerDeckPair,
        games,
        wins: pair.wins,
        losses: pair.losses,
        draws: pair.draws,
        failed: pair.failed,
        winRate: games === 0 ? 0 : pair.wins / games,
        meanTurns: pair.finished === 0 ? 0 : pair.turns / pair.finished,
        turnLimitGames: pair.turnLimitGames,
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
    return {
      ...context,
      totalCostUsd: pilotResults.reduce((sum, pilot) => sum + pilot.costUsd, 0),
      pairs,
      pilotResults,
      // Matches finish in whatever order the pool lets them; the file should not.
      matches: [...this.#matches].sort((left, right) =>
        [left.pilot, left.opponentPilot, left.deck, left.opponent]
          .join('\0')
          .localeCompare([right.pilot, right.opponentPilot, right.deck, right.opponent].join('\0')),
      ),
    };
  }

  #pair(pilots: PilotPair): MutablePair {
    const key = pilots.join(' vs ');
    let tally = this.#pairs.get(key);
    if (tally === undefined) {
      tally = {
        pilots,
        gamesPerDeckPair: 0,
        finished: 0,
        wins: 0,
        losses: 0,
        draws: 0,
        failed: 0,
        turns: 0,
        turnLimitGames: 0,
      };
      this.#pairs.set(key, tally);
    }
    return tally;
  }

  #pilot(name: string): MutablePilot {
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

interface MutablePair {
  readonly pilots: PilotPair;
  gamesPerDeckPair: number;
  finished: number;
  wins: number;
  losses: number;
  draws: number;
  failed: number;
  turns: number;
  turnLimitGames: number;
}

interface MutablePilot {
  games: number;
  decisions: number;
  calls: number;
  costUsd: number;
  concessions: number;
  fallbacks: number;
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

  for (const pair of pilotPairs(pilots)) {
    const games = gamesFor(pair, options.games, options.paidGames);
    const workers = Math.min(Math.max(options.parallelism, 1), games);
    const pool = new Semaphore(Math.max(1, Math.floor(options.parallelism / workers)));
    const pairDir = join(options.outDir, 'games', pair.join('-vs-'));
    const [agentA, agentB] = pair.map((pilot) => seatOf.get(pilot)) as [Seat, Seat];

    await Promise.all(
      deckPairs(options.decks).map(([deckA, deckB]) =>
        pool.run(async () => {
          const { summary, files } = await runMatch({
            deckA,
            deckB,
            agentA,
            agentB,
            games,
            seed: matchSeed(options.seed, deckA.deck.name, deckB.deck.name),
            parallelism: workers,
            outDir: join(pairDir, `${slug(deckA.deck.name)}--${slug(deckB.deck.name)}`),
            cardsDir: options.cardsDir,
            turnLimit,
            allowPartial: options.allowPartial ?? false,
          });
          for (const file of files) {
            tally.addGame(pair, JSON.parse(readFileSync(file, 'utf8')) as GameRecord);
          }
          tally.addMatch(pair, games, {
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
          });
          options.onMatch?.({
            pilots: pair,
            deck: summary.deck,
            opponent: summary.opponent,
            wins: summary.wins,
            losses: summary.losses,
            draws: summary.draws,
            costUsd: summary.costUsd,
          });
        }),
      ),
    );
  }

  const dropped = Object.fromEntries(
    options.decks
      .map((deck) => [deck.deck.name, deck.stripped.reduce((sum, entry) => sum + entry.count, 0)])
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
  });
  writeJson(join(options.outDir, 'summary.json'), report);
  writeFileSync(join(options.outDir, 'README.md'), renderComparison(report));
  writeFileSync(
    join(options.outDir, '.gitignore'),
    '# One directory per match, every game of it: the summary and the table are what a diff shows.\ngames/\n',
  );
  return report;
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
      `\`${report.seed}\`, turn limit ${String(report.turnLimit)}, ` +
      `${(report.seconds / 60).toFixed(1)} min, ${dollars(report.totalCostUsd)} in all.`,
    ...partial,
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
