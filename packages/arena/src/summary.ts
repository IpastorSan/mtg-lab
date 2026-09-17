/**
 * What a match came to, and how to read it.
 *
 * Two jobs, and they belong together: the numbers `summary.json` holds and the
 * table `arena run` prints are the same facts twice, and a reader who finds them
 * disagreeing has found the bug. So the arithmetic is here, once, and both the
 * file and the table are built from the same {@link MatchSummary}.
 *
 * # What a win rate is
 *
 * Wins over **all** games, draws included in the denominator. A turn-limit draw
 * is a game the deck did not win, and a benchmark that quietly dropped those
 * from the bottom of the fraction would report a rate that goes up when games go
 * worse. The counts are beside the rate so a reader can redo it either way.
 *
 * # Seats alternate, so the summary cannot assume one
 *
 * `runMatch` gives the subject deck seat zero on even games and seat one on odd
 * ones, so "did we win?" is a question about a *deck*, not a seat: the seat the
 * subject sat in is read back off the record's own deck list, which is in seat
 * order. A mirror match — the same deck on both sides — is counted as seat zero,
 * which is arbitrary and worth knowing.
 */
import type { GameRecord } from './record.js';

/** What one match came to, and what it cost. */
export interface MatchSummary {
  /** The deck the match is *about*, which is the one `--deck` named. */
  readonly deck: string;
  /** The deck it played against. */
  readonly opponent: string;
  /** The pilot that flew the subject deck. */
  readonly pilot: string;
  /** The pilot that flew the opponent. */
  readonly opponentPilot: string;
  /** The match seed; every game seed follows from it. */
  readonly seed: string;
  /** How many games were played, whatever came of them. */
  readonly games: number;
  /** Games the subject deck won. */
  readonly wins: number;
  /** Games it lost. */
  readonly losses: number;
  /** Games neither deck won, the turn limit included. */
  readonly draws: number;
  /** Games that threw instead of finishing; see {@link failures}. */
  readonly failed: number;
  /** Wins over games, draws included in the denominator. */
  readonly winRate: number;
  /** Turns played: the mean over the games that finished, and the extremes. */
  readonly turns: { readonly mean: number; readonly min: number; readonly max: number };
  /** Every decision both seats answered, in total. */
  readonly decisions: number;
  /** What the match cost, in dollars; zero unless an LLM was flying. */
  readonly costUsd: number;
  /** The same, per game. */
  readonly costPerGameUsd: number;
  /** Games a seat gave up in, `pilot_error`; a benchmark number of its own. */
  readonly pilotErrors: number;
  /** The fingerprint of the cards every game was played with. */
  readonly cardsHash: string;
  /** The turn limit the games were played to. */
  readonly turnLimit: number;
  /** Wall-clock time the match took, in seconds. */
  readonly seconds: number;
  /** The games that threw, and why. Empty is the only good value. */
  readonly failures: readonly { readonly game: number; readonly reason: string }[];
}

/** What a summary is built from. */
export interface SummaryInput {
  readonly deck: string;
  readonly opponent: string;
  readonly pilot: string;
  readonly opponentPilot: string;
  readonly seed: string;
  readonly cardsHash: string;
  readonly turnLimit: number;
  readonly seconds: number;
  /** The games that finished, in index order. */
  readonly played: readonly { readonly index: number; readonly record: GameRecord }[];
  /** The games that threw, in index order. */
  readonly failed: readonly { readonly game: number; readonly reason: string }[];
}

/** Count a match. */
export function summariseMatch(input: SummaryInput): MatchSummary {
  const records = input.played.map((game) => game.record);
  const seatOfSubject = (record: GameRecord): number =>
    record.decks[0]?.name === input.deck ? 0 : 1;

  const won = (record: GameRecord): boolean =>
    record.result.winner === seatOfSubject(record) && record.result.winner !== null;
  const lost = (record: GameRecord): boolean =>
    record.result.winner !== null && record.result.winner !== seatOfSubject(record);

  const turns = records.map((record) => record.result.turns);
  const total = (pick: (record: GameRecord) => number): number =>
    records.reduce((sum, record) => sum + pick(record), 0);

  const wins = records.filter(won).length;
  const losses = records.filter(lost).length;
  const games = records.length + input.failed.length;
  const costUsd = total((record) => record.agents.reduce((sum, agent) => sum + agent.costUsd, 0));

  return {
    deck: input.deck,
    opponent: input.opponent,
    pilot: input.pilot,
    opponentPilot: input.opponentPilot,
    seed: input.seed,
    games,
    wins,
    losses,
    draws: records.length - wins - losses,
    failed: input.failed.length,
    winRate: games === 0 ? 0 : wins / games,
    turns: {
      mean: turns.length === 0 ? 0 : sum(turns) / turns.length,
      min: turns.length === 0 ? 0 : Math.min(...turns),
      max: turns.length === 0 ? 0 : Math.max(...turns),
    },
    decisions: total((record) => record.decisions.length),
    costUsd,
    costPerGameUsd: games === 0 ? 0 : costUsd / games,
    pilotErrors: records.filter((record) =>
      record.agents.some((agent) => agent.concession !== null),
    ).length,
    cardsHash: input.cardsHash,
    turnLimit: input.turnLimit,
    seconds: input.seconds,
    failures: input.failed,
  };
}

