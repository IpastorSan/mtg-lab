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
import type { Classifier } from '@mtg-lab/cards/clef';
import type { DecisionRequest, PlayerView } from '@mtg-lab/engine-client';
import type { ChatClient } from '@mtg-lab/pilots';
import { describe, expect, it, vi } from 'vitest';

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

/** A turn-three main phase for seat zero, with nothing on the board. */
function emptyView(): PlayerView {
  const player = (id: number): PlayerView['players'][number] => ({
    id,
    name: `P${String(id)}`,
    life: 20,
    poison: 0,
    library: 40,
    mulligans: 0,
    hasLost: false,
    graveyard: [],
    hand: id === 0 ? { kind: 'cards', cards: [] } : { kind: 'hidden', count: 7 },
  });
  return {
    viewer: 0,
    version: 1,
    battlefield: [],
    exile: [],
    stack: [],
    players: [player(0), player(1)],
    turn: {
      number: 3,
      active: 0,
      step: 'precombatMain',
      priority: 0,
      landDropsRemaining: 1,
      landsPlayed: 0,
    },
  };
}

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

  it('refuses clef before any game when the Cloudflare credentials are missing', () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    try {
      expect(() => seat('clef')).toThrow(/CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN/u);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('flies clef on the classifier it is given, and keeps its books', async () => {
    const classifier: Classifier = {
      classify: () =>
        Promise.resolve({
          answers: { yes: { type: 'noul', noul: 0.9 } },
          usage: { inputTokens: 500, outputTokens: 0 },
          costUsd: 0.00002,
        }),
    };
    const pilot = seat('clef', { classifier }).forGame('cccc');
    const request: DecisionRequest = { kind: 'yesNo', player: 0, question: 'Draw a card?' };
    const decision = await pilot.agent.decide(request, emptyView(), {
      gameId: 'cccc',
      index: 0,
      render: pilot.render,
    });
    expect(decision).toEqual({ kind: 'yesNo', yes: true });
    expect(pilot.books?.()).toMatchObject({ calls: 1, costUsd: 0.00002, concession: null });
    expect(pilot.books?.().log).toHaveLength(1);
  });

  it('flies llm on GPT-5 nano through the chat client it is given', async () => {
    const models: string[] = [];
    const chat: ChatClient = {
      chat(request) {
        models.push(request.model);
        return Promise.resolve({
          content: '{"yes": true, "reasoning": "a free card"}',
          usage: { input: 1000, cached: 0, cacheWrite: 0, output: 100 },
          costUsd: 0.0001,
        });
      },
    };
    const pilot = seat('llm', { chat }).forGame('dddd');
    const request: DecisionRequest = { kind: 'yesNo', player: 0, question: 'Draw a card?' };
    const decision = await pilot.agent.decide(request, emptyView(), {
      gameId: 'dddd',
      index: 0,
      render: pilot.render,
    });
    expect(decision).toEqual({ kind: 'yesNo', yes: true });
    expect(models).toEqual(['openrouter/openai/gpt-5-nano']);
    // 1000 input at $0.05/M and 100 output at $0.40/M.
    expect(pilot.books?.().costUsd).toBeCloseTo(0.00009, 10);
  });
});
