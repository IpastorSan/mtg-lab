#!/usr/bin/env node
/**
 * The `arena` CLI: a dispatcher and three commands.
 *
 * ```
 * arena run --deck <built.json> --vs starters --games 20 --pilot haiku
 * arena verify data/benchmarks/2026-09-17-green-stompy
 * arena compare --decks starters --pilots greedy,random,clef --games 10 --paid-games 2
 * arena annotate data/benchmarks/2026-12-16-blunders/greedy-vs-random --sample 10 --max-cost 0.5
 * ```
 *
 * `annotate` is the blunder review of a run already played (`annotate.ts`): it
 * replays each game to every decision a pilot made and asks a reviewer model,
 * through OpenRouter (`OPENROUTER_API_KEY`), whether it was a blunder.
 *
 * `compare` is the pilot benchmark: it measures pilots on fixed decks where
 * `run` measures one deck with fixed pilots (`compare.ts` says how).
 *
 * `run` is the benchmark and `verify` is the proof that it happened: the second
 * plays back everything the first wrote, over one bridge, and says so file by
 * file. They are separate commands because they are run at different times and
 * for different reasons — `run` costs money and takes an hour, `verify` costs a
 * second per game — and because one command that did both would make "the run
 * finished" and "the run is trustworthy" the same sentence.
 *
 * # What a run needs before it will start
 *
 * A deck, an opponent, and two decks the engine can play. The **key** is only
 * needed if an LLM is flying: `--pilot greedy` and `--pilot random` play whole
 * games without one, which is what makes this orchestration testable on a
 * machine that has never paid Anthropic anything. `--pilot clef` needs
 * `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` instead (environment or the
 * repo's `.env`), and is refused before any game without them. The **cards** are the ones the
 * compiler has committed; a deck that names a card it has not compiled is
 * refused unless `--allow-partial` says to drop it — and to have the report say
 * so, because a win rate over a deck that lost half its cards is not a result.
 */
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { clefFromEnv } from '@mtg-lab/cards/clef';
import { listStandardStarters } from '@mtg-lab/cards/starters';
import { repoRoot } from '@mtg-lab/engine-client';
import { oracleFromCards, openRouterFromEnv } from '@mtg-lab/pilots';

import { DEFAULT_ANNOTATOR_MODEL, annotateRun, pilotDecisions } from './annotate.js';
import { PILOT_NAMES, type PilotName, type SeatOptions, isPilotName, seat } from './agents.js';
import {
  type CompiledSet,
  type DeckSource,
  type LoadedDeck,
  deckSource,
  loadDeck,
  readCompiled,
} from './deck.js';
import { runComparison } from './compare.js';
import { benchmarkDir, gameFilesIn, slug, writeJson } from './paths.js';
import { openCards, verifyReplays } from './replay.js';
import { DEFAULT_TURN_LIMIT, runMatch } from './run-match.js';
import { Semaphore } from './semaphore.js';
import { type MatchSummary, type RunReport, dollars, renderRun, summariseRun } from './summary.js';

/** The contract every `arena` subcommand satisfies. */
interface CliCommand {
  /** The word after `arena`. */
  readonly name: string;
  /** One line, printed by `arena help`. */
  readonly describe: string;
  /** Everything after the subcommand name. Throw to fail the command. */
  run(argv: readonly string[]): void | Promise<void>;
}

/** The dials `arena run` and `arena compare` share. */
const BENCHMARK_OPTIONS = {
  seed: { type: 'string', default: 'benchmark' },
  concurrency: { type: 'string' },
  'turn-limit': { type: 'string', default: String(DEFAULT_TURN_LIMIT) },
  out: { type: 'string' },
  cards: { type: 'string' },
  support: { type: 'string' },
  'allow-partial': { type: 'boolean', default: false },
} as const;

/** What `arena run` takes. */
const RUN_OPTIONS = {
  ...BENCHMARK_OPTIONS,
  deck: { type: 'string' },
  vs: { type: 'string', multiple: true },
  games: { type: 'string', default: '20' },
  pilot: { type: 'string', default: 'greedy' },
  'opponent-pilot': { type: 'string' },
  parallelism: { type: 'string', default: '4' },
} as const;

