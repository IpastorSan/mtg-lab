/**
 * The Clef pilot against a classifier that answers from a script or at random.
 *
 * The claim worth testing is "legal by construction": whatever probabilities
 * come back, the decision is one the request offered. So every request kind is
 * asked of a classifier that answers with random probabilities, many times,
 * argmax and sampling both, and every answer is held to an independent
 * legality check written from the protocol's docs rather than from the pilot.
 * The rest is the pilot's behaviour: what it asks, what it logs, and how it
 * recovers when Clef does not answer.
 *
 * Whether Clef plays *well* needs the network; that is the live smoke in
 * MTG-46, not a test.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  type Answer,
  CLEF_USD_PER_MILLION_INPUT,
  type Classification,
  type Classifier,
  ClefHttpError,
  type Question,
} from '@mtg-lab/cards/clef';
import type { Choice, Decision, DecisionRequest } from '@mtg-lab/engine-client';

import { autoPass, seededRandom } from './agent.js';
import { ClefAgent, planFor } from './clef-agent.js';
import { memorySink } from './decision-log.js';
import { PilotApiError } from './llm-agent.js';
import { SAMPLE_REQUESTS, sampleContext, sampleRequest, sampleView } from './samples.fixtures.js';

/** One call the stub saw. */
interface StubCall {
  readonly state: string;
  readonly questions: Readonly<Record<string, Question>>;
}

/** What the stub answers one question with. */
type Script = (id: string, question: Question) => Answer;

/** A classifier that answers every question through `script`, and counts. */
function stubClassifier(script: Script, inputTokens = 1000): Classifier & { calls: StubCall[] } {
  const calls: StubCall[] = [];
  return {
    calls,
    classify(state, questions): Promise<Classification> {
      calls.push({ state, questions });
      const answers = Object.fromEntries(
        Object.entries(questions).map(([id, question]) => [id, script(id, question)]),
      );
      return Promise.resolve({
        answers,
        usage: { inputTokens, outputTokens: 0 },
        costUsd: (inputTokens * CLEF_USD_PER_MILLION_INPUT) / 1_000_000,
      });
    },
  };
}

/** Random, well-formed answers: Clef's shape with any probabilities at all. */
function randomScript(random: () => number): Script {
  return (_id, question) => {
    if (question.type === 'noul') return { type: 'noul', noul: random() };
    if (question.type === 'choice') {
      const options = Object.keys(question.criteria);
      const raw = options.map(() => random());
      const total = raw.reduce((sum, it) => sum + it, 0);
      const probabilities = Object.fromEntries(options.map((it, i) => [it, (raw[i] ?? 0) / total]));
      const choice = options.reduce((best, it) =>
        (probabilities[it] ?? 0) > (probabilities[best] ?? 0) ? it : best,
      );
      return { type: 'choice', choice, probabilities, confidence: random() };
    }
    throw new Error('the pilot never asks a score question');
  };
}

/** Yes to everything named in `yes`, and a choice of `prefer` wherever it is offered. */
function fixedScript(
  yes: Readonly<Record<string, number>>,
  prefer: readonly string[] = [],
): Script {
  return (id, question) => {
    if (question.type === 'noul') return { type: 'noul', noul: yes[id] ?? 0.1 };
    if (question.type === 'choice') {
      const options = Object.keys(question.criteria);
      const score = (it: string): number => {
        const at = prefer.indexOf(it);
        return at === -1 ? 0.01 : prefer.length - at;
      };
      const total = options.reduce((sum, it) => sum + score(it), 0);
      const probabilities = Object.fromEntries(options.map((it) => [it, score(it) / total]));
      const choice = [...options].sort((a, b) => score(b) - score(a))[0] ?? '';
      return { type: 'choice', choice, probabilities, confidence: 0.5 };
    }
    throw new Error('the pilot never asks a score question');
  };
}

const choice = (id: string, text = id): Choice => ({ id, text });

