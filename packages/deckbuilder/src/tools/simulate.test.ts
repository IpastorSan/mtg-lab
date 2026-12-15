import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type {
  GameProgress,
  LoadedDeck,
  MatchOptions,
  MatchResult,
  PilotName,
  Seat,
  Stripped,
} from '@mtg-lab/arena';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { addCard, createDeck, type Deck } from '../deck.js';
import { fixtureDb, ref } from '../fixtures.js';
import { openPool } from '../pool.js';
import {
  deckShow,
  latestSimulation,
  simulateDeck,
  SIMULATION_ENTRY,
  type Simulation,
  type Simulator,
  type ToolContext,
} from './index.js';

let ctx: ToolContext;

beforeEach(() => {
  const db = fixtureDb();
  ctx = { db, pool: openPool(db), support: {} };
});

afterEach(() => {
  ctx.db.close();
});

type Outcome = readonly ['win' | 'loss' | 'draw', number];

/** `W12` a win in 12 turns, `L9` a loss in 9, `T30` a draw at the turn limit. */
function games(script: string): Outcome[] {
  return script.split(' ').map((token) => {
    const turns = Number(token.slice(1));
    const kind = token[0] === 'W' ? 'win' : token[0] === 'L' ? 'loss' : 'draw';
    return [kind, turns];
  });
}

const STARTERS = ['/s/aerial-domination.json', '/s/cat-attack.json', '/s/goblins-everywhere.json'];
const NAMES: Record<string, string> = {
  '/s/aerial-domination.json': 'Aerial Domination',
  '/s/cat-attack.json': 'Cat Attack',
  '/s/goblins-everywhere.json': 'Goblins Everywhere!',
};

interface Stub {
  readonly simulator: Simulator;
  readonly played: MatchOptions[];
  readonly seats: PilotName[];
}

/**
 * A simulator whose matches are scripted per opponent: `runMatch` stubbed, the
 * deck loader handing back what `stripped` says each file lost.
 */
function stub(
  scripts: Record<string, string>,
  stripped: Record<string, readonly Stripped[]> = {},
): Stub {
  const played: MatchOptions[] = [];
  const seats: PilotName[] = [];
  const simulator: Simulator = {
    starters: STARTERS,
    cardsDir: '/cards',
    load(path): LoadedDeck {
      const name = NAMES[path] ?? (JSON.parse(readFileSync(path, 'utf8')) as { name: string }).name;
      const cards = path in NAMES ? 60 : 40;
      return {
        path,
        deck: { name, cards: Array.from({ length: cards }, (_, i) => `card-${String(i)}`) },
        stripped: stripped[path in NAMES ? name : 'deck'] ?? [],
      };
    },
    seat(pilot): Seat {
      seats.push(pilot);
      return { name: pilot, pilot, forGame: () => ({}) as never };
    },
    play(options): Promise<MatchResult> {
      played.push(options);
      const outcomes = games(scripts[options.deckB.deck.name] ?? '');
      outcomes.forEach(([subject, turns], game) => {
        const progress: GameProgress = {
          game,
          seed: `${options.seed}-${String(game)}`,
          result: {
            winner: subject === 'draw' ? null : 0,
            reason: subject === 'draw' ? 'turnLimit' : 'opponentLost',
            turns,
            finalLife: [20, 0],
          },
          subject,
          costUsd: 0,
          seconds: 0.1,
        };
        options.onGame?.(progress);
      });
      const count = (kind: string) => outcomes.filter(([subject]) => subject === kind).length;
      const turns = outcomes.map(([, n]) => n);
      return Promise.resolve({
        files: [],
        summary: {
          deck: options.deckA.deck.name,
          opponent: options.deckB.deck.name,
          pilot: options.agentA.name,
          opponentPilot: options.agentB.name,
          seed: options.seed,
          games: outcomes.length,
          wins: count('win'),
          losses: count('loss'),
          draws: count('draw'),
          failed: 0,
          winRate: count('win') / outcomes.length,
          turns: {
            mean: turns.reduce((a, b) => a + b, 0) / turns.length,
            min: Math.min(...turns),
            max: Math.max(...turns),
          },
          decisions: 0,
          costUsd: 0,
          costPerGameUsd: 0,
          pilotErrors: 0,
          cardsHash: 'hash',
          turnLimit: options.turnLimit ?? 30,
          seconds: 1,
          failures: [],
        },
      });
    },
  };
  return { simulator, played, seats };
}

