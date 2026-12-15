/**
 * The review loop, against a scripted runner and a stubbed model.
 *
 * The two halves worth pinning are the ones that decide what a failure *means*
 * and what is spent on it: a failure that is the generator's is never a reason
 * to recompile, an engine that fails its own fixtures is never a reason either,
 * and a card that is really wrong escalates — the second attempt is Opus at
 * `xhigh`, and the model is told exactly which scenario failed and what the
 * engine said. None of that needs a network, a key or an engine build:
 * `ScenarioRunner` and `CompilerClient` are both interfaces.
 */

import { describe, expect, it } from 'vitest';

import type Anthropic from '@anthropic-ai/sdk';
import type { CardDef } from '@mtg-lab/engine-client';

import type { CompilerClient, CompileOutput } from '../compiler.js';
import { buildBundle } from '../bundle.js';
import { baselineBoard } from './baseline.js';
import {
  ESCALATED_EFFORT,
  ESCALATED_MODEL,
  classify,
  fixtureCanary,
  reviewAndRepair,
  reviewStatus,
  runCanary,
  vocabularyGap,
  type ClassifiedFailure,
  type FailureKind,
  type ScenarioRunner,
} from './review.js';
import type { Scenario, ScenarioResult } from './scenario.js';

/** A bridge that answers with whatever the test told it to. */
class ScriptedRunner implements ScenarioRunner {
  readonly seen: Scenario[] = [];
  readonly #answer: (scenario: Scenario, index: number) => ScenarioResult;

  constructor(answer: (scenario: Scenario, index: number) => ScenarioResult) {
    this.#answer = answer;
  }

  runScenario(scenario: Scenario): Promise<ScenarioResult> {
    this.seen.push(scenario);
    return Promise.resolve(this.#answer(scenario, this.seen.length - 1));
  }
}

function passed(scenario: Scenario): ScenarioResult {
  return { name: scenario.name, passed: true, failures: [] };
}

function failed(
  scenario: Scenario,
  failure = { at: 'expect[0] (pt)', message: 'expected pt 3/3, got 2/2' },
): ScenarioResult {
  return { name: scenario.name, passed: false, failures: [failure] };
}

/** A card whose tests are about it: a 2/2 flying for two. */
function bear(over: Partial<CardDef> = {}): CardDef {
  const card: CardDef = {
    key: 'test:bear',
    name: 'Test Bear',
    printed: {
      manaValue: 2,
      typeLine: 'Creature — Bear',
      types: ['creature'],
      oracleText: 'Flying',
      manaCost: '{1}{G}',
      colors: ['G'],
      power: '2',
      toughness: '2',
    },
    abilities: [{ kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } }],
    support: { status: 'supported' },
    meta: { compilerVersion: 'fastpath', schemaVersion: 2, sourceHash: 'deadbeef' },
  };
  return { ...card, ...over };
}

/** A board with a Forest, so the generator can write a cast scenario at all. */
const BOARD = baselineBoard([
  {
    key: 'test:forest',
    name: 'Forest',
    printed: {
      manaValue: 0,
      typeLine: 'Basic Land — Forest',
      types: ['land'],
      subtypes: ['Forest'],
      supertypes: ['basic'],
      oracleText: '({T}: Add {G}.)',
    },
    abilities: [],
    support: { status: 'supported' },
    meta: { compilerVersion: 'fastpath', schemaVersion: 2, sourceHash: 'forest' },
  },
]);

/** A client that answers with a queue of canned `CompileOutput`s. */
class StubClient implements CompilerClient {
  readonly requests: Anthropic.MessageStreamParams[] = [];
  readonly #answers: string[];

  constructor(answers: readonly CompileOutput[]) {
    this.#answers = answers.map((one) => JSON.stringify(one));
  }

  get models(): string[] {
    return this.requests.map((request) => request.model);
  }

  get efforts(): (string | undefined)[] {
    return this.requests.map((request) => {
      const config = request.output_config as { effort?: string } | undefined;
      return config?.effort;
    });
  }

  get text(): string {
    return this.requests
      .flatMap((request) => request.messages)
      .map((message) => (typeof message.content === 'string' ? message.content : ''))
      .join('\n');
  }

