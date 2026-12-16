import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assembleBenchmarks } from '../../../e2e/benchmarks-dir';
import type { RunRoots } from '../benchmarks/read';
import { expectedScore, fitRatings, MEAN_RATING, type Result } from './elo';
import { duelsOf, pilotSheets, type ArenaSources } from './pilots';
import { campaignsOf, questsOf } from './quests';
import { readArena } from './read';

/**
 * The Arena's arithmetic: the rating fit on hand-made results, then the pilot
 * sheets, quests and campaigns over the committed fixture runs — the real pilot
 * comparison, the prompt-2 LLM run with its blunder index, the self-play run's
 * `final.json`, a Cat Attack deck run and two starters' runs.
 */

describe('fitRatings', () => {
  const mean = (ratings: Map<string, number>) =>
    [...ratings.values()].reduce((sum, it) => sum + it, 0) / ratings.size;

  it('rates an even pair at the mean, and nobody when there are no results', () => {
    expect(fitRatings([])).toEqual(new Map());
    const ratings = fitRatings([{ a: 'x', b: 'y', wins: 40, losses: 40, draws: 20 }]);
    expect(ratings.get('x')).toBeCloseTo(MEAN_RATING, 6);
    expect(ratings.get('y')).toBeCloseTo(MEAN_RATING, 6);
  });

  it('puts a 3:1 score about 191 points apart, as Elo’s curve says', () => {
    const ratings = fitRatings([{ a: 'x', b: 'y', wins: 3000, losses: 1000, draws: 0 }]);
    const gap = (ratings.get('x') ?? 0) - (ratings.get('y') ?? 0);
    // 400 × log10(3) = 190.85; the anchor's one virtual draw pulls it in by a hair.
    expect(gap).toBeGreaterThan(190);
    expect(gap).toBeLessThan(190.85);
    expect(expectedScore(ratings.get('x') ?? 0, ratings.get('y') ?? 0)).toBeCloseTo(0.75, 3);
    expect(mean(ratings)).toBeCloseTo(MEAN_RATING, 9);
  });

  it('counts a draw as half a win to each side', () => {
    const drawn = fitRatings([{ a: 'x', b: 'y', wins: 50, losses: 0, draws: 100 }]);
    const halves = fitRatings([{ a: 'x', b: 'y', wins: 100, losses: 50, draws: 0 }]);
    expect(drawn.get('x')).toBeCloseTo(halves.get('x') ?? 0, 6);
  });

  it('keeps a pilot that never lost finite', () => {
    const ratings = fitRatings([{ a: 'x', b: 'y', wins: 10, losses: 0, draws: 0 }]);
    expect(Number.isFinite(ratings.get('x'))).toBe(true);
    expect(ratings.get('x')).toBeGreaterThan(ratings.get('y') ?? Infinity);
  });

  it('does not depend on the order the results come in, or which side writes them', () => {
    const results: Result[] = [
      { a: 'greedy', b: 'random', wins: 693, losses: 183, draws: 22 },
      { a: 'greedy', b: 'clef', wins: 139, losses: 39, draws: 2 },
      { a: 'random', b: 'clef', wins: 18, losses: 43, draws: 3 },
    ];
    const forward = fitRatings(results);
    const backward = fitRatings(
      [...results]
        .reverse()
        .map((it) => ({ a: it.b, b: it.a, wins: it.losses, losses: it.wins, draws: it.draws })),
    );
    for (const [name, rating] of forward) expect(backward.get(name)).toBeCloseTo(rating, 6);
    // Greedy beat both; clef beat random but lost to greedy by more.
    const [first, second, third] = [...forward].sort((a, b) => b[1] - a[1]).map(([name]) => name);
    expect([first, second, third]).toEqual(['greedy', 'clef', 'random']);
  });
});

