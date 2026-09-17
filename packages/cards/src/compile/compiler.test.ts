/**
 * The LLM path, driven end to end against a stubbed client.
 *
 * No key, no network, no bridge: the client is the two methods `compiler.ts`
 * declares, so the retry, the `partial` verdict and the usage accounting are all
 * exercised against canned answers. What is *not* stubbed is the validation —
 * `ajv` runs against the committed schema the engine exported, so a canned answer
 * that would not load is rejected here exactly as a real one would be.
 */

import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type Anthropic from '@anthropic-ai/sdk';
import { schemaBundle, type ValidateCardResult } from '@mtg-lab/engine-client';

import { migrate, openPoolDb } from '../db/schema.js';
import { buildBundle, type CompileBundle } from './bundle.js';
import {
  CompileError,
  compileOutputSchema,
  compileWithModel,
  oracleTextViolations,
  type CompilerClient,
  type CompileOutput,
} from './compiler.js';
import { seedPool } from './compile.fixtures.js';
import { promptVersion } from './prompt.js';
import { PoolCardSource } from './source.js';

/** The draw trigger the fast path cannot take, as a correct answer. */
const DRAW_TRIGGER = {
  kind: 'triggered' as const,
  text: 'When this creature enters, draw a card.',
  on: { kind: 'entersBattlefield' as const, object: { types: ['creature' as const] } },
  effects: [
    {
      kind: 'draw' as const,
      player: { kind: 'controller' as const },
      amount: { kind: 'const' as const, value: 1 },
    },
  ],
};

const FLYING = { kind: 'keyword' as const, text: 'Flying', keyword: { kind: 'flying' as const } };

function answer(over: Partial<CompileOutput> = {}): CompileOutput {
  return { abilities: [FLYING, DRAW_TRIGGER], notes: '', confidence: 0.95, ...over };
}

/** A client that reads from a queue of canned answers and records what it saw. */
class StubClient implements CompilerClient {
  readonly requests: Anthropic.MessageStreamParams[] = [];
  readonly #answers: string[];

  constructor(answers: readonly (string | CompileOutput)[]) {
    this.#answers = answers.map((one) => (typeof one === 'string' ? one : JSON.stringify(one)));
  }

  readonly messages = {
    stream: (params: Anthropic.MessageStreamParams) => {
      this.requests.push(params);
      const text = this.#answers.shift();
      if (text === undefined) throw new Error('the compiler asked more times than expected');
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
            usage: {
              input_tokens: 100,
              output_tokens: 200,
              cache_creation_input_tokens: 12_000,
              cache_read_input_tokens: 0,
            },
          } as unknown as Anthropic.Message),
      };
    },
  };
}

/** A bridge that objects once and then stops objecting. */
function pickyValidator(violations: readonly { path: string; message: string }[]): {
  validateCard(): Promise<ValidateCardResult>;
  calls: number;
} {
  const state = {
    calls: 0,
    validateCard(): Promise<ValidateCardResult> {
      state.calls += 1;
      return Promise.resolve(
        state.calls === 1 ? { valid: false, violations } : { valid: true, violations: [] },
      );
    },
  };
  return state;
}

describe('compileOutputSchema', () => {
  it('takes its abilities and its definitions from what the engine exported', () => {
    const schema = compileOutputSchema();
    const cardDef = schemaBundle().cardDef as {
      $defs: Record<string, unknown>;
      properties: Record<string, unknown>;
    };
    expect(schema['properties']).toMatchObject({ abilities: cardDef.properties['abilities'] });
    expect(Object.keys(schema['$defs'] as object)).toEqual(Object.keys(cardDef.$defs));
    expect(schema['required']).toEqual(['abilities', 'notes', 'confidence']);
  });
});

describe('oracleTextViolations', () => {
  it('passes a text that is part of the oracle text', () => {
    expect(oracleTextViolations([FLYING], 'Flying\nVigilance')).toEqual([]);
  });

  it('catches a model translating a card it half-remembers', () => {
    const violations = oracleTextViolations([{ ...FLYING, text: 'Trample' }], 'Flying\nVigilance');
    expect(violations).toHaveLength(1);
    expect(violations[0]?.path).toBe('abilities[0].text');
  });

  it('ignores reminder text and re-wrapping on both sides', () => {
    expect(
      oracleTextViolations([{ ...FLYING, text: 'flying' }], 'Flying (It can only be blocked…)'),
    ).toEqual([]);
  });
});