  readonly messages = {
    stream: (params: Anthropic.MessageStreamParams) => {
      this.requests.push(params);
      const text = this.#answers.shift();
      if (text === undefined) throw new Error('the loop asked more times than expected');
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

const FLYING_ONLY: CompileOutput = {
  abilities: [{ kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } }],
  notes: '',
  confidence: 1,
};

describe('classify', () => {
  const scenario: Scenario = { name: 's', setup: { players: [{}, {}] } };

  it('sends a wrong translation back to the compiler', () => {
    expect(classify(failed(scenario), null)).toBe('card-compile-wrong');
  });

  it('blames the generator for a board the engine could not build', () => {
    expect(
      classify(failed(scenario, { at: 'setup', message: 'no card `x` is loaded' }), null),
    ).toBe('test-wrong');
  });

  it('blames the generator for a target the engine never offered', () => {
    const wrong = failed(scenario, {
      at: 'steps[0] (cast)',
      message: '`foe` is not one of the choices on offer: ["player:1"]',
    });
    expect(classify(wrong, null)).toBe('test-wrong');
  });

  it('blames the generator for a `decide` step the runner could not play', () => {
    for (const message of [
      'the step answers `arrangeCards` and the game asked for `priority`',
      'the game is asking nothing, and the step answers `yesNo`',
      'arrangeCards is not scriptable yet; it arrives with scry in MTG-21',
    ]) {
      expect(classify(failed(scenario, { at: 'steps[3] (decide)', message }), null)).toBe(
        'test-wrong',
      );
    }
  });

  it('blames the engine when the fixtures already failed, whatever the card did', () => {
    expect(classify(failed(scenario), 'the engine failed its own fixture canary')).toBe(
      'engine-bug',
    );
  });
});

describe('the fixture canary', () => {
  it('names only cards the engine ships a fixture for', () => {
    for (const scenario of fixtureCanary()) {
      const keys = (scenario.setup.players ?? []).flatMap((player) =>
        [...(player.hand ?? []), ...(player.battlefield ?? [])].map((placed) => placed.card),
      );
      expect(keys.every((key) => key.startsWith('fixture:'))).toBe(true);
    }
  });

  it('is silent when the engine can play its own fixtures', async () => {
    const runner = new ScriptedRunner((scenario) => passed(scenario));
    expect(await runCanary(runner)).toBeNull();
    expect(runner.seen).toHaveLength(2);
  });

  it('says what broke, and which scenario, when it cannot', async () => {
    const runner = new ScriptedRunner((scenario) =>
      scenario.name.startsWith('canary: a 2/2') ? failed(scenario) : passed(scenario),
    );
    const broken = await runCanary(runner);
    expect(broken).toContain('a 2/2 attacking an empty board');
    expect(broken).toContain('expected pt');
  });
});

describe('reviewAndRepair', () => {
  it('marks a card whose tests fail, and writes the report a human reads', async () => {
    const runner = new ScriptedRunner((scenario, index) =>
      index === 0 ? failed(scenario) : passed(scenario),
    );
    const outcome = await reviewAndRepair(bear(), null, {
      runner,
      board: BOARD,
      engineBroken: null,
    });

    expect(outcome.review.status).toBe('needs-review');
    expect(outcome.compiles).toBe(1);
    expect(outcome.review.markdown).toContain('Test Bear');
    expect(outcome.review.markdown).toContain('expected pt 3/3, got 2/2');
    expect(runner.seen.length).toBeGreaterThan(1);
  });

  it('marks nothing when the engine cannot play its own fixtures', async () => {
    const runner = new ScriptedRunner((scenario) => failed(scenario));
    const outcome = await reviewAndRepair(bear(), null, {
      runner,
      board: BOARD,
      engineBroken: 'the engine failed its own fixture canary',
    });

    expect(outcome.review.status).toBe('supported');
    expect(outcome.review.failures[0]?.kind).toBe('engine-bug');
  });

  it('never recompiles a card that already records a vocabulary gap', async () => {
    const gap = bear({
      abilities: [
        { kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } },
        { kind: 'unsupported', text: 'Ward {2}', reason: 'no ward verb' },
      ],
    });
    expect(vocabularyGap(gap)).toHaveLength(1);

    const runner = new ScriptedRunner((scenario, index) =>
      index === 0 ? failed(scenario) : passed(scenario),
    );
    const client = new StubClient([FLYING_ONLY]);
    const outcome = await reviewAndRepair(gap, bundleOf(gap), {
      runner,
      board: BOARD,
      engineBroken: null,
      compile: { client },
    });

    // Waiting on the engine, not on a person: partial, like its support record.
    expect(outcome.review.status).toBe('partial');
    expect(outcome.review.failures[0]?.kind).toBe('vocabulary-gap');
    expect(client.requests).toHaveLength(0);
  });

  it('comes to one of three verdicts, and only a bad translation needs review', () => {
    const gap = bear({
      abilities: [{ kind: 'unsupported', text: 'Flying', reason: 'no verb' }],
      support: { status: 'partial', reasons: ['no verb'] },
    });
    const failure = (kind: FailureKind): ClassifiedFailure => ({ kind, test: 't', failures: [] });

    expect(reviewStatus(bear(), [])).toBe('supported');
    expect(reviewStatus(bear(), [failure('test-wrong')])).toBe('supported');
    expect(reviewStatus(gap, [])).toBe('partial');
    expect(reviewStatus(gap, [failure('vocabulary-gap')])).toBe('partial');
    expect(reviewStatus(gap, [failure('card-compile-wrong')])).toBe('needs-review');
    expect(reviewStatus(bear(), [failure('card-compile-wrong')])).toBe('needs-review');
  });

  it('recompiles a wrong card on Opus at xhigh, with the failure in the message', async () => {
    const runner = new ScriptedRunner((scenario, index) =>
      index === 0 ? failed(scenario) : passed(scenario),
    );
    const client = new StubClient([FLYING_ONLY]);
    const outcome = await reviewAndRepair(bear(), bundleOf(bear()), {
      runner,
      board: BOARD,
      engineBroken: null,
      compile: { client },
    });

    expect(outcome.compiles).toBe(2);
    expect(outcome.review.status).toBe('supported');
    expect(client.models).toEqual([ESCALATED_MODEL]);
    expect(client.efforts).toEqual([ESCALATED_EFFORT]);
    expect(client.text).toContain('Your translation of this card passed every schema');
    expect(client.text).toContain('Test Bear');
  });

  it('keeps the card marked when three compiles still do not hold', async () => {
    const runner = new ScriptedRunner((scenario) => failed(scenario));
    const client = new StubClient([FLYING_ONLY, FLYING_ONLY]);
    const outcome = await reviewAndRepair(bear(), bundleOf(bear()), {
      runner,
      board: BOARD,
      engineBroken: null,
      compile: { client },
    });

    expect(outcome.compiles).toBe(3);
    expect(outcome.review.status).toBe('needs-review');
    expect(client.models).toEqual([ESCALATED_MODEL, ESCALATED_MODEL]);
    expect(outcome.usage).toHaveLength(2);
  });

  it('tests and reports with no compiler at all, which is a keyless machine', async () => {
    const runner = new ScriptedRunner((scenario) => passed(scenario));
    const outcome = await reviewAndRepair(bear(), null, {
      runner,
      board: BOARD,
      engineBroken: null,
    });

    expect(outcome.review.status).toBe('supported');
    expect(outcome.scenarios.length).toBeGreaterThan(0);
    expect(outcome.compiles).toBe(1);
  });
});

/** The bundle a card would have been compiled from. */
function bundleOf(card: CardDef): ReturnType<typeof buildBundle> {
  return buildBundle({
    oracleId: card.key,
    name: card.name,
    manaCost: card.printed.manaCost ?? '',
    manaValue: card.printed.manaValue,
    typeLine: card.printed.typeLine,
    types: [...card.printed.types],
    subtypes: [...(card.printed.subtypes ?? [])],
    supertypes: [...(card.printed.supertypes ?? [])],
    colors: [...(card.printed.colors ?? [])],
    power: card.printed.power ?? null,
    toughness: card.printed.toughness ?? null,
    loyalty: card.printed.loyalty ?? null,
    oracleText: card.printed.oracleText,
    keywords: [],
    layout: 'normal',
    faces: [],
    mtga: [],
  });
}
