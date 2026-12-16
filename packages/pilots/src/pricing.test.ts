/**
 * The price list, against numbers worked out by hand.
 *
 * Arithmetic this simple is only worth testing because the failure mode is
 * silent: a misplaced zero makes a benchmark report a cost that is wrong by an
 * order of magnitude and nothing else notices. So each case is the published
 * price times a round number of tokens, written out.
 */
import { describe, expect, it } from 'vitest';

import {
  CACHE_MINIMUM_TOKENS,
  DEFAULT_PILOT_MODEL,
  MODEL_PRICES,
  NO_USAGE,
  addUsage,
  costUsd,
  isOpenRouterModel,
  usageOf,
} from './pricing.js';

describe('what a million tokens cost', () => {
  it('charges Haiku its list price for plain input and output', () => {
    expect(costUsd('claude-haiku-4-5', { ...NO_USAGE, input: 1_000_000 })).toBeCloseTo(1, 10);
    expect(costUsd('claude-haiku-4-5', { ...NO_USAGE, output: 1_000_000 })).toBeCloseTo(5, 10);
  });

  it('charges a cache read a tenth of the input price', () => {
    expect(costUsd('claude-haiku-4-5', { ...NO_USAGE, cached: 1_000_000 })).toBeCloseTo(0.1, 10);
  });

  it('charges a cache write a quarter more than the input price', () => {
    expect(costUsd('claude-haiku-4-5', { ...NO_USAGE, cacheWrite: 1_000_000 })).toBeCloseTo(
      1.25,
      10,
    );
  });

  it('prices each model as itself', () => {
    const million = { ...NO_USAGE, input: 1_000_000 };
    expect(costUsd('claude-sonnet-5', million)).toBeCloseTo(2, 10);
    expect(costUsd('claude-opus-5', million)).toBeCloseTo(5, 10);
  });

  it('charges an OpenRouter model its own cache read price', () => {
    const model = 'openrouter/openai/gpt-5-nano';
    expect(costUsd(model, { ...NO_USAGE, input: 1_000_000 })).toBeCloseTo(0.05, 10);
    expect(costUsd(model, { ...NO_USAGE, cached: 1_000_000 })).toBeCloseTo(0.01, 10);
    expect(costUsd(model, { ...NO_USAGE, output: 1_000_000 })).toBeCloseTo(0.4, 10);
    expect(isOpenRouterModel(model)).toBe(true);
    expect(isOpenRouterModel('claude-haiku-4-5')).toBe(false);
    expect(isOpenRouterModel('openrouter/nobody/unpriced')).toBe(false);
  });

  it('costs nothing when nothing was spent', () => {
    expect(costUsd('claude-opus-5', NO_USAGE)).toBe(0);
  });

  it('is what a realistic decision costs, to the tenth of a cent', () => {
    // A mid-game decision: the prompt cached, a short board, a short answer.
    // 900 + 5_200/10 + 80*5 = 1_820 dollar-millionths.
    const decision = { input: 900, cached: 5_200, cacheWrite: 0, output: 80 };
    expect(costUsd('claude-haiku-4-5', decision)).toBeCloseTo(0.00182, 8);
  });
});

describe('reading the SDK usage', () => {
  it('splits the three kinds of input token apart', () => {
    expect(
      usageOf({
        input_tokens: 10,
        output_tokens: 20,
        cache_read_input_tokens: 30,
        cache_creation_input_tokens: 40,
      }),
    ).toEqual({ input: 10, cached: 30, cacheWrite: 40, output: 20 });
  });

  it('takes a missing cache count as no cache, which is what the API means by null', () => {
    expect(usageOf({ input_tokens: 10, output_tokens: 20 })).toEqual({
      input: 10,
      cached: 0,
      cacheWrite: 0,
      output: 20,
    });
    expect(usageOf({})).toEqual(NO_USAGE);
  });

  it('adds two usages field by field', () => {
    expect(addUsage({ input: 1, cached: 2, cacheWrite: 3, output: 4 }, NO_USAGE)).toEqual({
      input: 1,
      cached: 2,
      cacheWrite: 3,
      output: 4,
    });
    expect(
      addUsage(
        { input: 1, cached: 2, cacheWrite: 3, output: 4 },
        { input: 10, cached: 20, cacheWrite: 30, output: 40 },
      ),
    ).toEqual({ input: 11, cached: 22, cacheWrite: 33, output: 44 });
  });
});

describe('the table itself', () => {
  it('prices every model a pilot may fly', () => {
    for (const [model, price] of Object.entries(MODEL_PRICES)) {
      expect(price.input, model).toBeGreaterThan(0);
      expect(price.output, model).toBeGreaterThan(price.input);
    }
  });

  it('defaults to the cheap fast one, because a benchmark is thousands of calls', () => {
    expect(DEFAULT_PILOT_MODEL).toBe('claude-haiku-4-5');
  });

  it('knows Haiku is the hardest model to get a cache hit out of', () => {
    expect(CACHE_MINIMUM_TOKENS['claude-haiku-4-5']).toBe(4096);
    expect(CACHE_MINIMUM_TOKENS['claude-haiku-4-5']).toBeGreaterThan(
      CACHE_MINIMUM_TOKENS['claude-sonnet-5'],
    );
  });
});