/** What `arena compare` takes. */
const COMPARE_OPTIONS = {
  ...BENCHMARK_OPTIONS,
  decks: { type: 'string', default: 'starters' },
  pilots: { type: 'string', default: 'greedy,random' },
  games: { type: 'string', default: '10' },
  'paid-games': { type: 'string' },
  'max-cost': { type: 'string' },
  resume: { type: 'boolean', default: false },
  parallelism: { type: 'string', default: '8' },
} as const;

/** The parsed flags {@link benchmark} reads. */
interface BenchmarkValues {
  readonly cards?: string | undefined;
  readonly support?: string | undefined;
  readonly parallelism: string;
  readonly concurrency?: string | undefined;
  readonly 'turn-limit': string;
}

/** What both benchmark commands build before the first game. */
interface Benchmark {
  readonly source: DeckSource;
  readonly compiled: CompiledSet;
  readonly parallelism: number;
  readonly concurrency: number;
  readonly turnLimit: number;
  readonly seatOptions: SeatOptions;
}

/** Read the cards and build what every seat of a run shares. */
function benchmark(values: BenchmarkValues, pilots: readonly PilotName[]): Benchmark {
  const defaults = deckSource();
  const source: DeckSource = {
    cardsDir: values.cards ?? defaults.cardsDir,
    supportPath: values.support ?? defaults.supportPath,
  };
  const compiled = readCompiled(source);
  const parallelism = count(values.parallelism, '--parallelism');
  const concurrency =
    values.concurrency === undefined ? parallelism : count(values.concurrency, '--concurrency');

  // One semaphore for the whole run, shared by every seat: the dial it bounds is
  // how many model calls are in the air *altogether*, which is what the provider
  // rate-limits on and what arrives on the bill.
  const limiter = new Semaphore(concurrency);
  // One Clef client for every seat, for the same reason: its pacing is the
  // run's rate limit only if there is one of it.
  const clef = pilots.includes('clef') ? { classifier: clefFromEnv() } : {};
  return {
    source,
    compiled,
    parallelism,
    concurrency,
    turnLimit: count(values['turn-limit'], '--turn-limit'),
    seatOptions: { limiter, oracle: oracleFromCards(compiled.cards), ...clef },
  };
}

/** What `arena annotate` takes. */
const ANNOTATE_OPTIONS = {
  model: { type: 'string', default: DEFAULT_ANNOTATOR_MODEL },
  'max-cost': { type: 'string', default: '1' },
  pilot: { type: 'string', multiple: true },
  sample: { type: 'string' },
  concurrency: { type: 'string', default: '8' },
  effort: { type: 'string' },
  cards: { type: 'string' },
} as const;

/** The reasoning efforts `--effort` takes. */
const EFFORTS = ['minimal', 'low', 'medium', 'high'] as const;

/** What `arena verify` takes. */
const VERIFY_OPTIONS = {
  cards: { type: 'string' },
  quiet: { type: 'boolean', default: false },
} as const;