/** Requests the samples do not cover: menace, trample, wide ranges, the other purposes. */
const EDGE_REQUESTS: readonly DecisionRequest[] = [
  {
    kind: 'declareBlockers',
    player: 1,
    attackers: [
      {
        attacker: choice('card:1', 'Menace Goblin'),
        blockers: [choice('card:5'), choice('card:6'), choice('card:7')],
        minBlockers: 2,
      },
      {
        attacker: choice('card:2', 'Bear'),
        blockers: [choice('card:5'), choice('card:7')],
        minBlockers: 1,
      },
      { attacker: choice('card:3', 'Flyer'), blockers: [], minBlockers: 1 },
    ],
  },
  {
    kind: 'declareAttackers',
    player: 0,
    candidates: [
      { attacker: choice('card:1'), defenders: [choice('player:1'), choice('planeswalker:9')] },
      { attacker: choice('card:2'), defenders: [choice('player:1')], mustAttack: true },
      { attacker: choice('card:3'), defenders: [] },
    ],
  },
  {
    kind: 'assignCombatDamage',
    player: 0,
    attacker: choice('card:1', 'Trampler'),
    amount: 7,
    blockers: [
      { object: choice('card:5'), lethal: 2 },
      { object: choice('card:6'), lethal: 3 },
    ],
    trampleTo: choice('player:1'),
  },
  {
    kind: 'assignCombatDamage',
    player: 0,
    attacker: choice('card:1', 'Small'),
    amount: 2,
    blockers: [
      { object: choice('card:5'), lethal: 2 },
      { object: choice('card:6'), lethal: 3 },
    ],
    trampleTo: null,
  },
  {
    kind: 'assignCombatDamage',
    player: 0,
    attacker: choice('card:1', 'Trampler'),
    amount: 4,
    blockers: [],
    trampleTo: choice('player:1'),
  },
  { kind: 'chooseX', player: 0, source: { id: 1, zcc: 1 }, min: 1, max: 60 },
  {
    kind: 'chooseTargets',
    player: 0,
    source: { id: 1, zcc: 1 },
    index: 0,
    min: 1,
    max: 3,
    legal: [choice('card:1'), choice('card:2'), choice('card:3'), choice('player:1')],
  },
  {
    kind: 'chooseTargets',
    player: 0,
    source: { id: 1, zcc: 1 },
    index: 0,
    min: 0,
    max: 1,
    legal: Array.from({ length: 70 }, (_, it) => choice(`card:${String(it)}`)),
  },
  {
    kind: 'bottomCards',
    player: 0,
    count: 2,
    choices: [choice('card:1'), choice('card:2'), choice('card:3'), choice('card:4')],
  },
  {
    kind: 'arrangeCards',
    player: 0,
    purpose: 'surveil',
    cards: [choice('card:1'), choice('card:2'), choice('card:3')],
  },
  {
    kind: 'arrangeCards',
    player: 0,
    purpose: 'order',
    cards: [choice('card:1'), choice('card:2'), choice('card:3')],
  },
  {
    kind: 'payMana',
    player: 0,
    source: { id: 1, zcc: 1 },
    remaining: '{2}',
    pool: '',
    options: [choice('activate:1:0'), choice('activate:2:0')],
    payable: [],
  },
];

const ALL_REQUESTS = [...SAMPLE_REQUESTS, ...EDGE_REQUESTS];

/**
 * Whether the engine would take this answer, as far as the request can say.
 *
 * Written from the protocol's docs, not from the pilot: ids the request
 * offered, counts within bounds, one block per blocker, `minBlockers`, a
 * damage division that uses everything and is lethal-first when it tramples.
 */
