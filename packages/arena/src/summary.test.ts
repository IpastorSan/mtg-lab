/**
 * The summary arithmetic, and the table it prints.
 *
 * The rule that matters is what a win rate is: wins over *all* games, draws in
 * the denominator. A benchmark whose rate went up because games drew would be
 * measuring the turn limit rather than the deck, so that is asserted twice —
 * once in the fraction and once in the printed line. The seat alternation is put
 * to the test too, because a summary that assumed the subject deck was always
 * seat zero would read a self-play match backwards.
 */
import { describe, expect, it } from 'vitest';

import type { GameRecord } from './record.js';
import { dollars, percent, renderRun, summariseMatch, summariseRun } from './summary.js';

/** A game that ended the way the test needs it to, and nothing else in it. */
function game(winner: number | null, turns: number, subjectSeat: 0 | 1, costUsd = 0): GameRecord {
  const first = subjectSeat === 0 ? 'Subject' : 'Opponent';
  const second = subjectSeat === 0 ? 'Opponent' : 'Subject';
  return {
    seed: `seed-${String(turns)}`,
    cardsHash: '0123456789abcdef',
    turnLimit: 30,
    decks: [
      { name: first, cards: ['a'] },
      { name: second, cards: ['b'] },
    ],
    agents: [
      { name: 'greedy', player: 0, decisions: 10, costUsd, calls: 0, concession: null },
      { name: 'greedy', player: 1, decisions: 12, costUsd: 0, calls: 0, concession: null },
    ],
    result: {
      winner,
      reason: winner === null ? 'turnLimit' : 'opponentLost',
      turns,
      finalLife: [1, -1],
    },
    // Two answers per game, so the summary's decision count is a sum of
    // something rather than of empty lists.
    decisions: [
      { player: 0, decision: { kind: 'mulligan', option: 'keep' } },
      { player: 1, decision: { kind: 'mulligan', option: 'keep' } },
    ],
    events: [],
    pilotLog: [],
  };
}

/** One match's worth of input, with the games handed in. */
function input(played: readonly GameRecord[]): Parameters<typeof summariseMatch>[0] {
  return {
    deck: 'Subject',
    opponent: 'Opponent',
    pilot: 'haiku',
    opponentPilot: 'greedy',
    seed: 'bench',
    cardsHash: '0123456789abcdef',
    turnLimit: 30,
    seconds: 12,
    played: played.map((record, index) => ({ index, record })),
    failed: [],
  };
}

describe('summarising a match', () => {
  it('counts wins, losses and draws from wherever the subject deck sat', () => {
    const summary = summariseMatch(
      input([game(0, 9, 0), game(1, 12, 0), game(null, 30, 1), game(1, 7, 1), game(0, 11, 1)]),
    );

    expect(summary.games).toBe(5);
    expect(summary.wins).toBe(2);
    expect(summary.losses).toBe(2);
    expect(summary.draws).toBe(1);
    expect(summary.winRate).toBeCloseTo(2 / 5);
    expect(summary.turns).toEqual({ mean: 13.8, min: 7, max: 30 });
    expect(summary.decisions).toBe(5 * 2);
    expect(summary.pilotErrors).toBe(0);
  });

  it('counts a draw in the denominator rather than leaving it out', () => {
    const allDraws = summariseMatch(input([game(null, 30, 0), game(null, 30, 1)]));
    expect(allDraws.draws).toBe(2);
    expect(allDraws.winRate).toBe(0);
  });

  it('adds up what both seats spent, and counts a seat that gave up', () => {
    const summary = summariseMatch(input([game(0, 9, 0, 0.25), game(0, 9, 1, 0.55)]));
    expect(summary.costUsd).toBeCloseTo(0.8);
    expect(summary.costPerGameUsd).toBeCloseTo(0.4);

    const conceded = summariseMatch({
      ...input([game(0, 9, 0)]),
      played: [
        {
          index: 0,
          record: {
            ...game(0, 9, 0),
            agents: [
              {
                name: 'haiku',
                player: 0,
                decisions: 4,
                costUsd: 0.02,
                calls: 4,
                concession: 'three failed calls in a row',
              },
              { name: 'greedy', player: 1, decisions: 4, costUsd: 0, calls: 0, concession: null },
            ],
          },
        },
      ],
    });
    expect(conceded.pilotErrors).toBe(1);
  });

  it('counts a game that threw as a game, and keeps the reason', () => {
    const summary = summariseMatch({
      ...input([game(0, 9, 0)]),
      failed: [{ game: 1, reason: 'GameDidNotEndError: the game will not end' }],
    });

    expect(summary.games).toBe(2);
    expect(summary.failed).toBe(1);
    expect(summary.losses).toBe(0);
    expect(summary.winRate).toBe(0.5);
    expect(summary.failures[0]?.reason).toContain('will not end');
  });
});

describe('the run table', () => {
  /** Two matches: one won, one lost, with the second against another opponent. */
  function report(allowPartial: boolean): Parameters<typeof summariseRun>[0] {
    return {
      deck: 'Subject',
      deckFile: 'data/decks/built/subject.json',
      pilot: 'greedy',
      opponentPilot: 'greedy',
      games: 2,
      seed: 'bench',
      turnLimit: 30,
      parallelism: 2,
      allowPartial,
      startedAt: '2026-09-17T18:00:00.000Z',
      seconds: 24,
      matches: [
        summariseMatch(input([game(0, 9, 0), game(1, 9, 1)])),
        summariseMatch({
          ...input([
            // The subject deck loses both: once in seat zero, once in seat one.
            game(1, 9, 0),
            game(0, 9, 1),
          ]),
          opponent: 'Goblins Everywhere!',
        }),
      ],
    };
  }

  it('adds the matches up into a run', () => {
    const run = summariseRun(report(false));
    expect(run.totalCostUsd).toBe(0);
    expect(run.costPerGameUsd).toBe(0);
    expect(run.matches).toHaveLength(2);
  });

  it('prints one line per opponent, the totals, and what was asked of whom', () => {
    const printed = renderRun(summariseRun(report(false)));
    const lines = printed.split('\n');

    expect(lines[0]).toMatch(/^Opponent\s+W-L-D\s+Win rate\s+Turns\s+Cost$/u);
    const goblins = lines.find((line) => line.startsWith('Goblins Everywhere!'));
    expect(goblins).toContain('0-2-0');
    expect(goblins).toContain('0.0%');
    const totals = lines.find((line) => line.startsWith('all (2 opponents)'));
    expect(totals).toContain('2-2-0');
    expect(totals).toContain('50.0%');
    expect(totals).toContain('$0.0000');
    expect(printed).toContain(
      'Subject (greedy) vs greedy, 2 games each, seed bench, turn limit 30',
    );
    expect(printed).not.toContain('PARTIAL DECKS');
  });

  it('says out loud when the decks were not whole', () => {
    const printed = renderRun(summariseRun(report(true)));
    expect(printed).toContain('PARTIAL DECKS');
    expect(printed).toContain('not benchmark results');
  });
});

describe('formatting', () => {
  it('says a rate as a percentage and money to four places', () => {
    expect(percent(0)).toBe('0.0%');
    expect(percent(0.4)).toBe('40.0%');
    expect(percent(1)).toBe('100.0%');
    expect(dollars(0)).toBe('$0.0000');
    expect(dollars(0.012345)).toBe('$0.0123');
  });
});
