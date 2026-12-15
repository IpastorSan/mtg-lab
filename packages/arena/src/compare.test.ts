/**
 * The comparison's arithmetic, on games written by hand.
 *
 * What matters: the round-robin covers every ordered deck pair once per pilot
 * pair, a paid pilot plays fewer games on the *same* seeds, and a game is
 * credited to the pilot that won it whichever seat that pilot sat in — the
 * seats alternate, so a tally that read "seat zero won" would credit the wrong
 * pilot half the time.
 */
import { describe, expect, it } from 'vitest';

import type { PilotDecisionEntry } from '@mtg-lab/pilots';

import {
  ComparisonTally,
  deckPairs,
  gamesFor,
  matchSeed,
  pilotPairs,
  renderComparison,
} from './compare.js';
import type { GameRecord } from './record.js';

/** A game between two pilots, `first` in seat `firstSeat`, ending as told. */
function game(options: {
  first: string;
  second: string;
  firstSeat: 0 | 1;
  winner: string | null;
  turns?: number;
  costUsd?: number;
  pilotLog?: readonly PilotDecisionEntry[];
}): GameRecord {
  const seatOf = (name: string): 0 | 1 =>
    name === options.first ? options.firstSeat : options.firstSeat === 0 ? 1 : 0;
  const agents = [options.first, options.second]
    .map((name) => ({
      name,
      player: seatOf(name),
      decisions: name === options.first ? 40 : 60,
      costUsd: name === 'clef' ? (options.costUsd ?? 0) : 0,
      calls: name === 'clef' ? 2 : 0,
      concession: null,
    }))
    .sort((left, right) => left.player - right.player);
  const turns = options.turns ?? 10;
  return {
    seed: 'seed',
    cardsHash: '0123456789abcdef',
    turnLimit: 30,
    decks: [
      { name: 'A', cards: [] },
      { name: 'B', cards: [] },
    ],
    agents,
    result: {
      winner: options.winner === null ? null : seatOf(options.winner),
      reason: options.winner === null ? 'turnLimit' : 'opponentLost',
      turns,
      finalLife: [0, 0],
    },
    decisions: [],
    events: [],
    pilotLog: options.pilotLog ?? [],
  };
}

/** One logged model decision by the pilot in `player`. */
function logged(player: number, latencyMs: number, recovery?: 'timeout'): PilotDecisionEntry {
  return {
    gameId: 'g',
    player,
    turn: 1,
    requestKind: 'priority',
    render: '',
    response: { attempts: 1, recovery },
    model: 'clef-flash',
    promptVersion: '1',
    usage: { input: 0, cached: 0, cacheWrite: 0, output: 0 },
    costUsd: 0.0001,
    latencyMs,
    auto: false,
  };
}

const CONTEXT = {
  decks: ['A', 'B'],
  seed: 'bench',
  turnLimit: 30,
  allowPartial: true,
  droppedCards: { A: 3 },
  startedAt: '2026-12-15T22:00:00.000Z',
  seconds: 90,
};

describe('the round-robin', () => {
  it('pairs every two distinct pilots once, in the order they were named', () => {
    expect(pilotPairs(['greedy', 'random', 'clef'])).toEqual([
      ['greedy', 'random'],
      ['greedy', 'clef'],
      ['random', 'clef'],
    ]);
  });

  it('plays every ordered pair of distinct decks: ten decks are ninety', () => {
    expect(deckPairs(['a', 'b', 'c'])).toEqual([
      ['a', 'b'],
      ['a', 'c'],
      ['b', 'a'],
      ['b', 'c'],
      ['c', 'a'],
      ['c', 'b'],
    ]);
    expect(deckPairs([...'abcdefghij'])).toHaveLength(90);
  });

  it('seeds a match by its decks alone, so every pilot pair is dealt the same games', () => {
    expect(matchSeed('bench', 'Cat Attack', 'Reckless Raid')).toBe(
      'bench-cat-attack-vs-reckless-raid',
    );
    expect(matchSeed('bench', 'Reckless Raid', 'Cat Attack')).not.toBe(
      matchSeed('bench', 'Cat Attack', 'Reckless Raid'),
    );
  });

  it('plays the paid games for any pair with a paid pilot in it', () => {
    expect(gamesFor(['greedy', 'random'], 10, 2)).toBe(10);
    expect(gamesFor(['greedy', 'clef'], 10, 2)).toBe(2);
    expect(gamesFor(['clef', 'random'], 10, 2)).toBe(2);
  });
});

