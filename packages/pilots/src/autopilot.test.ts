/**
 * The autopilot's rules, one at a time.
 *
 * Every test here is really the same question asked about a different rule: did
 * the pilot get asked? A rule that wakes the pilot too often is only expensive; a
 * rule that answers for it is a play it never got to make, so the tests that
 * matter most are the ones asserting the pilot *was* consulted.
 */
import { describe, expect, it, vi } from 'vitest';

import type { DecisionRequest } from '@mtg-lab/engine-client';

import { RandomAgent, ScriptedAgent } from './agent.js';
import { AutopilotLoopError, autoAnswer, withAutopilot } from './autopilot.js';
import { NORTH, SOUTH, sampleContext, sampleViewAt } from './samples.fixtures.js';

const ctx = sampleContext();

/** A view at one step, of one player's turn. */
const at = sampleViewAt;

/** A priority request offering `pass` plus whatever else. */
function priority(
  player: number,
  ...acts: { id: string; timing: 'instant' | 'sorcery' }[]
): DecisionRequest {
  return {
    kind: 'priority',
    player,
    options: [
      ...acts.map((act) => ({
        id: act.id,
        text: act.id,
        kind: 'cast' as const,
        object: 30,
        cost: '{R}',
        needsTargets: false,
        timing: act.timing,
      })),
      {
        id: 'pass',
        text: 'Pass',
        kind: 'pass' as const,
        needsTargets: false,
        timing: 'instant' as const,
      },
    ],
  };
}

describe('auto-passing priority', () => {
  it('passes when passing is the only thing on offer', () => {
    expect(autoAnswer(priority(NORTH), at('precombatMain'))).toEqual({
      decision: { kind: 'priority', option: 'pass' },
      reason: 'only-pass',
    });
  });

  it('passes in the opponent’s step when nothing could be cast at instant speed', () => {
    const request = priority(NORTH, { id: 'cast:30', timing: 'sorcery' });
    expect(autoAnswer(request, at('precombatMain', SOUTH))?.reason).toBe('opponent-step');
  });

  it('wakes the pilot in the opponent’s step when an instant is castable', () => {
    const request = priority(NORTH, { id: 'cast:30', timing: 'instant' });
    expect(autoAnswer(request, at('precombatMain', SOUTH))).toBeUndefined();
  });

  it('wakes the pilot on its own turn when there is something to do', () => {
    const request = priority(NORTH, { id: 'land:31', timing: 'sorcery' });
    expect(autoAnswer(request, at('precombatMain'))).toBeUndefined();
  });

  it('never passes when the request has no pass option at all', () => {
    const request: DecisionRequest = {
      kind: 'priority',
      player: NORTH,
      options: [
        {
          id: 'cast:30',
          text: 'Cast',
          kind: 'cast',
          object: 30,
          needsTargets: false,
          timing: 'instant',
        },
      ],
    };
    expect(autoAnswer(request, at('precombatMain'))).toBeUndefined();
  });
});

describe('yieldUntil', () => {
  const castable = priority(NORTH, { id: 'cast:30', timing: 'instant' });

  it('passes every step before the one it was asked to stop at', () => {
    expect(autoAnswer(castable, at('upkeep'), 'endStep')?.reason).toBe('yield');
    expect(autoAnswer(castable, at('precombatMain'), 'endStep')?.reason).toBe('yield');
  });

  it('never passes a sorcery-speed action in the seat’s own main phase', () => {
    const land = priority(NORTH, { id: 'land:31', timing: 'sorcery' });
    for (const step of ['precombatMain', 'postcombatMain'] as const) {
      expect(autoAnswer(land, at(step), 'endStep')).toBeUndefined();
    }
    const both = priority(
      NORTH,
      { id: 'cast:30', timing: 'instant' },
      { id: 'cast:32', timing: 'sorcery' },
    );
    expect(autoAnswer(both, at('precombatMain'), 'endStep')).toBeUndefined();
  });

  it('still passes a sorcery-speed option outside the seat’s own main phase', () => {
    const land = priority(NORTH, { id: 'land:31', timing: 'sorcery' });
    expect(autoAnswer(land, at('upkeep'), 'endStep')?.reason).toBe('yield');
  });

  it('breaks at the step it was asked to stop at, and after it', () => {
    expect(autoAnswer(castable, at('endStep'), 'endStep')).toBeUndefined();
    expect(autoAnswer(castable, at('cleanup'), 'endStep')).toBeUndefined();
  });

  it('always breaks for combat, however far off the yield is', () => {
    for (const step of ['declareAttackers', 'declareBlockers', 'combatDamage'] as const) {
      expect(autoAnswer(castable, at(step), 'endStep')).toBeUndefined();
    }
  });

  it('never breaks a non-priority request on a yield', () => {
    const request: DecisionRequest = {
      kind: 'yesNo',
      player: NORTH,
      question: 'Pay 3 life?',
      source: null,
    };
    expect(autoAnswer(request, at('upkeep'), 'endStep')).toBeUndefined();
  });
});

