/**
 * A match: `games` games of two decks, played as fast as the machine and the
 * API allow, written down beside each other.
 *
 * # One bridge per worker, and games dealt round-robin
 *
 * A game is sequential by the rules of Magic; the parallelism is *across* games,
 * which `docs/plan.md` states plainly and which the Rust arena does with rayon
 * and this one does with a bridge process per worker. Game `i` goes to worker
 * `i mod workers`, so which worker plays which game does not depend on how long
 * anything took — the same run with the same parallelism plays the same games in
 * the same places, and a slower machine changes only the clock.
 *
 * Each worker loads the cards once and keeps its session for the whole match:
 * `load_cards` is a parse of every compiled card, and doing it per game would
 * cost more than most games. Every worker's `cards_hash` is checked against the
 * first one's, because two sessions that loaded different cards would produce
 * two halves of a benchmark that look exactly the same.
 *
 * Who sits where — and why nobody forces who is on the play — is {@link seatOf}'s
 * business; the upshot is that seats alternate and turn order comes from the
 * engine's own coin flip, so that every game can be replayed.
 *
 * # What is written, and when
 *
 * Each game is written the moment it finishes rather than at the end, so a run
 * that dies half way leaves half a benchmark instead of nothing. Game files are
 * `game-<i>.json`; beside them, `summary.json` and `support-report.json`. They
 * are also a *replay request*, which is what `replay.ts` checks.
 *
 * # Cost
 *
 * A game with an LLM on either side costs money, and the number people ask for
 * first is the total: `summary.json` carries the cost per match and the run adds
 * it up. A game that cost nothing says so, rather than being left out.
 */
import { join } from 'node:path';

import { PilotApiError } from '@mtg-lab/pilots';
import { EngineClient, type PlayerId } from '@mtg-lab/engine-client';

import type { Seat } from './agents.js';
import { type LoadedDeck, requireRunnable, supportReport } from './deck.js';
import { gameFile, writeJson } from './paths.js';
import { playGame } from './play.js';
import type { GameRecord } from './record.js';
import { gameSeed } from './seed.js';
import { type MatchSummary, type SummaryInput, summariseMatch } from './summary.js';

/** How the games of one match are set up. */
export interface MatchOptions {
  /** The deck the match is about; it plays the opponent `deckB`. */
  readonly deckA: LoadedDeck;
  /** The opponent. */
  readonly deckB: LoadedDeck;
  /** Who flies the subject deck. A seat, not an agent: a pilot is per game. */
  readonly agentA: Seat;
  /** Who flies the opponent. */
  readonly agentB: Seat;
  /** How many games to play. */
  readonly games: number;
  /** The match seed; game `i` is played on `gameSeed(seed, i)`. */
  readonly seed: string;
  /** How many games to play at once. Clamped to {@link MatchOptions.games}. */
  readonly parallelism: number;
  /** Where the games and the summaries go. */
  readonly outDir: string;
  /** The compiled cards every worker loads. */
  readonly cardsDir: string;
  /** The turn a game is a draw after; the engine's own benchmark limit when absent. */
  readonly turnLimit?: number;
  /** Run even with cards the engine cannot play, and say so in the report. */
  readonly allowPartial?: boolean;
  /** Called as each game finishes, for a progress line. */
  readonly onGame?: (progress: GameProgress) => void;
}

/** One game, as it finished on whichever worker played it. */
export interface GameProgress {
  /** Which game of the match, zero-based. */
  readonly game: number;
  /** The seed it was played on. */
  readonly seed: string;
  /** How it ended. */
  readonly result: GameRecord['result'];
  /** How it came out for the subject deck, which is the thing being measured. */
  readonly subject: 'win' | 'loss' | 'draw';
  /** What both seats cost between them. */
  readonly costUsd: number;
  /** How long it took, in seconds. */
  readonly seconds: number;
}

/** What a match left behind. */
export interface MatchResult {
  /** The numbers, as written to `summary.json`. */
  readonly summary: MatchSummary;
  /** The game files, in index order. Every game has one. */
  readonly files: readonly string[];
}

/**
 * The turn limit a benchmark plays to when nobody says otherwise.
 *
 * The engine's own fuzzing limit is 150 (`arena::TURN_LIMIT`), which is a
 * *rules* bound: it exists so a fuzz run terminates. A benchmark game is not
 * looking for the edges of the rules — it is measuring decks — and thirty turns
 * is past the end of every real game, so a game that reaches it is a game the
 * deck could not win. It is a dial, not a rule: `--turn-limit`.
 */
export const DEFAULT_TURN_LIMIT = 30;

