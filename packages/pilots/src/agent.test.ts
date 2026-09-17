/**
 * The two agents that need no model.
 *
 * `RandomAgent` is checked against every kind the protocol declares rather than
 * the three the engine asks today, because the whole point of it is to be the
 * baseline that already works when the engine learns a new question.
 */
import { describe, expect, it } from 'vitest';

import type { Decision, DecisionRequest, PlayerView } from '@mtg-lab/engine-client';

import {
  RandomAgent,
  ScriptedAgent,
  defaultDamage,
  seededRandom,
  type PlayerAgent,
} from './agent.js';
import { SAMPLE_REQUESTS, sampleContext, sampleRequest, sampleView } from './samples.fixtures.js';

const view: PlayerView = sampleView();
const ctx = sampleContext();

/** Ask an agent, through the interface an arena would reach it by. */
function ask(agent: PlayerAgent, request: DecisionRequest): Promise<Decision> {
  return agent.decide(request, view, ctx);
}

/**
 * Whatever a request offered, as the ids an answer may name.
 *
 * Object references are named by their numeric id, which is what a decision
 * carries: the request side of combat is `ObjectRef`, the answer side is a
 * string, and this is the one place the two meet.
 */
function offered(request: DecisionRequest): Set<string> {
  switch (request.kind) {
    case 'priority':
    case 'mulligan':
      return new Set(request.options.map((it) => it.id));
    case 'bottomCards':
    case 'chooseCards':
      return new Set(request.choices.map((it) => it.id));
    case 'chooseTargets':
      return new Set(request.legal.map((it) => it.id));
    case 'chooseMode':
    case 'payAdditional':
    case 'payMana':
      return new Set(request.options.map((it) => it.id));
    case 'arrangeCards':
      return new Set(request.cards.map((it) => it.id));
    case 'orderTriggers':
      return new Set(request.triggers.map((it) => it.id));
    case 'declareAttackers':
      return new Set(
        request.candidates.flatMap((it) => [it.attacker.id, ...it.defenders.map((to) => to.id)]),
      );
    case 'declareBlockers':
      return new Set(
        request.attackers.flatMap((it) => [it.attacker.id, ...it.blockers.map((by) => by.id)]),
      );
    case 'assignCombatDamage':
      return new Set(request.blockers.map((it) => it.object.id));
    case 'chooseX':
    case 'yesNo':
      return new Set<string>();
  }
}

/** Every id an answer names. */
function named(decision: Decision): string[] {
  switch (decision.kind) {
    case 'priority':
    case 'mulligan':
      return [decision.option];
    case 'declareAttackers':
      return decision.attackers.flatMap((it) => [it.attacker, it.defender]);
    case 'declareBlockers':
      return decision.blocks.flatMap((it) => [it.blocker, it.attacker]);
    case 'assignCombatDamage':
      return decision.assignments.map((it) => it.object);
    case 'arrangeCards':
      return [...decision.top, ...decision.rest];
    case 'chooseX':
    case 'yesNo':
      return [];
    default:
      return decision.ids;
  }
}

/** What a request and its answer must agree about, whatever the kind. */
function expectLegal(request: DecisionRequest, decision: Decision): void {
  expect(decision.kind).toBe(request.kind);
  for (const id of named(decision)) expect(offered(request)).toContain(id);

  if (request.kind === 'bottomCards' && decision.kind === 'bottomCards') {
    expect(decision.ids).toHaveLength(request.count);
    expect(new Set(decision.ids).size).toBe(request.count);
  }
  if (request.kind === 'chooseX' && decision.kind === 'chooseX') {
    expect(decision.value).toBeGreaterThanOrEqual(request.min);
    expect(decision.value).toBeLessThanOrEqual(request.max);
  }
  if (request.kind === 'assignCombatDamage' && decision.kind === 'assignCombatDamage') {
    const total = decision.assignments.reduce((sum, it) => sum + it.amount, 0);
    expect(total).toBe(request.amount);
    expect(decision.assignments).toHaveLength(request.blockers.length);
  }
  if (request.kind === 'arrangeCards' && decision.kind === 'arrangeCards') {
    expect([...decision.top, ...decision.rest].sort()).toEqual(
      request.cards.map((it) => it.id).sort(),
    );
  }
}