/** `arena run`: the benchmark. */
async function runCommand(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({ args: [...argv], options: RUN_OPTIONS });

  const deckPath = values.deck;
  if (deckPath === undefined) {
    throw new Error(
      'give --deck <file>: which deck the benchmark is about is the one thing it cannot guess',
    );
  }

  const pilot = pilotName(values.pilot, '--pilot');
  const opponentPilot = pilotName(values['opponent-pilot'] ?? pilot, '--opponent-pilot');
  const games = count(values.games, '--games');
  const { source, compiled, parallelism, concurrency, turnLimit, seatOptions } = benchmark(values, [
    pilot,
    opponentPilot,
  ]);
  const allowPartial = values['allow-partial'];

  const deck = loadDeck(deckPath, source, compiled);
  const opponents = opponentsOf(values.vs ?? []);
  const outDir = values.out ?? benchmarkDir(repoRoot(), deck.deck.name);

  const subject = seat(pilot, seatOptions);
  const opposite = seat(opponentPilot, seatOptions);

  console.log(
    `${deck.deck.name} (${describe(deck)}) as ${pilot} vs ${String(opponents.length)} opponent(s) ` +
      `as ${opponentPilot}\n${String(games)} games each, seed ${values.seed}, turn limit ` +
      `${String(turnLimit)}, ${String(parallelism)} at once, ${String(concurrency)} call(s) at once\n`,
  );

  const startedAt = new Date();
  const started = performance.now();
  const matches: MatchSummary[] = [];
  for (const [index, opponentPath] of opponents.entries()) {
    const opponent = loadDeck(opponentPath, source, compiled);
    console.log(
      `${String(index + 1)}/${String(opponents.length)} ${opponent.deck.name} — ${describe(opponent)}`,
    );

    const { summary } = await runMatch({
      deckA: deck,
      deckB: opponent,
      agentA: subject,
      agentB: opposite,
      games,
      // Each match gets its own seed, derived from the run's and the opponent's
      // name, so that the games against one opponent are reproducible on their
      // own and two opponents never play the same shuffles.
      seed: `${values.seed}-${slug(opponent.deck.name)}`,
      parallelism,
      outDir: join(outDir, slug(opponent.deck.name)),
      cardsDir: source.cardsDir,
      turnLimit,
      allowPartial,
      onGame: (progress) =>
        console.log(
          `    game ${String(progress.game + 1)}/${String(games)}: ${progress.subject} in ` +
            `${String(progress.result.turns)} turns ` +
            `(${progress.seconds.toFixed(1)}s, ${dollars(progress.costUsd)})`,
        ),
    });
    matches.push(summary);
    console.log('');
  }

  const report: RunReport = summariseRun({
    deck: deck.deck.name,
    deckFile: deckPath,
    pilot,
    opponentPilot,
    games,
    seed: values.seed,
    turnLimit,
    parallelism,
    allowPartial,
    startedAt: startedAt.toISOString(),
    seconds: (performance.now() - started) / 1000,
    matches,
  });
  writeJson(join(outDir, 'run.json'), report);

  console.log(renderRun(report));
  console.log(`\nwritten to ${outDir}`);
}

/** `arena compare`: every pilot against every other, over the same decks and seeds. */
async function compareCommand(argv: readonly string[]): Promise<void> {
  const { values } = parseArgs({ args: [...argv], options: COMPARE_OPTIONS });

  const pilots = values.pilots.split(',').map((name) => pilotName(name.trim(), '--pilots'));
  const games = count(values.games, '--games');
  const paidGames =
    values['paid-games'] === undefined ? games : count(values['paid-games'], '--paid-games');
  const { source, compiled, parallelism, turnLimit, seatOptions } = benchmark(values, pilots);
  const allowPartial = values['allow-partial'];
  const decks = opponentsOf(values.decks.split(',').map((it) => it.trim())).map((path) =>
    loadDeck(path, source, compiled),
  );
  const outDir = values.out ?? benchmarkDir(repoRoot(), 'pilots');
  const maxCost =
    values['max-cost'] === undefined ? {} : { maxCostUsd: dollarsOf(values['max-cost']) };

  console.log(
    `${String(decks.length)} decks, pilots ${pilots.join(', ')}: ${String(games)} games per ` +
      `ordered deck pair (${String(paidGames)} with a paid pilot), seed ${values.seed}, turn ` +
      `limit ${String(turnLimit)}, ${String(parallelism)} at once\n`,
  );
  for (const deck of decks) console.log(`  ${deck.deck.name} — ${describe(deck)}`);
  console.log('');

  let spent = 0;
  const report = await runComparison({
    decks,
    seats: pilots.map((pilot) => seat(pilot, seatOptions)),
    games,
    paidGames,
    seed: values.seed,
    parallelism,
    outDir,
    cardsDir: source.cardsDir,
    turnLimit,
    allowPartial,
    ...maxCost,
    resume: values.resume,
    onMatch: (match) => {
      spent += match.costUsd;
      console.log(
        `  ${match.pilot} vs ${match.opponentPilot}: ${match.deck} vs ${match.opponent} ` +
          `${String(match.wins)}-${String(match.losses)}-${String(match.draws)} ` +
          `(${dollars(match.costUsd)}, ${dollars(spent)} so far)`,
      );
    },
  });

  console.log(`\n${dollars(report.totalCostUsd)} in all, written to ${outDir}`);
}