describe('single-option answers', () => {
  const view = at('precombatMain');

  it('keeps a hand that cannot be mulliganed again', () => {
    const request: DecisionRequest = {
      kind: 'mulligan',
      player: NORTH,
      taken: 7,
      hand: [],
      options: [{ id: 'keep', text: 'Keep' }],
    };
    expect(autoAnswer(request, view)).toEqual({
      decision: { kind: 'mulligan', option: 'keep' },
      reason: 'single-option',
    });
  });

  it('wakes the pilot for a mulligan that is a real choice', () => {
    const request: DecisionRequest = {
      kind: 'mulligan',
      player: NORTH,
      taken: 0,
      hand: [],
      options: [
        { id: 'keep', text: 'Keep' },
        { id: 'mulligan', text: 'Mulligan' },
      ],
    };
    expect(autoAnswer(request, view)).toBeUndefined();
  });

  it('bottoms a hand when every card has to go, and asks when it does not', () => {
    const choices = [
      { id: 'a', text: 'A' },
      { id: 'b', text: 'B' },
    ];
    expect(autoAnswer({ kind: 'bottomCards', player: NORTH, count: 2, choices }, view)).toEqual({
      decision: { kind: 'bottomCards', ids: ['a', 'b'] },
      // Not "single-option": two cards, but no choice about either of them.
      reason: 'nothing-to-choose',
    });
    expect(
      autoAnswer({ kind: 'bottomCards', player: NORTH, count: 1, choices }, view),
    ).toBeUndefined();
  });

  it('takes the only legal target, and asks when there is a choice of them', () => {
    const one = { id: 'object:21', text: 'Wall of Wood' };
    const source = { id: 32, zcc: 1 };
    expect(
      autoAnswer(
        { kind: 'chooseTargets', player: NORTH, source, index: 0, min: 1, max: 1, legal: [one] },
        view,
      )?.reason,
    ).toBe('single-option');
    expect(
      autoAnswer(
        {
          kind: 'chooseTargets',
          player: NORTH,
          source,
          index: 0,
          min: 1,
          max: 1,
          legal: [one, { id: 'player:1', text: 'South' }],
        },
        view,
      ),
    ).toBeUndefined();
  });

  it('never guesses at a yes/no question', () => {
    const request: DecisionRequest = {
      kind: 'yesNo',
      player: NORTH,
      question: 'Sacrifice a creature?',
      source: null,
    };
    expect(autoAnswer(request, view)).toBeUndefined();
  });
});