describe('compileWithModel', () => {
  let db: DatabaseSync;
  let bundle: CompileBundle;

  beforeEach(() => {
    db = openPoolDb(':memory:');
    migrate(db);
    seedPool(db);
    const input = new PoolCardSource(db).get('Cloudkin Seer');
    if (input === null) throw new Error('fixture is missing');
    bundle = buildBundle(input);
  });

  afterEach(() => {
    db.close();
  });

  it('turns one good answer into a validated card', async () => {
    const client = new StubClient([answer()]);
    const result = await compileWithModel(bundle, { client });

    expect(result.attempts).toBe(1);
    expect(result.card.name).toBe('Cloudkin Seer');
    expect(result.card.support.status).toBe('supported');
    expect(result.card.meta).toMatchObject({
      // `llm-p<revision>-<hash of the rendered prompt>`: an edit to the contract
      // moves the hash, so a card compiled under an older one is recompiled even
      // if nobody remembered to bump the revision.
      compilerVersion: `llm-p${promptVersion()}`,
      model: 'claude-sonnet-5',
      sourceHash: bundle.sourceHash,
    });
    // The printed half came from the card source, not from the answer.
    expect(result.card.printed.manaCost).toBe('{2}{U}');
  });

  it('asks against the engine schema, with the contract cached', () => {
    const client = new StubClient([answer()]);
    return compileWithModel(bundle, { client }).then(() => {
      const [request] = client.requests;
      expect(request?.output_config?.format).toMatchObject({ type: 'json_schema' });
      expect(request?.thinking).toEqual({ type: 'adaptive' });
      const system = request?.system;
      expect(Array.isArray(system) && system[0]?.cache_control).toEqual({ type: 'ephemeral' });
    });
  });

  it('marks a card with an unsupported ability as partial, and says why', async () => {
    const unsupported = {
      kind: 'unsupported' as const,
      text: 'When this creature enters, draw a card.',
      reason: 'no verb for conspiring',
    };
    const result = await compileWithModel(bundle, {
      client: new StubClient([answer({ abilities: [FLYING, unsupported] })]),
    });

    expect(result.card.support.status).toBe('partial');
    expect(result.card.support.reasons).toEqual([
      'When this creature enters, draw a card.: no verb for conspiring',
    ]);
  });

  it('re-asks once with every violation the bridge found, in band', async () => {
    const validator = pickyValidator([
      { path: 'abilities[1]', message: 'target 0 does not exist' },
    ]);
    const client = new StubClient([answer(), answer()]);
    const result = await compileWithModel(bundle, { client, validator });

    expect(result.attempts).toBe(2);
    expect(result.rejected[0]?.[0]?.message).toBe('target 0 does not exist');
    // The second request carries the first answer and the complaint about it.
    const second = client.requests[1]?.messages ?? [];
    expect(second).toHaveLength(3);
    expect(second[1]?.role).toBe('assistant');
    expect(JSON.stringify(second[2]?.content)).toContain('target 0 does not exist');
  });

  it('re-asks when the answer is not even JSON', async () => {
    const client = new StubClient(['Sure! Here is the card.', answer()]);
    const result = await compileWithModel(bundle, { client });
    expect(result.attempts).toBe(2);
    expect(result.rejected[0]?.[0]?.message).toMatch(/not JSON/);
  });

  it('rejects a hallucinated kind against ajv, without a round trip', async () => {
    const drain = { kind: 'drainLife', text: 'Flying', amount: 2 } as never;
    const client = new StubClient([answer({ abilities: [drain] }), answer()]);
    const result = await compileWithModel(bundle, { client });
    expect(result.attempts).toBe(2);
    expect(result.rejected[0]?.length).toBeGreaterThan(0);
  });

  it('gives up after two attempts, carrying the reasons out', async () => {
    const client = new StubClient(['nope', 'still nope']);
    await expect(compileWithModel(bundle, { client })).rejects.toBeInstanceOf(CompileError);
  });

  it('adds up what the card cost, counting cache writes apart from input', async () => {
    const result = await compileWithModel(bundle, { client: new StubClient([answer()]) });
    expect(result.usage).toMatchObject({
      inputTokens: 100,
      outputTokens: 200,
      cacheCreationTokens: 12_000,
      cacheReadTokens: 0,
    });
    // 100 in + 12k written at 1.25x, at $2/MTok, plus 200 out at $10/MTok.
    expect(result.usage.costUsd).toBeCloseTo((100 * 2 + 12_000 * 2 * 1.25 + 200 * 10) / 1e6, 10);
  });
});
