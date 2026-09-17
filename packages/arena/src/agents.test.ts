/**
 * The greedy pilot, one question at a time.
 *
 * `greedy` is a placeholder until the Rust pilot lands (MTG-35), and what it
 * does is a *policy* — take the action, attack with everything, block everything
 * blockable, spend the maximum — so it is worth asserting the policy rather than
 * only its ability to finish a game. The requests are hand-written for the same
 * reason `packages/pilots` hand-writes its own: a request built by the engine
 * proves the engine works, and a request built by hand proves the rule.
 *
 * The other half of a pilot is what it must never do, and that is the second
 * test: every id it answers with has to be one the engine offered. A greedy
 * pilot that could produce an `illegal_decision` would turn every benchmark game
 * into a coin flip on whether the harness finished.
 */
import type { DecisionRequest } from '@mtg-lab/engine-client';
import { describe, expect, it } from 'vitest';

import { greedyAnswer, isPilotName, seat } from './agents.js';

/** What a thing on the board looks like in a request. */
function choice(id: string, text = id): { id: string; text: string } {
  return { id, text };
}

/** A priority question with the options given. */
function priority(...kinds: readonly string[]): DecisionRequest {
  return {
    kind: 'priority',
    player: 0,
    options: kinds.map((kind) => ({
      id: kind === 'pass' ? 'pass' : `${kind}:17`,
      kind: kind as 'pass' | 'land' | 'cast' | 'activate',
      text: kind,
      cost: kind === 'pass' ? null : '{1}',
      needsTargets: false,
      timing: 'sorcery' as const,
      object: null,
    })),
  };
}

describe('the greedy policy', () => {
  it('takes an action when one is on offer, and passes when there is not', () => {
    expect(greedyAnswer(priority('pass', 'land'))).toEqual({ kind: 'priority', option: 'land:17' });
    expect(greedyAnswer(priority('pass', 'cast', 'activate'))).toEqual({
      kind: 'priority',
      option: 'cast:17',
    });
    expect(greedyAnswer(priority('pass'))).toEqual({ kind: 'priority', option: 'pass' });
  });

  it('attacks with everything it can and with nothing it cannot', () => {
    const request: DecisionRequest = {
      kind: 'declareAttackers',
      player: 0,
      candidates: [
        {
          attacker: choice('card:1', 'Grizzly Bears'),
          defenders: [choice('player:1')],
          mustAttack: false,
        },
        { attacker: choice('card:2', 'Hill Giant'), defenders: [], mustAttack: false },
      ],
    };

    expect(greedyAnswer(request)).toEqual({
      kind: 'declareAttackers',
      attackers: [{ attacker: 'card:1', defender: 'player:1' }],
    });
  });

  it('blocks with as many blockers as each attacker asks for', () => {
    const request: DecisionRequest = {
      kind: 'declareBlockers',
      player: 1,
      attackers: [
        { attacker: choice('card:1'), blockers: [choice('card:3')], minBlockers: 1 },
        {
          // Menace: two blockers or none (CR 702.110b).
          attacker: choice('card:2'),
          blockers: [choice('card:4')],
          minBlockers: 2,
        },
      ],
    };

    expect(greedyAnswer(request)).toEqual({
      kind: 'declareBlockers',
      blocks: [{ blocker: 'card:3', attacker: 'card:1' }],
    });
  });

  it('spends everything it is allowed to spend', () => {
    const request: DecisionRequest = {
      kind: 'chooseX',
      player: 0,
      min: 0,
      max: 5,
      source: { id: 9, zcc: 0 },
    };
    expect(greedyAnswer(request)).toEqual({ kind: 'chooseX', value: 5 });
  });

  it('keeps its opening hand rather than gambling on a mulligan', () => {
    const request: DecisionRequest = {
      kind: 'mulligan',
      player: 0,
      hand: [choice('card:1', 'Forest'), choice('card:2', 'Forest')],
      options: [choice('keep', 'Keep'), choice('mulligan', 'Mulligan')],
      taken: 0,
    };
    expect(greedyAnswer(request)).toEqual({ kind: 'mulligan', option: 'keep' });
  });
});

describe('the seats a run can build', () => {
  it('answers a pilot name the way the flag spells it', () => {
    expect(isPilotName('greedy')).toBe(true);
    expect(isPilotName('haiku')).toBe(true);
    expect(isPilotName('gpt')).toBe(false);
    expect(seat('random').name).toBe('random');
    expect(seat('greedy').pilot).toBe('greedy');
  });

  it('builds a fresh pilot — and fresh render memory — for every game', () => {
    const greedy = seat('greedy');
    const first = greedy.forGame('aaaa');
    const second = greedy.forGame('aaaa');
    expect(first.agent).not.toBe(second.agent);
    expect(first.render).not.toBe(second.render);
    // A pilot that cannot spend has no books to read; that is not an error, it
    // is the difference between a pilot and a pilot with a bill.
    expect(first.books).toBeUndefined();
  });

  it('says so when an LLM pilot is asked for and there is no key', () => {
    if ((process.env['ANTHROPIC_API_KEY'] ?? '') !== '') return; // a key makes this a different test
    expect(() => seat('haiku').forGame('bbbb')).toThrow(/ANTHROPIC_API_KEY/u);
    expect(() => seat('haiku').forGame('bbbb')).toThrow(/--pilot greedy/u);
  });
});