function boros(name = 'Boros'): Deck {
  return [
    ['Shock', 4],
    ['Boros Recruit', 4],
    ['Mountain', 12],
  ].reduce<Deck>(
    (deck, [card, count]) => addCard(deck, ref(String(card)), Number(count)),
    createDeck(name),
  );
}

const SCRIPTS = {
  'Aerial Domination': 'W10 W12 L9 W11',
  'Cat Attack': 'L8 L9 L10 W14',
  'Goblins Everywhere!': 'W9 L7 T30 W12',
};

describe('simulate_deck', () => {
  it('plays every starter with greedy on both sides and reports the numbers', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const { simulator, played, seats } = stub(SCRIPTS);
    const progress: string[] = [];
    const now = new Date('2026-12-15T20:00:00Z');
    const result = await simulateDeck(
      ctx,
      boros(),
      { games: 4 },
      { simulator, outRoot, onProgress: (line) => progress.push(line), now },
    );

    expect(result.isError).toBe(false);
    expect(seats).toEqual(['greedy']);
    expect(played.map((match) => [match.deckB.deck.name, match.games, match.seed])).toEqual([
      ['Aerial Domination', 4, 'deckbuilder-aerial-domination'],
      ['Cat Attack', 4, 'deckbuilder-cat-attack'],
      ['Goblins Everywhere!', 4, 'deckbuilder-goblins-everywhere'],
    ]);
    expect(played.every((match) => match.allowPartial === true)).toBe(true);
    // The deck went to the arena in the list form it loads.
    const deckFile = join(outRoot, 'boros', 'deck.json');
    expect(JSON.parse(readFileSync(deckFile, 'utf8'))).toMatchObject({
      name: 'Boros',
      cards: expect.arrayContaining([expect.stringMatching(/^4 \[.*\] Shock$/)]) as unknown,
    });

    expect(progress).toHaveLength(12);
    expect(progress[0]).toBe('vs Aerial Domination (1/3): game 1/4, win in 10 turns; 1-0-0 so far');

    const sim = result.details;
    expect(sim?.total).toEqual({
      games: 12,
      wins: 6,
      losses: 5,
      draws: 1,
      failed: 0,
      winRate: 0.5,
      meanTurns: (42 + 41 + 58) / 12,
      turnLimit: 1,
    });
    // One loss each: the lower win rate is the worse matchup.
    expect(sim?.mostLost.map((m) => m.opponent)).toEqual([
      'Cat Attack',
      'Goblins Everywhere!',
      'Aerial Domination',
    ]);
    expect(sim?.at).toBe(now.toISOString());
    expect(result.text).toBe(
      [
        'Simulated "Boros": 4 games against each of 3 starters (greedy on both sides, turn limit 30).',
        'Overall: 6-5-1, 50.0% won, 11.8 turns on average; 1 game hit the turn limit.',
        'opponent | W-L-D | win rate | mean turns | turn limit',
        'Aerial Domination | 3-1-0 | 75.0% | 10.5 | 0',
        'Cat Attack | 1-3-0 | 25.0% | 10.3 | 0',
        'Goblins Everywhere! | 2-1-1 | 50.0% | 14.5 | 1',
        'Most lost: Cat Attack (3 of 4), Goblins Everywhere! (1 of 4), Aerial Domination (1 of 4).',
        `Games: ${join(outRoot, 'boros')} (replay them with \`pnpm arena verify <dir> --quiet\`).`,
      ].join('\n'),
    );
  });

  it('defaults to 10 games against the first 3 starters, and takes starters by name', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const first = stub({});
    await simulateDeck(ctx, boros(), {}, { simulator: first.simulator, outRoot });
    expect(first.played.map((match) => match.games)).toEqual([10, 10, 10]);

    const named = stub(SCRIPTS);
    const result = await simulateDeck(
      ctx,
      boros(),
      { opponents: ['cat attack', 'Goblins Everywhere!'], games: 4, pilot: 'clef' },
      { simulator: named.simulator, outRoot },
    );
    expect(named.played.map((match) => match.deckB.deck.name)).toEqual([
      'Cat Attack',
      'Goblins Everywhere!',
    ]);
    expect(named.seats).toEqual(['clef']);
    expect(result.details?.mostLost.map((m) => m.opponent)).toEqual([
      'Cat Attack',
      'Goblins Everywhere!',
    ]);
  });

  it('names the cards the deck played without, and what the starters lost', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const { simulator } = stub(SCRIPTS, {
      deck: [
        { count: 4, name: 'Shock', reason: 'notPlayable', status: 'partial' },
        { count: 2, name: 'Boros Recruit', reason: 'notCompiled' },
      ],
      'Cat Attack': [{ count: 11, name: 'Claws Out', reason: 'notCompiled' }],
    });
    const result = await simulateDeck(
      ctx,
      boros(),
      { starters: 2, games: 4 },
      { simulator, outRoot },
    );
    expect(result.text).toContain(
      'Played without 6 copies the engine cannot simulate yet: 4 Shock (partial), ' +
        '2 Boros Recruit (not compiled yet). These numbers are a smoke test of a smaller deck, ' +
        'not a benchmark; compile_missing_cards says what those cards need.',
    );
    expect(result.text).toContain('The starters played without cards too: Cat Attack 11.');
    expect(result.details?.dropped).toHaveLength(2);
  });

  it('refuses what it cannot run, as a sentence', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const { simulator, played } = stub(SCRIPTS);
    const ask = (deck: Deck | null, params: object) =>
      simulateDeck(ctx, deck, params, { simulator, outRoot });
    expect((await ask(null, {})).text).toMatch(/^There is no deck to simulate yet/);
    expect((await ask(boros(), { games: 0 })).text).toBe(
      'games must be a whole number from 1 to 100, not 0',
    );
    expect((await ask(boros(), { starters: 4 })).text).toBe(
      'starters must be a whole number from 1 to 3, not 4',
    );
    expect((await ask(boros(), { pilot: 'bob' })).text).toMatch(
      /^pilot must be one of random, greedy/,
    );
    expect((await ask(boros(), { opponents: ['Nope'] })).text).toBe(
      'No starter deck "Nope". The starters: aerial-domination, cat-attack, goblins-everywhere.',
    );
    expect(played).toHaveLength(0);
  });

  it('refuses a deck the engine can play too little of', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const { simulator, played } = stub(SCRIPTS);
    const tiny: Simulator = {
      ...simulator,
      load: (path) => {
        const loaded = simulator.load(path);
        return path in NAMES ? loaded : { ...loaded, deck: { ...loaded.deck, cards: ['a'] } };
      },
    };
    const result = await simulateDeck(ctx, boros(), {}, { simulator: tiny, outRoot });
    expect(result.text).toMatch(/^Only 1 of the deck's cards can be played by the engine/);
    expect(played).toHaveLength(0);
  });

  it('stops between opponents once aborted, and says so', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const { simulator, played } = stub(SCRIPTS);
    const abort = new AbortController();
    const result = await simulateDeck(
      ctx,
      boros(),
      { games: 4 },
      {
        simulator,
        outRoot,
        signal: abort.signal,
        onProgress: () => {
          abort.abort();
        },
      },
    );
    expect(played).toHaveLength(1);
    expect(result.details?.stopped).toBe(true);
    expect(result.text).toContain('Stopped early: the rest were not played.');
  });

  it('rewrites the deck’s directory each run', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const { simulator } = stub(SCRIPTS);
    await simulateDeck(ctx, boros(), { games: 4 }, { simulator, outRoot });
    const stale = join(outRoot, 'boros', 'stale.json');
    writeFileSync(stale, '{}');
    await simulateDeck(ctx, boros(), { starters: 1, games: 4 }, { simulator, outRoot });
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(join(outRoot, 'boros', 'deck.json'))).toBe(true);
  });
});