describe('the tally', () => {
  it('credits the pilot that won, whichever seat it sat in', () => {
    const tally = new ComparisonTally();
    const pair = ['greedy', 'random'] as const;
    tally.addGame(
      pair,
      game({ first: 'greedy', second: 'random', firstSeat: 0, winner: 'greedy' }),
    );
    tally.addGame(
      pair,
      game({ first: 'greedy', second: 'random', firstSeat: 1, winner: 'greedy' }),
    );
    tally.addGame(
      pair,
      game({ first: 'greedy', second: 'random', firstSeat: 1, winner: 'random' }),
    );
    tally.addGame(
      pair,
      game({ first: 'greedy', second: 'random', firstSeat: 0, winner: null, turns: 30 }),
    );
    tally.addMatch(pair, 4, {
      pilot: 'greedy',
      opponentPilot: 'random',
      deck: 'A',
      opponent: 'B',
      games: 5,
      wins: 2,
      losses: 1,
      draws: 1,
      failed: 1,
      meanTurns: 15,
      costUsd: 0,
    });

    const report = tally.report({ ...CONTEXT, pilots: ['greedy', 'random'] });
    expect(report.pairs).toEqual([
      {
        pilots: pair,
        gamesPerDeckPair: 4,
        games: 5,
        wins: 2,
        losses: 1,
        draws: 1,
        failed: 1,
        // Draws and the game that threw are in the denominator.
        winRate: 2 / 5,
        meanTurns: 15,
        turnLimitGames: 1,
      },
    ]);
    expect(report.pilotResults.map((it) => [it.pilot, it.games, it.decisionsPerGame])).toEqual([
      ['greedy', 4, 40],
      ['random', 4, 60],
    ]);
    expect(report.pilotResults[0]?.meanLatencyMs).toBeNull();
  });

  it('reads latency, cost and fallbacks off the model pilot’s own log lines', () => {
    const tally = new ComparisonTally();
    const pair = ['greedy', 'clef'] as const;
    // Clef in seat one: its log lines are the ones with player 1.
    tally.addGame(
      pair,
      game({
        first: 'greedy',
        second: 'clef',
        firstSeat: 0,
        winner: 'clef',
        costUsd: 0.002,
        pilotLog: [logged(1, 200), logged(1, 400, 'timeout')],
      }),
    );
    const report = tally.report({ ...CONTEXT, pilots: ['greedy', 'clef'] });
    const clef = report.pilotResults.find((it) => it.pilot === 'clef');
    expect(clef).toMatchObject({
      games: 1,
      callsPerGame: 2,
      meanLatencyMs: 300,
      costUsd: 0.002,
      fallbacks: 1,
    });
    expect(report.totalCostUsd).toBe(0.002);
    expect(report.pairs[0]).toMatchObject({ wins: 0, losses: 1 });
  });
});

describe('the table', () => {
  it('reads the matrix from either side of a pair and says the decks were partial', () => {
    const tally = new ComparisonTally();
    const pair = ['greedy', 'random'] as const;
    for (const winner of ['greedy', 'greedy', 'greedy', 'random']) {
      tally.addGame(pair, game({ first: 'greedy', second: 'random', firstSeat: 0, winner }));
    }
    const markdown = renderComparison(tally.report({ ...CONTEXT, pilots: ['greedy', 'random'] }));
    expect(markdown).toContain('| greedy | — | 75.0% |');
    expect(markdown).toContain('| random | 25.0% | — |');
    expect(markdown).toContain('**Partial decks.**');
    expect(markdown).toContain('Copies dropped: A 3.');
    expect(markdown).toContain('| random | 4 | 60.0 | 0.0 | no model |');
  });
});