/** `arena verify`: play the files back and check they come out the same. */
async function verifyCommand(argv: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: VERIFY_OPTIONS,
    allowPositionals: true,
  });

  const target = positionals[0];
  if (target === undefined) throw new Error('give a directory of game files, or one game file');
  if (positionals.length > 1) throw new Error('verify takes one directory or one file at a time');

  const files = target.endsWith('.json') ? [target] : gameFilesIn(target);
  if (files.length === 0) throw new Error(`no game-*.json files under ${target}`);

  const engine = await openCards(values.cards ?? join(repoRoot(), 'data/cards/compiled'));
  let verdicts;
  try {
    verdicts = await verifyReplays(files, engine);
  } finally {
    await engine.stop();
  }

  if (!values.quiet) {
    for (const verdict of verdicts) {
      const note = verdict.problem === undefined ? '' : ` — ${verdict.problem}`;
      console.log(`${verdict.ok ? 'ok  ' : 'FAIL'} ${verdict.file}${note}`);
    }
  }

  const failed = verdicts.filter((verdict) => !verdict.ok);
  console.log(
    `\n${String(verdicts.length - failed.length)}/${String(verdicts.length)} game files replayed to the same game`,
  );
  if (failed.length > 0) {
    throw new Error(
      `${String(failed.length)} of ${String(verdicts.length)} game files do not replay`,
    );
  }
}

/** `arena annotate`: review a played run's pilot decisions for blunders. */
async function annotateCommand(argv: readonly string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    options: ANNOTATE_OPTIONS,
    allowPositionals: true,
  });
  const dir = positionals[0];
  if (dir === undefined || positionals.length > 1) {
    throw new Error('give one run directory: annotate reviews every game-*.json under it');
  }
  const effort = values.effort;
  if (effort !== undefined && !(EFFORTS as readonly string[]).includes(effort)) {
    throw new Error(`--effort wants one of ${EFFORTS.join(', ')}, not ${JSON.stringify(effort)}`);
  }
  const maxCostUsd = dollarsOf(values['max-cost']);
  const sample = values.sample === undefined ? undefined : count(values.sample, '--sample');
  const pilots =
    values.pilot === undefined
      ? undefined
      : new Set(values.pilot.flatMap((it) => it.split(',')).map((it) => it.trim()));

  const client = openRouterFromEnv();
  const cardsDir = values.cards ?? deckSource().cardsDir;
  const oracle = oracleFromCards(readCompiled({ ...deckSource(), cardsDir }).cards);
  const engine = await openCards(cardsDir);
  console.log(
    `reviewing ${dir} with ${values.model}` +
      `${sample === undefined ? '' : `, up to ${String(sample)} decisions a game`}` +
      `, at most ${dollars(maxCostUsd)}\n`,
  );
  let report;
  try {
    report = await annotateRun({
      dir,
      points: (record) => pilotDecisions(engine, record, oracle, pilots),
      client,
      model: values.model,
      ...(effort === undefined ? {} : { reasoningEffort: effort as (typeof EFFORTS)[number] }),
      ...(sample === undefined ? {} : { sample }),
      maxCostUsd,
      concurrency: count(values.concurrency, '--concurrency'),
      onGame: (file, annotations, spent) => {
        const found = annotations.filter((it) => it.verdict != null).length;
        const failed = annotations.filter((it) => it.verdict === undefined).length;
        console.log(
          `  ${file}: ${String(annotations.length)} reviewed, ${String(found)} blunder(s)` +
            `${failed === 0 ? '' : `, ${String(failed)} failed`} (${dollars(spent)} so far)`,
        );
      },
    });
  } finally {
    await engine.stop();
  }

  console.log('');
  for (const [pilot, it] of Object.entries(report.pilots)) {
    console.log(
      `${pilot}: ${String(it.per100.total)} blunders per 100 decisions ` +
        `(minor ${String(it.per100.minor)}, major ${String(it.per100.major)}, ` +
        `game-losing ${String(it.per100['game-losing'])}) over ${String(it.decisions)} reviewed`,
    );
  }
  if (report.stoppedBecause !== null) console.log(`stopped early: ${report.stoppedBecause}`);
  console.log(`\n${dollars(report.costUsd)} in all, written to ${dir}`);
}

