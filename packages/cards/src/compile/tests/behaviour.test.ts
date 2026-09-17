/**
 * The behaviour tests, driven against a stubbed model.
 *
 * The scenarios themselves are a model's business and no unit test can judge
 * them — what is pinned here is the contract around them: the answer is an
 * object with two to four scenarios and a note, a scenario the engine will not
 * read is refused with the engine's own words, and the model gets exactly one
 * more chance. That is the same budget the compiler gives a card, for the same
 * reason: an answer that is not scenarios twice is a card for a person.
 */

import { describe, expect, it } from 'vitest';

import type Anthropic from '@anthropic-ai/sdk';
import type { CardDef } from '@mtg-lab/engine-client';

import type { CompilerClient } from '../compiler.js';
import {
  SCENARIO_PROMPT_PATH,
  behaviourScenarios,
  behaviourTurn,
  scenarioPrompt,
} from './behaviour.js';
import type { Scenario } from './scenario.js';

const CARD: CardDef = {
  key: 'test:witch',
  name: 'Vengeful Bloodwitch',
  printed: {
    manaValue: 2,
    typeLine: 'Creature — Vampire',
    types: ['creature'],
    oracleText:
      'Whenever this creature or another creature you control dies, target opponent loses 1 life and you gain 1 life.',
    manaCost: '{1}{B}',
    colors: ['B'],
    power: '1',
    toughness: '1',
  },
  abilities: [
    {
      kind: 'triggered',
      text: 'Whenever this creature or another creature you control dies, target opponent loses 1 life and you gain 1 life.',
      on: { kind: 'dies', object: { types: ['creature'] } },
      effects: [],
    },
  ],
  support: { status: 'supported' },
  meta: { compilerVersion: 'fastpath', schemaVersion: 2, sourceHash: 'x' },
};

const scenario = (name: string): Scenario => ({
  name,
  setup: { players: [{ battlefield: [{ card: 'test:witch', label: 'witch' }] }, {}] },
  expect: [{ kind: 'life', player: 1, value: 19 }],
});

/** A client that answers with a queue of canned strings. */
class StubClient implements CompilerClient {
  readonly requests: Anthropic.MessageStreamParams[] = [];

  constructor(private readonly answers: readonly string[]) {}

  get lastMessages(): string {
    const params = this.requests[this.requests.length - 1];
    return (params?.messages ?? [])
      .map((message) => (typeof message.content === 'string' ? message.content : ''))
      .join('\n');
  }

  readonly messages = {
    stream: (params: Anthropic.MessageStreamParams) => {
      this.requests.push(params);
      const text = this.answers[this.requests.length - 1] ?? '{}';
      return {
        finalMessage: (): Promise<Anthropic.Message> =>
          Promise.resolve({
            id: 'msg_1',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5',
            content: [{ type: 'text', text, citations: null }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            container: null,
            context_management: null,
            usage: { input_tokens: 10, output_tokens: 20 },
          } as unknown as Anthropic.Message),
      };
    },
  };
}

const GOOD = JSON.stringify({ scenarios: [scenario('one'), scenario('two')], notes: 'drains' });
const ONE_TOO_FEW = JSON.stringify({ scenarios: [scenario('only')], notes: '' });
const NOT_JSON = 'here are your scenarios, in prose';

describe('the prompt', () => {
  it('is committed, and describes the DSL the engine actually runs', () => {
    const prompt = scenarioPrompt();
    expect(SCENARIO_PROMPT_PATH).toContain('prompts/scenarios.md');
    for (const kind of ['cast', 'activate', 'resolveStack', 'hasKeyword', 'legalTargets']) {
      expect(prompt).toContain(kind);
    }
  });

  it('shows the model the abilities it is testing, not only the text', () => {
    const turn = behaviourTurn(CARD);
    expect(turn).toContain('Whenever this creature or another creature you control dies');
    expect(turn).toContain('"kind": "triggered"');
  });
});

describe('behaviourScenarios', () => {
  it('takes a well-formed answer', async () => {
    const client = new StubClient([GOOD]);
    const answer = await behaviourScenarios(CARD, { client });

    expect(answer.scenarios.map((it) => it.name)).toEqual(['one', 'two']);
    expect(answer.notes).toBe('drains');
    expect(answer.attempts).toBe(1);
    expect(answer.refused).toEqual([]);
  });

  it('asks again with what was wrong, and stops after the second answer', async () => {
    const client = new StubClient([NOT_JSON, GOOD]);
    const answer = await behaviourScenarios(CARD, { client });

    expect(answer.attempts).toBe(2);
    expect(answer.scenarios).toHaveLength(2);
    expect(answer.refused[0]).toContain('not JSON');
    expect(client.lastMessages).toContain('Those scenarios cannot be run');
  });

  it('refuses one scenario too few, because the contract says two', async () => {
    const client = new StubClient([ONE_TOO_FEW, ONE_TOO_FEW]);
    const answer = await behaviourScenarios(CARD, { client });

    expect(answer.scenarios).toEqual([]);
    expect(answer.refused[0]).toContain('at least 2');
    expect(client.requests).toHaveLength(2);
  });

  it('lets the engine be the judge of a scenario, and passes its refusal back', async () => {
    const client = new StubClient([GOOD, GOOD]);
    const check = (scenario_: Scenario): Promise<string | null> =>
      Promise.resolve(scenario_.name === 'two' ? 'unknown field `steps[0].kind`' : null);

    const answer = await behaviourScenarios(CARD, { client, check });
    expect(answer.refused[0]).toContain('the engine refused it');
    expect(client.lastMessages).toContain('unknown field');
  });

  it('never writes a scenario for a card it could not answer for', async () => {
    const client = new StubClient([NOT_JSON, NOT_JSON]);
    const answer = await behaviourScenarios(CARD, { client });
    expect(answer.scenarios).toEqual([]);
    expect(answer.attempts).toBe(2);
  });
});