function legalityProblem(request: DecisionRequest, decision: Decision): string | undefined {
  if (decision.kind !== request.kind) return `answered a ${decision.kind}`;
  const within = (
    given: readonly string[],
    offered: readonly Choice[],
    min: number,
    max: number,
  ) => {
    const ids = offered.map((it) => it.id);
    if (new Set(given).size !== given.length) return 'an id twice';
    if (given.some((id) => !ids.includes(id))) return `an id not offered: ${given.join(',')}`;
    if (given.length < min || given.length > max) return `${String(given.length)} ids`;
    return undefined;
  };
  switch (request.kind) {
    case 'priority':
    case 'mulligan':
      return decision.kind === request.kind &&
        request.options.some((it) => it.id === decision.option)
        ? undefined
        : 'an option not offered';
    case 'bottomCards':
      return decision.kind === 'bottomCards'
        ? within(decision.ids, request.choices, request.count, request.count)
        : 'kind';
    case 'chooseTargets':
      return decision.kind === 'chooseTargets'
        ? within(decision.ids, request.legal, request.min, request.max)
        : 'kind';
    case 'chooseMode':
      return decision.kind === 'chooseMode'
        ? within(decision.ids, request.options, request.min, request.max)
        : 'kind';
    case 'chooseCards':
      return decision.kind === 'chooseCards'
        ? within(decision.ids, request.choices, request.min, request.max)
        : 'kind';
    case 'payAdditional':
      return decision.kind === 'payAdditional'
        ? within(decision.ids, request.options, 0, request.options.length)
        : 'kind';
    case 'payMana':
      if (decision.kind !== 'payMana') return 'kind';
      if (request.payable.length > 0 && decision.ids.join() !== request.payable.join()) {
        return 'not the payable plan';
      }
      return within(decision.ids, request.options, 0, request.options.length);
    case 'orderTriggers':
      return decision.kind === 'orderTriggers'
        ? within(decision.ids, request.triggers, request.triggers.length, request.triggers.length)
        : 'kind';
    case 'arrangeCards':
      return decision.kind === 'arrangeCards'
        ? within(
            [...decision.top, ...decision.rest],
            request.cards,
            request.cards.length,
            request.cards.length,
          )
        : 'kind';
    case 'chooseX':
      return decision.kind === 'chooseX' &&
        Number.isInteger(decision.value) &&
        decision.value >= request.min &&
        decision.value <= request.max
        ? undefined
        : 'X out of range';
    case 'yesNo':
      return decision.kind === 'yesNo' && typeof decision.yes === 'boolean' ? undefined : 'kind';
    case 'declareAttackers': {
      if (decision.kind !== 'declareAttackers') return 'kind';
      const seen = new Set<string>();
      for (const { attacker, defender } of decision.attackers) {
        const candidate = request.candidates.find((it) => it.attacker.id === attacker);
        if (candidate === undefined || seen.has(attacker)) return `attacker ${attacker}`;
        if (!candidate.defenders.some((it) => it.id === defender)) return `defender ${defender}`;
        seen.add(attacker);
      }
      const forgot = request.candidates.find(
        (it) => it.mustAttack === true && it.defenders.length > 0 && !seen.has(it.attacker.id),
      );
      return forgot === undefined ? undefined : `${forgot.attacker.id} must attack`;
    }
    case 'declareBlockers': {
      if (decision.kind !== 'declareBlockers') return 'kind';
      const used = new Set<string>();
      for (const { blocker, attacker } of decision.blocks) {
        const option = request.attackers.find((it) => it.attacker.id === attacker);
        if (option === undefined || !option.blockers.some((it) => it.id === blocker)) {
          return `${blocker} may not block ${attacker}`;
        }
        if (used.has(blocker)) return `${blocker} blocks twice`;
        used.add(blocker);
      }
      for (const option of request.attackers) {
        const crew = decision.blocks.filter((it) => it.attacker === option.attacker.id).length;
        if (crew > 0 && crew < option.minBlockers) return `${option.attacker.id} under-blocked`;
      }
      return undefined;
    }
    case 'assignCombatDamage': {
      if (decision.kind !== 'assignCombatDamage') return 'kind';
      const total = decision.assignments.reduce((sum, it) => sum + it.amount, 0);
      if (total !== request.amount) return `assigned ${String(total)} of ${String(request.amount)}`;
      const toPlayer = decision.assignments.find((it) => it.object === request.trampleTo?.id);
      for (const it of decision.assignments) {
        const known =
          request.blockers.some((b) => b.object.id === it.object) ||
          it.object === request.trampleTo?.id;
        if (!known || it.amount < 0) return `assigned to ${it.object}`;
      }
      if (toPlayer !== undefined && toPlayer.amount > 0) {
        const short = request.blockers.find(
          (b) =>
            (decision.assignments.find((it) => it.object === b.object.id)?.amount ?? 0) < b.lethal,
        );
        if (short !== undefined) return `trampled over before ${short.object.id} had lethal`;
      }
      return undefined;
    }
  }
}

