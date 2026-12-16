import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { FIXTURE_GAME, assembleBenchmarks } from '../../../e2e/benchmarks-dir';
import { listRuns, readBenchmark, type RunRoots } from './read';
import { parseComparison, winRateMatrix } from './report';

/**
 * The readers over the committed fixture runs: the real pilot comparison with
 * its matches cut to two decks, and a `run-match` deck run of Cat Attack
 * against two starters, one of which has its game on disk.
 */

let root: string;
let roots: RunRoots;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'mtg-lab-benchmarks-'));
  assembleBenchmarks(join(root, 'benchmarks'));
  roots = { benchmarks: join(root, 'benchmarks'), simulations: join(root, 'simulations') };
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('the win-rate matrix', () => {
  it('reads each cell from the row pilot’s side of its pair', () => {
    const report = parseComparison(
      JSON.parse(readFileSync(join(roots.benchmarks, '2026-12-15-pilots/summary.json'), 'utf8')),
    );
    const matrix = winRateMatrix(report);
    expect(report.pilots).toEqual(['greedy', 'random', 'clef']);
    expect(matrix[0]?.[0]).toEqual({ kind: 'self' });

    // greedy vs random is written from greedy's side: 693 wins of 900.
    const greedyRandom = matrix[0]?.[1];
    const randomGreedy = matrix[1]?.[0];
    if (greedyRandom?.kind !== 'played' || randomGreedy?.kind !== 'played') {
      throw new Error('greedy and random played');
    }
    expect(greedyRandom.rate).toBeCloseTo(0.77);
    expect(greedyRandom.tally.wins).toBe(693);
    expect(randomGreedy.tally.wins).toBe(183);
    expect(randomGreedy.rate).toBeCloseTo(183 / 900);

    // random vs clef stopped at 32 of 90 deck pairs.
    const clefRandom = matrix[2]?.[1];
    if (clefRandom?.kind !== 'played') throw new Error('clef and random played');
    expect(clefRandom.rate).toBeCloseTo(43 / 64);
    expect([clefRandom.deckPairs, clefRandom.allDeckPairs]).toEqual([32, 90]);
  });

  it('marks a pair with no games as unplayed', () => {
    const report = parseComparison(
      JSON.parse(readFileSync(join(roots.benchmarks, '2026-12-15-pilots/summary.json'), 'utf8')),
    );
    const matrix = winRateMatrix({ ...report, pairs: report.pairs.slice(0, 2) });
    expect(matrix[1]?.[2]).toEqual({ kind: 'unplayed' });
    expect(matrix[2]?.[1]).toEqual({ kind: 'unplayed' });
  });
});

describe('listRuns', () => {
  it('lists the comparisons and the deck runs, newest first, a group’s runs one level down', () => {
    const { runs, problems } = listRuns(roots);
    expect(problems).toEqual([]);
    // The comparisons say their minute; the deck runs only their day. The
    // self-play directory is not a run, and the starters and blunders
    // directories are groups of them.
    expect(runs.map((run) => [run.kind, run.ref.segments.join('/'), run.startedAt])).toEqual([
      ['compare', '2026-12-16-blunders/llm-v2', '2026-12-16T09:48:57.591Z'],
      ['compare', '2026-12-15-pilots', '2026-12-16T02:06:32.312Z'],
      ['deck', '2026-12-16-cat-attack', '2026-12-16'],
      ['deck', '2026-12-16-starters/cat-attack', '2026-12-16'],
      ['deck', '2026-12-16-starters/path-of-power', '2026-12-16'],
    ]);
    const [, compare, deck] = runs;
    expect(compare?.title).toBe('greedy · random · clef');
    expect(compare?.games).toBe(900 + 180 + 64);
    expect(compare?.incomplete).toBe('58 matches not played');
    expect(compare?.smokeTest).toBe(true);
    expect(deck?.title).toBe('Cat Attack');
    expect(deck?.games).toBe(5);
    expect(deck?.smokeTest).toBe(true);
    expect(deck?.incomplete).toBeNull();
  });

  it('puts simulations under their own segment', () => {
    // simulate_deck writes `<slug>/deck.json` and one directory per opponent.
    const sim = join(roots.simulations, 'mono-red');
    cpSync(join(roots.benchmarks, FIXTURE_GAME.run), sim, { recursive: true });
    writeFileSyncDeep(join(sim, 'deck.json'), '{}');
    const listed = listRuns(roots).runs.find((run) => run.ref.source === 'simulations');
    expect(listed?.ref.segments).toEqual(['simulations', 'mono-red']);
    expect(readBenchmark(roots, ['simulations', 'mono-red'])).toMatchObject({ kind: 'deck' });
    rmSync(roots.simulations, { recursive: true, force: true });
  });

  it('says why a summary cannot be read rather than dropping the run', () => {
    writeFileSyncDeep(
      join(roots.benchmarks, 'broken/summary.json'),
      '{"pairs": [], "pilotResults": []}',
    );
    const { problems } = listRuns(roots);
    expect(problems.map(({ ref, problem }) => [ref.name, problem])).toEqual([
      ['broken', 'the comparison has no list `decks`'],
    ]);
    rmSync(join(roots.benchmarks, 'broken'), { recursive: true, force: true });
  });
});

