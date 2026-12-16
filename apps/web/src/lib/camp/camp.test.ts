import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { assembleBenchmarks } from '../../../e2e/benchmarks-dir';
import { pilotSheets } from '../arena/pilots';
import { readArena } from '../arena/read';
import type { Run } from '../benchmarks/read';
import { arenaFactsOf, headlineOf, leaderOf, newestRun } from './camp';
import type { ArenaFacts } from './milestones';
import { newSince, resolveVisit, VISIT_GAP_MS, type NewsItem } from './news';

/**
 * Camp's rules: what "new since last visit" means, and Camp's sentences over
 * the committed fixture runs.
 */

const MINUTE = 60 * 1000;

describe('resolveVisit', () => {
  const now = Date.UTC(2026, 11, 16, 12);

  it('treats nothing stored, or anything unreadable, as the first visit', () => {
    for (const stored of [null, '', '{', '[]', '{"last":"x"}', '{"since":"a","last":1}']) {
      expect(resolveVisit(stored, now)).toEqual({ since: null, last: now });
    }
  });

  it('keeps the first visit a first visit while it lasts', () => {
    const first = resolveVisit(null, now);
    expect(resolveVisit(JSON.stringify(first), now + 10 * MINUTE)).toEqual({
      since: null,
      last: now + 10 * MINUTE,
    });
  });

  it('starts a new visit after the gap, cut off at the last view', () => {
    const stored = JSON.stringify({ since: null, last: now });
    const later = now + VISIT_GAP_MS + 1;
    expect(resolveVisit(stored, later)).toEqual({ since: now, last: later });
  });

  it('keeps the cutoff across reloads within the visit', () => {
    const stored = JSON.stringify({ since: now - 5 * 60 * MINUTE, last: now });
    expect(resolveVisit(stored, now + 20 * MINUTE)).toEqual({
      since: now - 5 * 60 * MINUTE,
      last: now + 20 * MINUTE,
    });
  });

  it('never moves `last` backwards when the clock does', () => {
    const stored = JSON.stringify({ since: 5, last: now });
    expect(resolveVisit(stored, now - MINUTE)).toEqual({ since: 5, last: now });
  });
});

describe('newSince', () => {
  const item = (key: string, at: number): NewsItem => ({
    kind: 'run',
    key,
    title: key,
    detail: '',
    href: '/',
    at,
  });
  // As the server sends them: newest first.
  const items = [item('b', 300), item('c', 200), item('a', 100)];

  it('lists what was written after the cutoff, newest first', () => {
    expect(newSince(items, 150).map((it) => it.key)).toEqual(['b', 'c']);
  });

  it('leaves out what was written at the cutoff itself', () => {
    expect(newSince(items, 300)).toEqual([]);
  });
});

describe('Camp over the fixture runs', () => {
  let root: string;
  let runs: readonly Run[];
  let facts: ArenaFacts;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'mtg-lab-camp-'));
    assembleBenchmarks(join(root, 'benchmarks'));
    const sources = readArena({
      benchmarks: join(root, 'benchmarks'),
      simulations: join(root, 'simulations'),
    });
    runs = sources.runs;
    facts = arenaFactsOf(sources.runs, leaderOf(pilotSheets(sources)));
  });

  afterAll(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const byName = (name: string): Run => {
    const run = runs.find((it) => it.ref.name === name);
    if (run === undefined) throw new Error(`${name} is a fixture run`);
    return run;
  };

  it('watches every finished run, and the self-play champion on top', () => {
    // The pilots comparison stopped short (a quest), so it is not finished.
    expect(facts.finished.map((it) => it.key)).not.toContain('benchmarks:2026-12-15-pilots');
    expect(facts.finished.map((it) => it.key)).toContain('benchmarks:2026-12-16-cat-attack');
    expect(facts.leader).toEqual({ id: 'selfplay-v1', title: 'The Veteran' });
  });

  it('says a comparison by its best pilot, every pair from that pilot’s side', () => {
    // greedy: 693-183-22 vs random and 139-39-2 vs clef → 832 of 1080.
    expect(headlineOf(byName('2026-12-15-pilots'))).toBe(
      'Greedy the Quartermaster won 832 of 1080 (77.0%)',
    );
  });

  it('says a deck run by what the deck won', () => {
    const run = byName('2026-12-16-cat-attack');
    if (run.kind !== 'deck') throw new Error('a deck run');
    expect(headlineOf(run)).toBe(
      `Cat Attack won ${String(run.total.wins)} of ${String(run.total.games)} (${((run.total.wins / run.total.games) * 100).toFixed(1)}%) against 2 opponents`,
    );
  });

  it('takes the latest day first, then the summary written last', () => {
    const dated = runs.map((run, index) => ({ run, writtenAt: index }));
    const newest = newestRun(dated);
    expect(newest?.run.ref.name.startsWith('2026-12-16')).toBe(true);
    const sameDay = dated.filter((it) => it.run.ref.name.startsWith('2026-12-16'));
    expect(newest?.writtenAt).toBe(Math.max(...sameDay.map((it) => it.writtenAt)));
    expect(newestRun([])).toBeNull();
  });
});
