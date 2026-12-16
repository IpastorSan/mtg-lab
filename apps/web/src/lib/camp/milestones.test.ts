import { describe, expect, it } from 'vitest';

import { BURST_PARTICLES, burst, stepBurst } from '../codex/embers';
import { arrive, leave, type StageState } from '../codex/milestone';
import {
  arenaMilestones,
  parseSeen,
  parseSixty,
  sixtyMilestone,
  type ArenaFacts,
  type Milestone,
} from './milestones';

/**
 * The milestones: when each fires, that it fires once, the stage's queue and
 * reduced motion, and the burst's limits.
 */

describe('arenaMilestones', () => {
  const facts: ArenaFacts = {
    finished: [
      { key: 'benchmarks:a', title: 'Run A' },
      { key: 'benchmarks:b', title: 'Run B' },
    ],
    leader: { id: 'greedy', title: 'Greedy the Quartermaster' },
  };

  it('only remembers on the first look', () => {
    const { milestones, next } = arenaMilestones(null, facts);
    expect(milestones).toEqual([]);
    expect(next).toEqual({ runs: ['benchmarks:a', 'benchmarks:b'], leader: 'greedy' });
  });

  it('fires once for a run newly finished, and not again', () => {
    const seen = { runs: ['benchmarks:a'], leader: 'greedy' };
    const first = arenaMilestones(seen, facts);
    expect(first.milestones).toEqual([{ kind: 'run', title: 'A run finished', detail: 'Run B' }]);
    expect(arenaMilestones(first.next, facts).milestones).toEqual([]);
  });

  it('folds several runs into one milestone', () => {
    const { milestones } = arenaMilestones({ runs: [], leader: 'greedy' }, facts);
    expect(milestones).toEqual([
      { kind: 'run', title: '2 runs finished', detail: 'Run A · Run B' },
    ]);
    const five = ['A', 'B', 'C', 'D', 'E'].map((it) => ({ key: it, title: `Run ${it}` }));
    const many = arenaMilestones({ runs: [], leader: null }, { finished: five, leader: null });
    expect(many.milestones[0]?.detail).toBe('Run A · Run B · Run C and 2 more');
  });

  it('fires when another pilot leads, once', () => {
    const seen = { runs: ['benchmarks:a', 'benchmarks:b'], leader: 'random' };
    const first = arenaMilestones(seen, facts);
    expect(first.milestones).toEqual([
      { kind: 'leader', title: 'A new pilot tops the ladder', detail: 'Greedy the Quartermaster' },
    ]);
    expect(arenaMilestones(first.next, facts).milestones).toEqual([]);
  });

  it('does not call a first leader new, nor an empty ladder a change', () => {
    const runs = ['benchmarks:a', 'benchmarks:b'];
    expect(arenaMilestones({ runs, leader: null }, facts).milestones).toEqual([]);
    const empty = arenaMilestones({ runs, leader: 'greedy' }, { ...facts, leader: null });
    expect(empty.milestones).toEqual([]);
    expect(empty.next.leader).toBe('greedy');
  });

  it('reads back what it wrote, and nothing else', () => {
    const { next } = arenaMilestones(null, facts);
    expect(parseSeen(JSON.stringify(next))).toEqual(next);
    expect(parseSeen(null)).toBeNull();
    expect(parseSeen('{"runs":[1],"leader":null}')).toBeNull();
    expect(parseSeen('{"runs":[],"leader":3}')).toBeNull();
    expect(parseSixty('nonsense')).toEqual([]);
  });
});

describe('sixtyMilestone', () => {
  const deck = { slug: 'rakdos', name: 'Rakdos Ember' };

  it('fires when a deck moves to exactly sixty, once per deck', () => {
    const first = sixtyMilestone([], deck, 59, 60, 60);
    expect(first?.milestone).toEqual({
      kind: 'sixty',
      title: 'The deck is 60 cards',
      detail: 'Rakdos Ember',
    });
    expect(first?.next).toEqual(['rakdos']);
    // Out to 59 and back: tuning, not a milestone.
    expect(sixtyMilestone(first?.next ?? [], deck, 59, 60, 60)).toBeNull();
    expect(sixtyMilestone(['other'], deck, 57, 60, 60)?.next).toEqual(['other', 'rakdos']);
  });

  it('stays quiet for anything but a move onto sixty', () => {
    expect(sixtyMilestone([], deck, 60, 60, 60)).toBeNull();
    expect(sixtyMilestone([], deck, 58, 59, 60)).toBeNull();
    expect(sixtyMilestone([], deck, 60, 61, 60)).toBeNull();
  });
});

describe('the stage', () => {
  const empty: StageState = { current: null, waiting: [], announcement: '', serial: 0 };
  const run: Milestone = { kind: 'run', title: 'A run finished', detail: 'Run A' };
  const leader: Milestone = { kind: 'leader', title: 'A new pilot', detail: 'Greedy' };

  it('stages one at a time, announcing each as it goes on', () => {
    const one = arrive(empty, run, false);
    expect(one).toMatchObject({ current: run, announcement: 'A run finished: Run A', serial: 1 });
    const two = arrive(one, leader, false);
    expect(two).toMatchObject({ current: run, waiting: [leader], serial: 1 });
    const next = leave(two);
    expect(next).toMatchObject({ current: leader, waiting: [], serial: 2 });
    expect(next.announcement).toBe('A new pilot: Greedy');
    expect(leave(next).current).toBeNull();
  });

  it('drops a milestone it already holds', () => {
    const held = arrive(arrive(empty, run, false), run, false);
    expect(held.waiting).toEqual([]);
  });

  it('only announces under reduced motion', () => {
    const reduced = arrive(empty, run, true);
    expect(reduced).toEqual({ ...empty, announcement: 'A run finished: Run A' });
  });
});

describe('burst', () => {
  it('is capped, and always ends', () => {
    let particles = burst(100, 100, () => 0.5, 500);
    expect(particles).toHaveLength(BURST_PARTICLES);
    for (let frame = 0; frame < 40 && particles.length > 0; frame += 1) {
      particles = stepBurst(particles, 0.1);
    }
    expect(particles).toEqual([]);
  });
});
