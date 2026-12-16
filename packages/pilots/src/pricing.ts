/**
 * What a decision cost, in dollars.
 *
 * A benchmark that cannot say what it spent is not a benchmark, so every LLM
 * decision carries its own price and a game carries the sum. The table is the
 * published per-million-token list price for the models a pilot is allowed to
 * fly, transcribed from the `claude-api` skill's model table; the two derived
 * rates are the documented multipliers on the input price — a cache **read**
 * costs 0.1x, a cache **write** costs 1.25x at the five-minute TTL this agent
 * uses.
 *
 * Prices are stated per million tokens because that is how they are published,
 * and divided once here, so a transcription error is a wrong number next to the
 * right one rather than an exponent nobody can check.
 *
 * The OpenRouter models are spelled as pi spells them, `openrouter/<vendor>/<model>`,
 * and priced from OpenRouter's own model list (2026-12-16). They have no cache
 * write surcharge and a cache read price of their own, so each states it.
 */

/** The Claude models, called through the Anthropic API. */
export type ClaudeModel = 'claude-haiku-4-5' | 'claude-sonnet-5' | 'claude-opus-5';

/** The models called through OpenRouter's OpenAI-compatible API. */
export type OpenRouterModel =
  'openrouter/openai/gpt-5-nano' | 'openrouter/openai/gpt-5-mini' | 'openrouter/x-ai/grok-4.3';

/** The models a pilot may fly. */
export type PilotModel = ClaudeModel | OpenRouterModel;

/** The default: fast and cheap, which is what a benchmark of thousands of decisions needs. */
export const DEFAULT_PILOT_MODEL: PilotModel = 'claude-haiku-4-5';

/** What a model charges, in dollars per million tokens. */
export interface ModelPrice {
  /** Input tokens that were neither written to nor read from the cache. */
  readonly input: number;
  /** Output tokens. */
  readonly output: number;
  /** Input tokens read from the cache, when the provider prices them itself. */
  readonly cacheRead?: number;
}

/** A cache read costs a tenth of the input price. */
const CACHE_READ_MULTIPLIER = 0.1;

/** A cache write at the five-minute TTL costs a quarter more than the input price. */
const CACHE_WRITE_MULTIPLIER = 1.25;

/** Dollars per million tokens, as published. */
export const MODEL_PRICES: Record<PilotModel, ModelPrice> = {
  'claude-haiku-4-5': { input: 1, output: 5 },
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-opus-5': { input: 5, output: 25 },
  'openrouter/openai/gpt-5-nano': { input: 0.05, output: 0.4, cacheRead: 0.01 },
  'openrouter/openai/gpt-5-mini': { input: 0.25, output: 2, cacheRead: 0.03 },
  'openrouter/x-ai/grok-4.3': { input: 1.25, output: 2.5, cacheRead: 0.2 },
};

/** Whether a model is called through OpenRouter rather than the Anthropic API. */
export function isOpenRouterModel(model: string): model is OpenRouterModel {
  return Object.hasOwn(MODEL_PRICES, model) && model.startsWith('openrouter/');
}

/**
 * The smallest prompt prefix each model will cache, in tokens.
 *
 * Below it a `cache_control` marker is silently ignored — no error, and
 * `cache_creation_input_tokens` simply stays zero. Haiku 4.5's floor is 4096,
 * by far the highest of the three, which is the constraint the pilot's system
 * prompt is written to clear: see `prompts/pilot.md`. OpenAI's models cache any
 * prefix past 1024 tokens on their own, with no marker at all.
 */
export const CACHE_MINIMUM_TOKENS: Record<PilotModel, number> = {
  'claude-haiku-4-5': 4096,
  'claude-sonnet-5': 1024,
  'claude-opus-5': 512,
  'openrouter/openai/gpt-5-nano': 1024,
  'openrouter/openai/gpt-5-mini': 1024,
  'openrouter/x-ai/grok-4.3': 1024,
};

/** How many tokens one decision used, split by how each kind was billed. */
export interface TokenUsage {
  /** Uncached input tokens, billed at the full input price. */
  readonly input: number;
  /** Input tokens served from the prompt cache, billed at a tenth. */
  readonly cached: number;
  /** Input tokens written into the prompt cache, billed at 1.25x. */
  readonly cacheWrite: number;
  /** Output tokens. */
  readonly output: number;
}

/** No tokens at all — what an auto-answered decision used. */
export const NO_USAGE: TokenUsage = { input: 0, cached: 0, cacheWrite: 0, output: 0 };

/** What one decision's tokens cost on one model, in dollars. */
export function costUsd(model: PilotModel, usage: TokenUsage): number {
  const price = MODEL_PRICES[model];
  const perMillion =
    usage.input * price.input +
    usage.cached * (price.cacheRead ?? price.input * CACHE_READ_MULTIPLIER) +
    usage.cacheWrite * price.input * CACHE_WRITE_MULTIPLIER +
    usage.output * price.output;
  return perMillion / 1_000_000;
}

/**
 * The tokens a reply reports, in this module's terms.
 *
 * The SDK's `Usage` counts the three input kinds in separate fields, any of
 * which can be `null` when the request did not use the cache at all.
 */
export function usageOf(usage: {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}): TokenUsage {
  return {
    input: usage.input_tokens ?? 0,
    cached: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
  };
}

/** Two usages, added. */
export function addUsage(left: TokenUsage, right: TokenUsage): TokenUsage {
  return {
    input: left.input + right.input,
    cached: left.cached + right.cached,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    output: left.output + right.output,
  };
}