/** A whole run: one deck, one pilot, however many opponents. */
export interface RunReport {
  /** The deck every match is about. */
  readonly deck: string;
  /** The file that deck was read from. */
  readonly deckFile: string;
  /** The pilot that flew it. */
  readonly pilot: string;
  /** The pilot every opponent flew. */
  readonly opponentPilot: string;
  /** How many games per opponent. */
  readonly games: number;
  /** The run's seed, which every match seed follows from. */
  readonly seed: string;
  /** The turn limit every game ran to. */
  readonly turnLimit: number;
  /** How many games ran at once. */
  readonly parallelism: number;
  /** Whether decks were allowed to be less than whole. */
  readonly allowPartial: boolean;
  /** When the run started, ISO 8601, local time. */
  readonly startedAt: string;
  /** How long it took, in seconds. */
  readonly seconds: number;
  /** What every match cost together. */
  readonly totalCostUsd: number;
  /** The same, per game. */
  readonly costPerGameUsd: number;
  /** Every match, in the order they were run. */
  readonly matches: readonly MatchSummary[];
}

/** Add up the matches of a run. */
export function summariseRun(
  report: Omit<RunReport, 'totalCostUsd' | 'costPerGameUsd'>,
): RunReport {
  const totalCostUsd = report.matches.reduce((sum, match) => sum + match.costUsd, 0);
  const games = report.matches.reduce((sum, match) => sum + match.games, 0);
  return {
    ...report,
    totalCostUsd,
    costPerGameUsd: games === 0 ? 0 : totalCostUsd / games,
  };
}

/** A win rate as a percentage, to one decimal: `40.0%`. */
export function percent(fraction: number): string {
  return `${(fraction * 100).toFixed(1)}%`;
}

/** The total of a list of numbers. */
function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

/** Dollars, to four places, because a per-decision cost is smaller than a cent. */
export function dollars(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

/**
 * The table `arena run` prints: one line per opponent, and a total.
 *
 * A fixed-width table rather than a real renderer, because this is read in a
 * terminal by somebody who wants three numbers: how often the deck won, against
 * whom, and what it cost.
 */
export function renderRun(report: RunReport): string {
  const rows = report.matches.map((match) => [
    match.opponent,
    `${String(match.wins)}-${String(match.losses)}-${String(match.draws)}`,
    percent(match.winRate),
    match.turns.mean.toFixed(1),
    dollars(match.costUsd),
  ]);

  const games = report.matches.reduce((sum, match) => sum + match.games, 0);
  const wins = report.matches.reduce((sum, match) => sum + match.wins, 0);
  const losses = report.matches.reduce((sum, match) => sum + match.losses, 0);
  const draws = report.matches.reduce((sum, match) => sum + match.draws, 0);
  const failed = report.matches.reduce((sum, match) => sum + match.failed, 0);

  const header = ['Opponent', 'W-L-D', 'Win rate', 'Turns', 'Cost'];
  const all = [
    ...rows,
    [
      `all (${String(report.matches.length)} opponents)`,
      `${String(wins)}-${String(losses)}-${String(draws)}`,
      percent(games === 0 ? 0 : wins / games),
      '',
      dollars(report.totalCostUsd),
    ],
  ];

  const widths = header.map((title, column) =>
    Math.max(title.length, ...all.map((row) => (row[column] ?? '').length)),
  );
  const line = (row: readonly string[]): string =>
    row
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd();

  const notes = [
    `${report.deck} (${report.pilot}) vs ${report.opponentPilot}, ${String(report.games)} games each, ` +
      `seed ${report.seed}, turn limit ${String(report.turnLimit)}`,
    failed === 0 ? '' : `${String(failed)} game(s) did not finish — see summary.json`,
    report.allowPartial
      ? 'PARTIAL DECKS: cards the engine cannot play were dropped, so these are not benchmark results'
      : '',
  ].filter((it) => it !== '');

  return [line(header), line(widths.map(() => '-')), ...all.map(line), '', ...notes].join('\n');
}
