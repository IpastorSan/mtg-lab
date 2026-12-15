/**
 * `simulate_deck`: the open deck played against starter decks by the arena's
 * own match runner, so the chat can measure a deck and change it in one loop.
 *
 * It is `arena run --allow-partial` from the chat: the deck is written in the
 * list form the arena loads, every card the engine cannot play is dropped and
 * named, and each starter is one `runMatch` on a seed of its own name — the
 * same seeds every time, so a re-simulation after an edit is measured against
 * the same opponents' shuffles. The games land in a scratch directory per
 * deck, rewritten each run, where `pnpm arena verify` can replay them.
 *
 * The arena is reached through a {@link Simulator}, so the tests stub the
 * match runner and the tool's own work — tallying, the turn limit, the
 * most-lost matchups, the text — is what they check.
 */
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import {
  DEFAULT_TURN_LIMIT,
  deckSource,
  isPilotName,
  loadDeck,
  MIN_DECK,
  PILOT_NAMES,
  percent,
  readCompiled,
  runMatch,
  seat,
  slug,
  writeJson,
  type GameProgress,
  type LoadedDeck,
  type MatchOptions,
  type MatchResult,
  type PilotName,
  type Seat,
  type Stripped,
} from '@mtg-lab/arena';
import type { Classifier } from '@mtg-lab/cards/clef';
import { listStandardStarters } from '@mtg-lab/cards/starters';
import { repoRoot } from '@mtg-lab/engine-client';
import { oracleFromCards } from '@mtg-lab/pilots';

import type { Deck } from '../deck.js';
import { toListJson } from '../formats.js';
import type { ToolContext } from './context.js';
import { failure, ok, type ToolOutput } from './result.js';

/** What the arena does for a simulation; {@link arenaSimulator} is the real one. */
export interface Simulator {
  /** The Standard starter decks, absolute paths in name order. */
  readonly starters: readonly string[];
  /** The compiled cards every bridge worker loads. */
  readonly cardsDir: string;
  /** A decklist file restricted to what the engine can play. */
  load(path: string): LoadedDeck;
  /** A seat flown by this pilot. */
  seat(pilot: PilotName): Seat;
  /** One match. */
  play(options: MatchOptions): Promise<MatchResult>;
}

export interface ArenaSimulatorOptions {
  /** The checkout whose compiled cards and starters are used; this one by default. */
  readonly root?: string;
  /** Who answers for a `clef` pilot; Clef from the environment when absent. */
  readonly classifier?: Classifier | (() => Classifier);
}

/**
 * The arena itself: the compiled cards read once per simulation — a compile
 * between two runs is in the second — and one seat per pilot name.
 */
export function arenaSimulator(options: ArenaSimulatorOptions = {}): Simulator {
  const source = deckSource(options.root ?? repoRoot());
  const compiled = readCompiled(source);
  const oracle = oracleFromCards(compiled.cards);
  const { classifier } = options;
  const seats = new Map<PilotName, Seat>();
  return {
    starters: listStandardStarters(),
    cardsDir: source.cardsDir,
    load: (path) => loadDeck(path, source, compiled),
    seat: (pilot) => {
      let made = seats.get(pilot);
      if (made === undefined) {
        const clef =
          pilot !== 'clef' || classifier === undefined
            ? {}
            : { classifier: typeof classifier === 'function' ? classifier() : classifier };
        made = seat(pilot, { oracle, ...clef });
        seats.set(pilot, made);
      }
      return made;
    },
    play: runMatch,
  };
}

export const DEFAULT_GAMES = 10;
export const DEFAULT_STARTERS = 3;
export const MAX_GAMES = 100;
/** The pilot both seats fly unless asked otherwise: free, and the same answer every time. */
export const DEFAULT_PILOT: PilotName = 'greedy';
/** How many games are played at once, as `arena run` defaults to. */
const PARALLELISM = 4;

export interface SimulateParams {
  /** Games against each opponent. */
  readonly games?: number;
  /** How many starters, taken in name order, when `opponents` is absent. */
  readonly starters?: number;
  /** Starter decks by name or file name, instead of the first `starters`. */
  readonly opponents?: readonly string[];
  /** Who flies the deck — and the opponents, unless `opponentPilot` says otherwise. */
  readonly pilot?: string;
  readonly opponentPilot?: string;
}