/** Ask one request of a fresh pilot. */
async function decide(
  agent: ClefAgent,
  request: DecisionRequest,
  gameId = 'g1',
): Promise<Decision> {
  return agent.decide(request, sampleView(), sampleContext({ gameId }));
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('every answer is legal by construction', () => {
  it.each(
    ALL_REQUESTS.map((request, index) => [`${String(index)} ${request.kind}`, request] as const),
  )('%s, over 200 random answers, argmax and sampled', async (_name, request) => {
    const random = seededRandom(46);
    for (let round = 0; round < 200; round += 1) {
      const classifier = stubClassifier(randomScript(random));
      const agent = new ClefAgent({
        classifier,
        ...(round % 2 === 1 ? { sampleSeed: round } : {}),
      });
      const decision = await decide(agent, request);
      expect(legalityProblem(request, decision), JSON.stringify(decision)).toBeUndefined();
      expect(agent.log[0]?.response.recovery).toBeUndefined();
      for (const call of classifier.calls) {
        const count = Object.keys(call.questions).length;
        expect(count).toBeGreaterThanOrEqual(1);
        expect(count).toBeLessThanOrEqual(64);
      }
    }
  });

  it('the legality check itself refuses what the engine would refuse', () => {
    expect(
      legalityProblem(EDGE_REQUESTS[0] as DecisionRequest, {
        kind: 'declareBlockers',
        blocks: [{ blocker: 'card:5', attacker: 'card:1' }],
      }),
    ).toBe('card:1 under-blocked');
    expect(
      legalityProblem(EDGE_REQUESTS[2] as DecisionRequest, {
        kind: 'assignCombatDamage',
        assignments: [
          { object: 'card:5', amount: 1 },
          { object: 'card:6', amount: 3 },
          { object: 'player:1', amount: 3 },
        ],
      }),
    ).toMatch(/before card:5/);
  });
});

describe('what it asks', () => {
  it('picks the most probable priority option, describing each by its own text', async () => {
    const classifier = stubClassifier(fixedScript({}, ['land:31', 'pass']));
    const decision = await decide(new ClefAgent({ classifier }), sampleRequest('priority'));
    expect(decision).toEqual({ kind: 'priority', option: 'land:31' });
    const question = classifier.calls[0]?.questions['pick'];
    expect(question?.type).toBe('choice');
    expect(question?.type === 'choice' ? Object.keys(question.criteria) : []).toEqual([
      'cast:30',
      'land:31',
      'activate:22:0',
      'pass',
    ]);
  });

  it('attacks with the creatures it says yes to, and always with one that must', async () => {
    const request = EDGE_REQUESTS[1] as DecisionRequest;
    const classifier = stubClassifier(fixedScript({ attack0: 0.9 }, ['planeswalker:9']));
    const decision = await decide(new ClefAgent({ classifier }), request);
    expect(decision).toEqual({
      kind: 'declareAttackers',
      attackers: [
        { attacker: 'card:1', defender: 'planeswalker:9' },
        { attacker: 'card:2', defender: 'player:1' },
      ],
    });
    expect(Object.keys(classifier.calls[0]?.questions ?? {})).toEqual(['attack0', 'defender0']);
  });

  it('asks a yes/no per blocker and which attacker, in one call, and drops a lone menace block', async () => {
    const request = EDGE_REQUESTS[0] as DecisionRequest;
    // card:5 and card:7 both want the Menace Goblin, card:6 can only block it;
    // card:6 says no, so the Goblin gets two and the block stands.
    const classifier = stubClassifier(fixedScript({ block0: 0.9, block2: 0.9 }, ['card:1']));
    expect(await decide(new ClefAgent({ classifier }), request)).toEqual({
      kind: 'declareBlockers',
      blocks: [
        { blocker: 'card:5', attacker: 'card:1' },
        { blocker: 'card:7', attacker: 'card:1' },
      ],
    });
    expect(classifier.calls).toHaveLength(1);
    expect(Object.keys(classifier.calls[0]?.questions ?? {})).toEqual([
      'block0',
      'blockTarget0',
      'block1',
      'block2',
      'blockTarget2',
    ]);

    // Only one willing blocker for the Goblin: it would be an illegal block.
    const lone = stubClassifier(fixedScript({ block0: 0.9 }, ['card:1']));
    expect(await decide(new ClefAgent({ classifier: lone }), request)).toEqual({
      kind: 'declareBlockers',
      blocks: [],
    });
  });

  it('assigns lethal first and tramples over only when told to', async () => {
    const request = EDGE_REQUESTS[2] as DecisionRequest;
    const over = stubClassifier(fixedScript({ trample: 0.8 }, ['card:6']));
    expect(await decide(new ClefAgent({ classifier: over }), request)).toEqual({
      kind: 'assignCombatDamage',
      assignments: [
        { object: 'card:5', amount: 2 },
        { object: 'card:6', amount: 3 },
        { object: 'player:1', amount: 2 },
      ],
    });
    const kept = stubClassifier(fixedScript({ trample: 0.2 }, ['card:6']));
    expect(await decide(new ClefAgent({ classifier: kept }), request)).toEqual({
      kind: 'assignCombatDamage',
      assignments: [
        { object: 'card:5', amount: 2 },
        { object: 'card:6', amount: 5 },
      ],
    });
  });

  it('clamps free-count yeses into the bounds by probability', async () => {
    const request = EDGE_REQUESTS[6] as DecisionRequest; // min 1, max 3 of 4
    const none = stubClassifier(fixedScript({ pick2: 0.3 }));
    expect(await decide(new ClefAgent({ classifier: none }), request)).toEqual({
      kind: 'chooseTargets',
      ids: ['card:3'],
    });
    const all = stubClassifier(fixedScript({ pick0: 0.6, pick1: 0.9, pick2: 0.7, pick3: 0.8 }));
    expect(await decide(new ClefAgent({ classifier: all }), request)).toEqual({
      kind: 'chooseTargets',
      ids: ['card:2', 'player:1', 'card:3'],
    });
  });

  it('answers payMana from payable without a call, and whatever needs no choice too', async () => {
    const classifier = stubClassifier(randomScript(Math.random));
    const agent = new ClefAgent({ classifier });
    expect(await decide(agent, sampleRequest('payMana'))).toEqual({
      kind: 'payMana',
      ids: ['activate:11:0', 'activate:22:0'],
    });
    expect(planFor(sampleRequest('assignCombatDamage'))).toEqual({
      decision: autoPass(sampleRequest('assignCombatDamage')),
    });
    expect(classifier.calls).toHaveLength(0);
    expect(agent.log[0]).toMatchObject({ auto: true, costUsd: 0, render: '' });
  });

  it('shows every card on every call, because Clef remembers nothing', async () => {
    const classifier = stubClassifier(randomScript(seededRandom(1)));
    const agent = new ClefAgent({ classifier });
    const ctx = sampleContext();
    await agent.decide(sampleRequest('priority'), sampleView(), ctx);
    await agent.decide(sampleRequest('priority'), sampleView(), ctx);
    for (const call of classifier.calls) {
      expect(call.state).toMatch(/^You are an expert Magic: The Gathering player/);
      expect(call.state).toContain('## Card Reference');
      expect(call.state).toContain('Lightning Bolt deals 3 damage to any target.');
    }
  });
});

describe('what it writes down', () => {
  it('logs the questions, the probabilities, the latency and the cost', async () => {
    const sink = memorySink();
    let clock = 0;
    const agent = new ClefAgent({
      classifier: stubClassifier(fixedScript({}, ['pass']), 2000),
      sink,
      now: () => (clock += 300),
    });
    await decide(agent, sampleRequest('priority'));
    const entry = sink.entries[0];
    expect(entry).toMatchObject({
      requestKind: 'priority',
      model: 'clef-flash',
      promptVersion: 'clef-questions-1',
      usage: { input: 2000, cached: 0, cacheWrite: 0, output: 0 },
      latencyMs: 300,
      auto: false,
      response: { attempts: 1 },
    });
    expect(entry?.costUsd).toBeCloseTo((2000 * CLEF_USD_PER_MILLION_INPUT) / 1_000_000, 12);
    expect(entry?.response.output).toMatchObject({
      answers: { pick: { type: 'choice', choice: 'pass', confidence: 0.5 } },
    });
    expect(agent.log).toEqual(sink.entries);
    expect(agent.spend).toMatchObject({ calls: 1, usage: { input: 2000 } });
    expect(agent.spend.costUsd).toBeCloseTo((2000 * CLEF_USD_PER_MILLION_INPUT) / 1_000_000, 12);
  });
});

describe('when Clef does not answer', () => {
  /** A classifier that fails as told. */
  function failing(error: () => Promise<Classification>): Classifier {
    return { classify: error };
  }

  it('falls back to the autopilot default, says so, and concedes after three in a row', async () => {
    const agent = new ClefAgent({
      classifier: failing(() => Promise.reject(new Error('Clef -> 503 Service Unavailable'))),
    });
    const request = sampleRequest('priority');
    for (let it = 0; it < 4; it += 1) {
      expect(await decide(agent, request)).toEqual(autoPass(request));
    }
    expect(agent.log.map((it) => it.response.recovery)).toEqual([
      'timeout',
      'timeout',
      'conceded',
      'conceded',
    ]);
    expect(agent.concession?.reason).toBe('pilot_error');

    // A new game is a new seat.
    await decide(agent, request, 'g2');
    expect(agent.concession).toBeUndefined();
  });

  it('times out a call that never comes back', async () => {
    const agent = new ClefAgent({
      classifier: failing(() => new Promise<Classification>(() => undefined)),
      timeoutMs: 5,
    });
    const request = sampleRequest('yesNo');
    expect(await decide(agent, request)).toEqual({ kind: 'yesNo', yes: false });
    expect(agent.log[0]?.response).toMatchObject({ recovery: 'timeout', error: /within 5ms/ });
  });

  it('refuses a bad token outright, so the run stops', async () => {
    const agent = new ClefAgent({
      classifier: failing(() =>
        Promise.reject(new ClefHttpError(401, 'Clef -> 401 Unauthorized: bad token')),
      ),
    });
    await expect(decide(agent, sampleRequest('priority'))).rejects.toThrow(PilotApiError);
  });

  it('answers a reply that skipped a question with the default, as invalid', async () => {
    const agent = new ClefAgent({
      classifier: {
        classify: () =>
          Promise.resolve({
            answers: {},
            usage: { inputTokens: 10, outputTokens: 0 },
            costUsd: 1e-6,
          }),
      },
    });
    const request = sampleRequest('yesNo');
    expect(await decide(agent, request)).toEqual(autoPass(request));
    expect(agent.log[0]?.response).toMatchObject({ recovery: 'invalid', attempts: 1 });
    expect(agent.log[0]?.costUsd).toBe(1e-6);
  });

  it('will not start without the credentials, and names them', () => {
    vi.stubEnv('CLOUDFLARE_ACCOUNT_ID', '');
    vi.stubEnv('CLOUDFLARE_API_TOKEN', '');
    expect(() => new ClefAgent()).toThrow(/CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN/);
  });
});