describe('readBenchmark', () => {
  it('reads a deck run per opponent, counting turn-limit draws where the games are', () => {
    const run = readBenchmark(roots, ['2026-12-16-cat-attack']);
    if (run === null || typeof run === 'string' || run.kind !== 'deck')
      throw new Error('a deck run');
    expect(run.deck).toBe('Cat Attack');
    expect(run.startedAt).toBe('2026-12-16');
    // Each match is seeded `benchmark-<opponent>`; the run's own seed is what they share.
    expect(run.seed).toBe('benchmark');
    expect(run.matchups.map((it) => [it.opponent, it.wins, it.losses, it.draws])).toEqual([
      ['Morbid Machinations', 1, 3, 0],
      ['Reckless Raid', 0, 0, 1],
    ]);
    const [morbid, reckless] = run.matchups;
    // Morbid Machinations' games were not kept; Reckless Raid's one game was a turn-limit draw.
    expect(morbid?.turnLimitDraws).toBeNull();
    expect(reckless?.turnLimitDraws).toBe(1);
    expect(run.turnLimitDraws).toBeNull();
    expect(reckless?.dropped).toEqual({ deck: 5, opponent: 10 });
    expect(run.stripped.map((card) => card.name)).toEqual(['Claws Out', 'Angelic Destiny']);
    expect(run.smokeTest).toBe(true);
    expect(run.total).toEqual({ games: 5, wins: 1, losses: 3, draws: 1, failed: 0 });
  });

  it('lists a matchup’s games with links into the replay viewer', () => {
    const page = readBenchmark(roots, [FIXTURE_GAME.run, FIXTURE_GAME.opponent]);
    if (page === null || typeof page === 'string' || page.kind !== 'matchup') {
      throw new Error('a matchup');
    }
    expect(page.games).toHaveLength(1);
    expect(page.games[0]).toMatchObject({
      index: 0,
      replayPath: `benchmarks/${FIXTURE_GAME.run}/${FIXTURE_GAME.opponent}/game-0`,
      outcome: 'drawn',
      problem: null,
    });
    expect(page.games[0]?.summary?.turns).toBe(8);
  });

  it('finds a comparison’s match by its pair and its decks', () => {
    const run = readBenchmark(roots, ['2026-12-15-pilots']);
    if (run === null || typeof run === 'string' || run.kind !== 'compare')
      throw new Error('a comparison');
    expect(run.groups.map((group) => group.pilots.join(' vs '))).toEqual([
      'greedy vs random',
      'greedy vs clef',
      'random vs clef',
    ]);
    const [first] = run.groups[0]?.matchups ?? [];
    expect(first?.segments).toEqual([
      '2026-12-15-pilots',
      'greedy-vs-random',
      'cat-attack--reckless-raid',
    ]);
    expect(first?.dropped).toEqual({ deck: 11, opponent: 15 });

    const page = readBenchmark(roots, [
      '2026-12-15-pilots',
      'greedy-vs-random',
      'cat-attack--reckless-raid',
    ]);
    expect(page).toMatchObject({ kind: 'matchup', games: [], matchup: { turnLimitDraws: null } });
  });

  it('reads a group’s run and its matchups one segment deeper', () => {
    const run = readBenchmark(roots, ['2026-12-16-starters', 'path-of-power']);
    expect(run).toMatchObject({
      kind: 'deck',
      deck: 'Path of Power',
      ref: { name: '2026-12-16-starters/path-of-power' },
    });
    const page = readBenchmark(roots, ['2026-12-16-starters', 'path-of-power', 'reckless-raid']);
    expect(page).toMatchObject({
      kind: 'matchup',
      matchup: {
        opponent: 'Reckless Raid',
        wins: 55,
        segments: ['2026-12-16-starters', 'path-of-power', 'reckless-raid'],
      },
    });
    expect(readBenchmark(roots, ['2026-12-16-starters'])).toBeNull();
    expect(readBenchmark(roots, ['2026-12-16-starters', 'nobody'])).toBeNull();
  });

  it('answers null for paths that name nothing, and never leaves the root', () => {
    expect(readBenchmark(roots, [])).toBeNull();
    expect(readBenchmark(roots, ['nowhere'])).toBeNull();
    expect(readBenchmark(roots, ['..', 'etc'])).toBeNull();
    expect(readBenchmark(roots, ['2026-12-15-pilots', 'greedy-vs-random'])).toBeNull();
    expect(readBenchmark(roots, ['2026-12-16-cat-attack', 'nobody'])).toBeNull();
  });
});

function writeFileSyncDeep(file: string, content: string): void {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, content);
}