/** One opponent's games. */
export interface Matchup {
  readonly opponent: string;
  readonly games: number;
  readonly wins: number;
  readonly losses: number;
  readonly draws: number;
  /** Games that did not happen: the engine or a pilot failed. */
  readonly failed: number;
  readonly winRate: number;
  readonly meanTurns: number;
  /** Draws that were the turn limit rather than a game ending. */
  readonly turnLimit: number;
  /** Copies the starter lost to cards the engine cannot play. */
  readonly opponentDropped: number;
}

/** A simulation, as the tool returns it and the session keeps it. */
export interface Simulation {
  readonly deck: string;
  /** The main deck it was run on, so a later `deck_show` can tell whether it still is. */
  readonly fingerprint: string;
  readonly at: string;
  readonly pilot: PilotName;
  readonly opponentPilot: PilotName;
  readonly gamesPerOpponent: number;
  readonly turnLimit: number;
  readonly matchups: readonly Matchup[];
  readonly total: Omit<Matchup, 'opponent' | 'opponentDropped'>;
  /** Up to three opponents, most losses first. */
  readonly mostLost: readonly string[];
  /** What the deck played without. */
  readonly dropped: readonly Stripped[];
  /** Where the games are. */
  readonly outDir: string;
  /** Stopped before every opponent was played. */
  readonly stopped: boolean;
}

export interface SimulateOptions {
  /** The arena, or a function making it — called only once the request is read. */
  readonly simulator: Simulator | (() => Simulator);
  /** Where simulations are written: `<outRoot>/<deck slug>/`, rewritten each run. */
  readonly outRoot: string;
  /** A line after every game, for the tool's streamed progress. */
  readonly onProgress?: (line: string) => void;
  /** Checked between opponents: a match already started plays out. */
  readonly signal?: AbortSignal;
  readonly now?: Date;
}

/** Where simulations go under a root: `data/decks/simulations/`, gitignored. */
export const SIMULATIONS_DIR = 'data/decks/simulations';

/** The main deck as a string that changes whenever a card or a count does. */
export function deckFingerprint(deck: Deck): string {
  return deck.main
    .map((entry) => `${String(entry.count)} ${entry.oracleId ?? entry.name}`)
    .sort()
    .join('|');
}

function wholeNumber(value: number | undefined, fallback: number, max: number, what: string) {
  const n = value ?? fallback;
  return Number.isInteger(n) && n >= 1 && n <= max
    ? n
    : `${what} must be a whole number from 1 to ${String(max)}, not ${String(n)}`;
}

function badPilot(what: string, name: string): string {
  return `${what} must be one of ${PILOT_NAMES.join(', ')}, not "${name}"`;
}

const fold = (name: string): string => slug(name.replace(/\.json$/, ''));

/** The starter files the request names, or a sentence saying which name matched none. */
function opponentsOf(params: SimulateParams, starters: readonly string[]): string[] | string {
  if (starters.length === 0) {
    return 'No Standard starter decks were found: data/decks/starters/README.md lists them.';
  }
  if (params.opponents === undefined || params.opponents.length === 0) {
    const count = wholeNumber(params.starters, DEFAULT_STARTERS, starters.length, 'starters');
    return typeof count === 'string' ? count : starters.slice(0, count);
  }
  const byName = new Map(starters.map((path) => [fold(path.split('/').at(-1) ?? path), path]));
  const chosen: string[] = [];
  for (const name of params.opponents) {
    const path = byName.get(fold(name));
    if (path === undefined) {
      return `No starter deck "${name}". The starters: ${[...byName.keys()].join(', ')}.`;
    }
    chosen.push(path);
  }
  return chosen;
}

function droppedCount(loaded: LoadedDeck): number {
  return loaded.stripped.reduce((sum, entry) => sum + entry.count, 0);
}

function strippedStatus(entry: Stripped): string {
  return entry.reason === 'notCompiled' ? 'not compiled yet' : (entry.status ?? entry.reason);
}

/** `14-15-1`. */
function record(m: { wins: number; losses: number; draws: number }): string {
  return `${String(m.wins)}-${String(m.losses)}-${String(m.draws)}`;
}