describe('the last simulation in a session', () => {
  it('is restored from the branch and shown by deck_show, saying whether the deck moved', async () => {
    const outRoot = mkdtempSync(join(tmpdir(), 'deckbuilder-sim-'));
    const { simulator } = stub(SCRIPTS);
    const deck = boros();
    const sim = (await simulateDeck(ctx, deck, { games: 4 }, { simulator, outRoot })).details;
    const entries = [
      { type: 'custom', customType: SIMULATION_ENTRY, data: { not: 'a simulation' } },
      { type: 'custom', customType: SIMULATION_ENTRY, data: sim },
      { type: 'message' },
    ];
    const restored = latestSimulation(entries) as Simulation;
    expect(restored).toBe(sim);
    expect(latestSimulation([])).toBeNull();

    const line =
      'won over 12 games against 3 starters; most lost to Cat Attack, Goblins Everywhere!, ' +
      'Aerial Domination.';
    expect(deckShow(ctx, deck, restored).text).toContain(
      `Last simulation (this list, greedy): 50.0% ${line}`,
    );
    const changed = { ...deck, main: deck.main.slice(1) };
    expect(deckShow(ctx, changed, restored).text).toContain(
      `Last simulation (an earlier list, greedy): 50.0% ${line}`,
    );
    expect(deckShow(ctx, deck).text).not.toContain('Last simulation');
  });
});