describe('combat', () => {
  const view = at('declareBlockers');

  it('declares no attackers when there are none to declare', () => {
    const request: DecisionRequest = {
      kind: 'declareAttackers',
      player: NORTH,
      candidates: [],
    };
    expect(autoAnswer(request, view)?.reason).toBe('nothing-to-choose');
  });

  it('wakes the pilot the moment a creature could attack', () => {
    const request: DecisionRequest = {
      kind: 'declareAttackers',
      player: NORTH,
      candidates: [
        {
          attacker: { id: 'card:12', text: 'Savannah Lions' },
          defenders: [{ id: `player:${String(SOUTH)}`, text: 'South' }],
        },
      ],
    };
    expect(autoAnswer(request, view)).toBeUndefined();
  });

  it('assigns all the damage when there is one blocker to assign it to', () => {
    const request: DecisionRequest = {
      kind: 'assignCombatDamage',
      player: NORTH,
      attacker: { id: 'card:13', text: 'Grizzly Bears' },
      amount: 2,
      blockers: [{ object: { id: 'card:21', text: 'Wall of Wood' }, lethal: 3 }],
      trampleTo: null,
    };
    expect(autoAnswer(request, view)).toEqual({
      decision: { kind: 'assignCombatDamage', assignments: [{ object: 'card:21', amount: 2 }] },
      reason: 'default-damage',
    });
  });

  it('leaves a division between two blockers to the pilot', () => {
    const request: DecisionRequest = {
      kind: 'assignCombatDamage',
      player: NORTH,
      attacker: { id: 'card:13', text: 'Grizzly Bears' },
      amount: 2,
      blockers: [
        { object: { id: 'card:21', text: 'Wall of Wood' }, lethal: 3 },
        { object: { id: 'card:22', text: 'Grizzly Bears' }, lethal: 2 },
      ],
      trampleTo: null,
    };
    expect(autoAnswer(request, view)).toBeUndefined();
  });

  it('leaves trample to the pilot even with one blocker', () => {
    // CR 702.19b: how much to leave behind before the rest goes through is the
    // whole decision, and it exists with a single blocker too.
    const request: DecisionRequest = {
      kind: 'assignCombatDamage',
      player: NORTH,
      attacker: { id: 'card:13', text: 'Rampaging Brute' },
      amount: 4,
      blockers: [{ object: { id: 'card:21', text: 'Wall of Wood' }, lethal: 3 }],
      trampleTo: { id: `player:${String(SOUTH)}`, text: 'South' },
    };
    expect(autoAnswer(request, view)).toBeUndefined();
  });
});

describe('the decision log', () => {
  it('records what was asked, what was answered and who answered it', async () => {
    const clock = vi.fn<() => number>();
    clock
      .mockReturnValueOnce(100)
      .mockReturnValueOnce(140)
      .mockReturnValueOnce(0)
      .mockReturnValue(0);
    // One answer in the script: the second decision must be the autopilot's, or
    // the script runs out and this throws.
    const agent = new ScriptedAgent([{ kind: 'priority', option: 'cast:30' }], 'counter');
    const pilot = withAutopilot(agent, { now: clock });

    const asked = priority(NORTH, { id: 'cast:30', timing: 'sorcery' });
    await pilot.decide(asked, at('precombatMain'), ctx);
    await pilot.decide(priority(NORTH), at('precombatMain'), ctx);

    expect(pilot.name).toBe('autopilot(counter)');
    expect(agent.remaining).toBe(0);
    expect(pilot.log).toEqual([
      {
        request: asked,
        decision: { kind: 'priority', option: 'cast:30' },
        latencyMs: 40,
        auto: false,
        reason: undefined,
      },
      {
        request: priority(NORTH),
        decision: { kind: 'priority', option: 'pass' },
        latencyMs: 0,
        auto: true,
        reason: 'only-pass',
      },
    ]);
  });
});

describe('the loop guard', () => {
  it('gives up when one step will not end', async () => {
    const pilot = withAutopilot(new RandomAgent(1), { stepDecisionLimit: 3 });
    const request = priority(NORTH, { id: 'cast:30', timing: 'sorcery' });
    const view = at('precombatMain');

    for (let call = 0; call < 3; call += 1) await pilot.decide(request, view, ctx);
    await expect(pilot.decide(request, view, ctx)).rejects.toBeInstanceOf(AutopilotLoopError);
    await expect(pilot.decide(request, view, ctx)).rejects.toThrow(
      'turn 4 precombatMain took more than 3 decisions',
    );
  });

  it('does not count the passes it answers itself', async () => {
    // A cascade of triggers is a long run of passes nobody chose: a step of
    // forty of them is a long step, not a stuck one.
    const pilot = withAutopilot(new RandomAgent(1), { stepDecisionLimit: 3 });
    const view = at('precombatMain');
    for (let call = 0; call < 40; call += 1) await pilot.decide(priority(NORTH), view, ctx);
    expect(pilot.log.every((it) => it.auto)).toBe(true);
  });

  it('starts counting again at every new step', async () => {
    const pilot = withAutopilot(new RandomAgent(1), { stepDecisionLimit: 2 });
    const request = priority(NORTH, { id: 'cast:30', timing: 'sorcery' });
    for (const step of ['upkeep', 'draw', 'precombatMain', 'endStep'] as const) {
      await pilot.decide(request, at(step), ctx);
      await pilot.decide(request, at(step), ctx);
    }
    expect(pilot.log).toHaveLength(8);
  });
});