describe('over the fixture runs', () => {
  let root: string;
  let sources: ArenaSources;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'mtg-lab-arena-'));
    assembleBenchmarks(join(root, 'benchmarks'));
    const roots: RunRoots = {
      benchmarks: join(root, 'benchmarks'),
      simulations: join(root, 'simulations'),
    };
    const read = readArena(roots);
    expect(read.problems).toEqual([]);
    sources = read;
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('finds every duel and leaves greedy against greedy out', () => {
    expect(duelsOf(sources).map((it) => [it.source.file, it.pilot, it.opponent, it.games])).toEqual(
      [
        ['2026-12-15-pilots/summary.json', 'greedy', 'clef', 180],
        ['2026-12-15-pilots/summary.json', 'greedy', 'random', 900],
        ['2026-12-15-pilots/summary.json', 'random', 'clef', 64],
        ['2026-12-16-blunders/llm-v2/summary.json', 'llm', 'greedy', 20],
        ['2026-12-16-selfplay/final.json', 'selfplay-v1', 'greedy', 4000],
        ['2026-12-16-selfplay/final.json', 'selfplay-v1', 'greedy-v1', 4000],
      ],
    );
  });

  it('adds up a pilot’s sheet from its own side of every duel', () => {
    const sheets = pilotSheets(sources);
    // greedy-v1 edges greedy only through selfplay-v1, which beat it 65.6% to greedy's 66.35%.
    expect(sheets.map((it) => it.id)).toEqual([
      'selfplay-v1',
      'greedy-v1',
      'greedy',
      'llm',
      'clef',
      'random',
    ]);
    expect(sheets.map((it) => it.rank)).toEqual([1, 2, 3, 4, 5, 6]);
    const greedy = sheets.find((it) => it.id === 'greedy');
    if (greedy === undefined) throw new Error('greedy is on the roster');
    expect(greedy.character.title).toBe('Greedy the Quartermaster');
    // vs random 693-183-22, vs clef 139-39-2, vs llm 10-9-1, vs selfplay-v1 1154-2654-192.
    expect(greedy.record).toEqual({
      games: 900 + 180 + 20 + 4000,
      wins: 693 + 139 + 10 + 1154,
      losses: 183 + 39 + 9 + 2654,
      draws: 22 + 2 + 1 + 192,
      failed: 2,
    });
    expect(greedy.winRate).toBeCloseTo(1996 / 5100);
    // pilotResults: 1078 games at 216.14 decisions, 20 at 232.65.
    expect(greedy.decisionsPerGame?.over).toBe(1098);
    expect(greedy.decisionsPerGame?.value).toBeCloseTo(
      (216.14100185528756 * 1078 + 232.65 * 20) / 1098,
    );
    expect(greedy.costPerGame).toEqual({ value: 0, over: 1098 });
    expect(greedy.blundersPer100).toBeNull();
    // Its deck runs count among its runs, not its duels.
    expect(greedy.runs.map((run) => run.ref.name)).toContain('2026-12-16-starters/cat-attack');

    const llm = sheets.find((it) => it.id === 'llm');
    expect(llm?.character.title).toBe('The Scholar');
    expect(llm?.blundersPer100).toEqual({ value: 33, over: 200 });
    expect(llm?.costPerGame?.value).toBeCloseTo(0.35467471 / 20);

    // The policies have results but no decision or cost counts on disk.
    const veteran = sheets.find((it) => it.id === 'selfplay-v1');
    expect(veteran?.character.title).toBe('The Veteran');
    expect(veteran?.record.wins).toBe(2654 + 2624);
    expect(veteran?.decisionsPerGame).toBeNull();
    expect(veteran?.costPerGame).toBeNull();
  });

  it('finds the interrupted comparison as a quest, and nothing whole', () => {
    expect(questsOf(sources.runs)).toEqual([
      {
        ref: expect.objectContaining({ name: '2026-12-15-pilots' }) as unknown,
        kind: 'compare',
        title: 'greedy · random · clef',
        reason: '58 matches not played',
        stoppedBecause: expect.stringContaining('429') as unknown,
        // 90 deck pairs × (10 + 2 + 2) games planned; random–clef stopped at 32 pairs.
        done: 900 + 180 + 64,
        planned: 90 * 10 + 90 * 2 + 90 * 2,
        costUsd: 0.3656162399999998,
      },
    ]);
  });

  it('counts a deck run with games that did not finish as a quest', () => {
    const run = sources.runs.find((it) => it.kind === 'deck');
    if (run?.kind !== 'deck') throw new Error('a deck run');
    const broken = { ...run, total: { ...run.total, failed: 2 } };
    expect(questsOf([broken])).toMatchObject([
      {
        kind: 'deck',
        reason: '2 games did not finish',
        done: run.total.games - 2,
        planned: run.total.games,
      },
    ]);
  });

  it('reads every deck run as a campaign, its opponents as bosses', () => {
    const campaigns = campaignsOf(sources.runs);
    expect(campaigns.map((it) => it.ref.name)).toEqual([
      '2026-12-16-cat-attack',
      '2026-12-16-starters/cat-attack',
      '2026-12-16-starters/path-of-power',
    ]);
    const path = campaigns[2];
    expect(
      path?.bosses.map((it) => [it.name, it.slug, it.tally.wins, it.tally.losses, it.defeated]),
    ).toEqual([
      ['Path of Power', 'path-of-power', 46, 50, false],
      ['Reckless Raid', 'reckless-raid', 55, 41, true],
    ]);
  });
});