/** Run the simulation; every refusal and failure comes back as a sentence. */
export async function simulateDeck(
  ctx: ToolContext,
  deck: Deck | null,
  params: SimulateParams,
  options: SimulateOptions,
): Promise<ToolOutput<Simulation>> {
  if (deck === null || deck.main.length === 0) {
    return failure('There is no deck to simulate yet. Add cards with deck_add.');
  }
  const games = wholeNumber(params.games, DEFAULT_GAMES, MAX_GAMES, 'games');
  if (typeof games === 'string') return failure(games);
  const pilot = params.pilot ?? DEFAULT_PILOT;
  if (!isPilotName(pilot)) return failure(badPilot('pilot', pilot));
  const opponentPilot = params.opponentPilot ?? pilot;
  if (!isPilotName(opponentPilot)) return failure(badPilot('opponentPilot', opponentPilot));

  const simulator =
    typeof options.simulator === 'function' ? options.simulator() : options.simulator;
  const opponents = opponentsOf(params, simulator.starters);
  if (typeof opponents === 'string') return failure(opponents);

  const outDir = join(options.outRoot, deck.slug);
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const deckFile = join(outDir, 'deck.json');
  writeJson(deckFile, toListJson(deck, ctx.pool));
  const subject = simulator.load(deckFile);
  if (subject.deck.cards.length < MIN_DECK) {
    return failure(
      `Only ${String(subject.deck.cards.length)} of the deck's cards can be played by the engine, ` +
        `fewer than the ${String(MIN_DECK)} a simulation needs. compile_missing_cards says what ` +
        'the rest need.',
    );
  }

  const agentA = simulator.seat(pilot);
  const agentB = simulator.seat(opponentPilot);
  const matchups: Matchup[] = [];
  let stopped = false;
  for (const [index, path] of opponents.entries()) {
    if (options.signal?.aborted === true) {
      stopped = true;
      break;
    }
    const opponent = simulator.load(path);
    const name = opponent.deck.name;
    const tally = { wins: 0, losses: 0, draws: 0, turnLimit: 0 };
    const onGame = (game: GameProgress): void => {
      if (game.subject === 'win') tally.wins += 1;
      else if (game.subject === 'loss') tally.losses += 1;
      else tally.draws += 1;
      if (game.result.reason === 'turnLimit') tally.turnLimit += 1;
      const played = tally.wins + tally.losses + tally.draws;
      options.onProgress?.(
        `vs ${name} (${String(index + 1)}/${String(opponents.length)}): game ` +
          `${String(played)}/${String(games)}, ${game.subject} in ${String(game.result.turns)} ` +
          `turns; ${record(tally)} so far`,
      );
    };
    const { summary } = await simulator.play({
      deckA: subject,
      deckB: opponent,
      agentA,
      agentB,
      games,
      seed: `deckbuilder-${slug(name)}`,
      parallelism: PARALLELISM,
      outDir: join(outDir, slug(name)),
      cardsDir: simulator.cardsDir,
      turnLimit: DEFAULT_TURN_LIMIT,
      allowPartial: true,
      onGame,
    });
    matchups.push({
      opponent: name,
      games: summary.games,
      wins: summary.wins,
      losses: summary.losses,
      draws: summary.draws,
      failed: summary.failed,
      winRate: summary.winRate,
      meanTurns: summary.turns.mean,
      turnLimit: tally.turnLimit,
      opponentDropped: droppedCount(opponent),
    });
  }

  const sum = (pick: (m: Matchup) => number): number =>
    matchups.reduce((total, m) => total + pick(m), 0);
  const totalGames = sum((m) => m.games);
  const played = sum((m) => m.games - m.failed);
  const simulation: Simulation = {
    deck: deck.name,
    fingerprint: deckFingerprint(deck),
    at: (options.now ?? new Date()).toISOString(),
    pilot,
    opponentPilot,
    gamesPerOpponent: games,
    turnLimit: DEFAULT_TURN_LIMIT,
    matchups,
    total: {
      games: totalGames,
      wins: sum((m) => m.wins),
      losses: sum((m) => m.losses),
      draws: sum((m) => m.draws),
      failed: sum((m) => m.failed),
      winRate: totalGames === 0 ? 0 : sum((m) => m.wins) / totalGames,
      meanTurns: played === 0 ? 0 : sum((m) => m.meanTurns * (m.games - m.failed)) / played,
      turnLimit: sum((m) => m.turnLimit),
    },
    mostLost: matchups
      .filter((m) => m.losses > 0)
      .sort((a, b) => b.losses - a.losses || a.winRate - b.winRate)
      .slice(0, 3)
      .map((m) => m.opponent),
    dropped: subject.stripped,
    outDir,
    stopped,
  };
  return ok(formatSimulation(simulation), simulation);
}