/**
 * Which seat the subject deck takes in game `index`.
 *
 * Alternating in pairs, so that over any even number of games each deck sat in
 * each seat the same number of times: games 0 and 1 have the subject in seat
 * zero, games 2 and 3 have it in seat one, and so on. Seat zero is not neutral —
 * it is asked for its mulligan first and it is listed first in every result — so
 * a benchmark that always put the same deck there would be measuring the seat.
 *
 * # Who is on the play is the engine's coin flip, and has to be
 *
 * `new_game` takes a `startingPlayer`, and this arena does *not* pass one. That
 * is not an oversight: `arena::replay` rebuilds a game from `{cardsHash, seed,
 * decks, decisions, turnLimit}` — the `startingPlayer` is not in a replay
 * request and cannot be, because the Rust runner's `GameRecord` does not carry
 * it either. A game that forced the die would therefore be a game nobody could
 * play back, and this arena's whole claim is that its games can be played back.
 * So the turn order comes from the seed, exactly as it will in the Rust match
 * runner, and who took it is written into every game file: the first event of a
 * game is `gameStarted`, which names the player who went first and the seed they
 * went first on.
 *
 * The upshot for a reader: *seats* alternate by construction, *play/draw* is the
 * engine's flip per game — reproducible from the seed, and worth reading off the
 * game files rather than assuming.
 */
export function seatOf(index: number): PlayerId {
  return Math.floor(index / 2) % 2;
}

/**
 * Play a match and write it down.
 *
 * @throws {PartialDeckError} if either deck is not whole and `allowPartial` is
 * not set, and whatever a pilot threw if it threw {@link PilotApiError} — a bad
 * key or no credit fails identically for every remaining game of the run, so it
 * stops the match instead of filling it with losses that are not the deck's.
 */
export async function runMatch(options: MatchOptions): Promise<MatchResult> {
  const turnLimit = options.turnLimit ?? DEFAULT_TURN_LIMIT;
  if (options.games < 1)
    throw new Error(`a match needs at least one game, not ${String(options.games)}`);
  if (!options.allowPartial) requireRunnable([options.deckA, options.deckB]);

  const workers = Math.min(Math.max(options.parallelism, 1), options.games);
  const report = supportReport([options.deckA, options.deckB], {
    games: options.games,
    allowPartial: options.allowPartial ?? false,
  });
  writeJson(join(options.outDir, 'support-report.json'), report);

  const started = performance.now();
  const live = new Set<EngineClient>();
  const played: { index: number; record: GameRecord }[] = [];
  const failed: { game: number; reason: string }[] = [];
  const files: string[] = [];
  const hashes = new Set<string>();
  let abandoned: unknown;

  /** One bridge, and the games that belong to it. */
  const worker = async (first: number): Promise<void> => {
    const engine = EngineClient.start();
    live.add(engine);
    try {
      await engine.loadCards({ dir: options.cardsDir });
      const { cardsHash } = await engine.cardsHash();
      hashes.add(cardsHash);

      for (let index = first; index < options.games; index += workers) {
        // Another worker hit something no retry can fix; do not start a game
        // that would only fail the same way.
        if (abandoned !== undefined) return;
        const gameStarted = performance.now();
        const seed = gameSeed(options.seed, index);
        const seatA = seatOf(index);
        const subjectFirst = seatA === 0;

        try {
          const record = await playGame({
            engine,
            cardsHash,
            decks: subjectFirst
              ? [options.deckA.deck, options.deckB.deck]
              : [options.deckB.deck, options.deckA.deck],
            seats: subjectFirst
              ? [options.agentA.forGame(seed), options.agentB.forGame(seed)]
              : [options.agentB.forGame(seed), options.agentA.forGame(seed)],
            seed,
            turnLimit,
          });

          const file = gameFile(options.outDir, index);
          writeJson(file, record);
          files[index] = file;
          played.push({ index, record });
          options.onGame?.({
            game: index,
            seed,
            result: record.result,
            subject:
              record.result.winner === null
                ? 'draw'
                : record.result.winner === seatA
                  ? 'win'
                  : 'loss',
            costUsd: record.agents.reduce((total, agent) => total + agent.costUsd, 0),
            seconds: (performance.now() - gameStarted) / 1000,
          });
        } catch (error) {
          // A permanent API failure ends the whole match; anything else is one
          // game that did not happen, and the rest of the match is still worth
          // playing.
          if (error instanceof PilotApiError) {
            abandoned ??= error;
            throw error;
          }
          failed.push({ game: index, reason: describe(error) });
        }
      }
    } finally {
      live.delete(engine);
      await engine.stop();
    }
  };

  try {
    await Promise.all(Array.from({ length: workers }, (_, index) => worker(index)));
  } finally {
    await Promise.all([...live].map((engine) => engine.stop()));
  }

  if (hashes.size > 1) {
    throw new Error(
      `the workers loaded different cards (${[...hashes].join(', ')}): a benchmark cannot mix them`,
    );
  }

  const input: SummaryInput = {
    deck: options.deckA.deck.name,
    opponent: options.deckB.deck.name,
    pilot: options.agentA.name,
    opponentPilot: options.agentB.name,
    seed: options.seed,
    cardsHash: [...hashes][0] ?? '',
    turnLimit,
    seconds: (performance.now() - started) / 1000,
    played: played.sort((left, right) => left.index - right.index),
    failed: failed.sort((left, right) => left.game - right.game),
  };
  const summary = summariseMatch(input);
  writeJson(join(options.outDir, 'summary.json'), summary);

  return { summary, files: files.filter((file) => file !== undefined) };
}

/** A thrown value, in one line, for a report a human reads. */
function describe(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}