/** The words after `arena`, and what each one does. */
const COMMANDS: readonly CliCommand[] = [
  {
    name: 'run',
    describe: 'play a deck against an opponent [--deck <file> --vs starters|<deck file> …]',
    run: (argv) => runCommand(argv),
  },
  {
    name: 'compare',
    describe: 'play pilots against each other over the same decks and seeds [--pilots a,b,…]',
    run: (argv) => compareCommand(argv),
  },
  {
    name: 'annotate',
    describe: 'review a played run’s pilot decisions for blunders [<run-dir>]',
    run: (argv) => annotateCommand(argv),
  },
  {
    name: 'verify',
    describe: 'replay a run’s game files and check they come out the same [<dir|file>]',
    run: (argv) => verifyCommand(argv),
  },
];

/** `starters`, or one or more deck files: what `--vs` and `--decks` name. */
function opponentsOf(vs: readonly string[]): string[] {
  if (vs.length === 0) {
    throw new Error('give --vs starters or --vs <deck file>: a benchmark needs an opponent');
  }
  const paths = vs.flatMap((value) => (value === 'starters' ? listStandardStarters() : [value]));
  if (paths.length === 0) {
    throw new Error(
      '`--vs starters` found no Standard-legal starters — see data/decks/starters/README.md',
    );
  }
  return paths;
}

/** A number the user typed, or a sentence saying which flag was wrong. */
function count(value: string, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error(`${flag} wants a whole number of at least 1, not ${JSON.stringify(value)}`);
  }
  return parsed;
}

/** A dollar amount the user typed. */
function dollarsOf(value: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`--max-cost wants a positive number of dollars, not ${JSON.stringify(value)}`);
  }
  return parsed;
}

/** A pilot name the user typed. */
function pilotName(value: string, flag: string): PilotName {
  if (!isPilotName(value)) {
    throw new Error(`${flag} wants one of ${PILOT_NAMES.join(', ')}, not ${JSON.stringify(value)}`);
  }
  return value;
}

/** How much of one deck the engine can play, for the line above its games. */
function describe(loaded: LoadedDeck): string {
  const kept = loaded.deck.cards.length;
  if (loaded.stripped.length === 0) return `${String(kept)} cards`;
  const dropped = loaded.stripped.reduce((total, entry) => total + entry.count, 0);
  return `${String(kept)} cards, ${String(dropped)} dropped as unplayable`;
}

/** What `arena` does, and every dial a run takes. */
function usage(): string {
  const width = Math.max(...COMMANDS.map((command) => command.name.length));
  const lines = COMMANDS.map((command) => `  ${command.name.padEnd(width)}  ${command.describe}`);
  return [
    'Usage: arena <command> [options]',
    '',
    ...lines,
    '',
    'run:    --deck <file> --vs <starters|deck.json> [--games N] [--seed S]',
    '        [--pilot random|greedy|haiku|sonnet|llm|clef] [--opponent-pilot <pilot>]',
    '        [--parallelism N] [--concurrency N] [--turn-limit N] [--out <dir>]',
    '        [--cards <dir>] [--support <file>] [--allow-partial]',
    '',
    'compare: [--decks starters|<deck file>,…] [--pilots greedy,random,clef] [--games N]',
    '        [--paid-games N] [--max-cost USD] [--resume] [--seed S] [--parallelism N]',
    '        [--concurrency N] [--turn-limit N] [--out <dir>] [--cards <dir>]',
    '        [--support <file>] [--allow-partial]',
    '',
    'annotate: <run-dir> [--model <openrouter id>] [--max-cost USD] [--pilot <name>]…',
    '        [--sample N] [--concurrency N] [--effort minimal|low|medium|high] [--cards <dir>]',
    '',
    'verify: <dir|file> [--cards <dir>] [--quiet]',
  ].join('\n');
}

async function main(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    console.log(usage());
    return 0;
  }

  const command = COMMANDS.find((candidate) => candidate.name === name);
  if (command === undefined) {
    console.error(`arena: unknown command '${name}'\n\n${usage()}`);
    return 1;
  }

  try {
    await command.run(rest);
    return 0;
  } catch (error) {
    console.error(`arena ${name}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