/** The simulation as the model reads it: the numbers, then what they are worth. */
export function formatSimulation(sim: Simulation): string {
  const { total } = sim;
  const pilots =
    sim.pilot === sim.opponentPilot
      ? `${sim.pilot} on both sides`
      : `${sim.pilot} vs ${sim.opponentPilot}`;
  const limitNote =
    total.turnLimit === 0
      ? 'no game hit the turn limit'
      : `${String(total.turnLimit)} ${total.turnLimit === 1 ? 'game' : 'games'} hit the turn limit`;
  const failedNote = total.failed === 0 ? '' : `; ${String(total.failed)} failed to play`;
  const lines = [
    `Simulated "${sim.deck}": ${String(sim.gamesPerOpponent)} games against each of ` +
      `${String(sim.matchups.length)} starters (${pilots}, turn limit ${String(sim.turnLimit)}).` +
      (sim.stopped ? ' Stopped early: the rest were not played.' : ''),
    `Overall: ${record(total)}, ${percent(total.winRate)} won, ${total.meanTurns.toFixed(1)} ` +
      `turns on average; ${limitNote}${failedNote}.`,
    'opponent | W-L-D | win rate | mean turns | turn limit',
    ...sim.matchups.map((m) =>
      [m.opponent, record(m), percent(m.winRate), m.meanTurns.toFixed(1), String(m.turnLimit)].join(
        ' | ',
      ),
    ),
  ];
  const lost = sim.matchups.filter((m) => sim.mostLost.includes(m.opponent));
  lines.push(
    sim.mostLost.length === 0
      ? 'Most lost: none, no game was lost.'
      : `Most lost: ${sim.mostLost
          .map((name) => lost.find((m) => m.opponent === name))
          .filter((m) => m !== undefined)
          .map((m) => `${m.opponent} (${String(m.losses)} of ${String(m.games)})`)
          .join(', ')}.`,
  );
  if (sim.dropped.length > 0) {
    const copies = sim.dropped.reduce((n, entry) => n + entry.count, 0);
    lines.push(
      `Played without ${String(copies)} ${copies === 1 ? 'copy' : 'copies'} the engine cannot ` +
        `simulate yet: ${sim.dropped
          .map((entry) => `${String(entry.count)} ${entry.name} (${strippedStatus(entry)})`)
          .join(', ')}. These numbers are a smoke test of a smaller deck, not a benchmark; ` +
        'compile_missing_cards says what those cards need.',
    );
  }
  const weakened = sim.matchups.filter((m) => m.opponentDropped > 0);
  if (weakened.length > 0) {
    lines.push(
      `The starters played without cards too: ${weakened
        .map((m) => `${m.opponent} ${String(m.opponentDropped)}`)
        .join(', ')}.`,
    );
  }
  lines.push(`Games: ${sim.outDir} (replay them with \`pnpm arena verify <dir> --quiet\`).`);
  return lines.join('\n');
}

/**
 * One line for `deck_show` about the session's last simulation, and whether it
 * was run on the deck as it stands.
 */
export function simulationLine(sim: Simulation, deck: Deck): string {
  const when = deckFingerprint(deck) === sim.fingerprint ? 'this list' : 'an earlier list';
  const most = sim.mostLost.length === 0 ? '' : `; most lost to ${sim.mostLost.join(', ')}`;
  return (
    `Last simulation (${when}, ${sim.pilot}): ${percent(sim.total.winRate)} won over ` +
    `${String(sim.total.games)} games against ${String(sim.matchups.length)} starters${most}.`
  );
}