describe('RandomAgent', () => {
  it('answers every kind the protocol declares, legally', async () => {
    const agent = new RandomAgent(20260916);
    // Many draws per kind: a rule that is only usually legal shows up here.
    for (let round = 0; round < 50; round += 1) {
      for (const request of SAMPLE_REQUESTS) {
        expectLegal(request, await ask(agent, request));
      }
    }
  });

  it('respects the bounds of a bounded choice', async () => {
    const agent = new RandomAgent(7);
    const request: DecisionRequest = {
      kind: 'chooseCards',
      player: 0,
      purpose: 'discard',
      min: 1,
      max: 2,
      choices: [
        { id: 'a', text: 'A' },
        { id: 'b', text: 'B' },
        { id: 'c', text: 'C' },
      ],
    };
    const sizes = new Set<number>();
    for (let round = 0; round < 50; round += 1) {
      const decision = await ask(agent, request);
      if (decision.kind !== 'chooseCards') throw new Error('wrong kind');
      expect(decision.ids.length).toBeGreaterThanOrEqual(1);
      expect(decision.ids.length).toBeLessThanOrEqual(2);
      sizes.add(decision.ids.length);
    }
    expect(sizes).toEqual(new Set([1, 2]));
  });

  it('is the same game twice from the same seed', async () => {
    const play = async (): Promise<Decision[]> => {
      const agent = new RandomAgent(1234);
      return Promise.all(SAMPLE_REQUESTS.map(async (it) => ask(agent, it)));
    };
    expect(await play()).toEqual(await play());
    expect(await play()).not.toEqual(
      await Promise.all(SAMPLE_REQUESTS.map(async (it) => ask(new RandomAgent(4321), it))),
    );
  });

  it('declines to block when nothing is attacking', async () => {
    const agent = new RandomAgent(3);
    const request: DecisionRequest = {
      kind: 'declareBlockers',
      player: 1,
      attackers: [],
    };
    const decision = await ask(agent, request);
    expect(decision).toEqual({ kind: 'declareBlockers', blocks: [] });
  });

  it('never blocks a menacing attacker with one creature alone', async () => {
    // CR 702.110b is a rule the request states (`minBlockers`) and the agent has
    // to respect, because the engine will refuse the answer if it does not.
    const request: DecisionRequest = {
      kind: 'declareBlockers',
      player: 1,
      attackers: [
        {
          attacker: { id: 'card:13', text: 'Snarling Pack' },
          blockers: [
            { id: 'card:21', text: 'Wall of Wood' },
            { id: 'card:22', text: 'Grizzly Bears' },
          ],
          minBlockers: 2,
        },
      ],
    };
    for (let seed = 0; seed < 50; seed += 1) {
      const decision = await ask(new RandomAgent(seed), request);
      if (decision.kind !== 'declareBlockers') throw new Error('wrong kind');
      expect([0, 2]).toContain(decision.blocks.length);
    }
  });
});

describe('ScriptedAgent', () => {
  const keep: Decision = { kind: 'mulligan', option: 'keep' };

  it('plays the line it was given', async () => {
    const agent = new ScriptedAgent([keep, { kind: 'priority', option: 'pass' }]);
    expect(agent.remaining).toBe(2);
    expect(await ask(agent, sampleRequest('mulligan'))).toEqual(keep);
    expect(await ask(agent, sampleRequest('priority'))).toEqual({
      kind: 'priority',
      option: 'pass',
    });
    expect(agent.remaining).toBe(0);
  });

  it('throws when the engine asks something the script did not expect', async () => {
    const agent = new ScriptedAgent([keep]);
    await expect(ask(agent, sampleRequest('priority'))).rejects.toThrow(
      'answer 0 of the script is a mulligan, but the engine asked for a priority',
    );
  });

  it('throws when the script runs out', async () => {
    const agent = new ScriptedAgent([keep]);
    await ask(agent, sampleRequest('mulligan'));
    await expect(ask(agent, sampleRequest('mulligan'))).rejects.toThrow('ran out after 1 answers');
  });
});

describe('defaultDamage', () => {
  it('puts everything on the first blocker and nothing on the rest', () => {
    const request = {
      ...sampleRequest('assignCombatDamage'),
      amount: 5,
      blockers: [
        { object: { id: 'card:1', text: 'Wall of Wood' }, lethal: 3 },
        { object: { id: 'card:2', text: 'Grizzly Bears' }, lethal: 2 },
      ],
    };
    expect(defaultDamage(request)).toEqual([
      { object: 'card:1', amount: 5 },
      { object: 'card:2', amount: 0 },
    ]);
  });
});

describe('seededRandom', () => {
  it('replays exactly, and two seeds do not', () => {
    const first = Array.from({ length: 8 }, seededRandom(99));
    expect(Array.from({ length: 8 }, seededRandom(99))).toEqual(first);
    expect(Array.from({ length: 8 }, seededRandom(100))).not.toEqual(first);
    for (const value of first) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });
});
