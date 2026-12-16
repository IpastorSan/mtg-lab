/**
 * OpenRouter, the one door to a non-Anthropic model.
 *
 * The repo's key for real runs is `OPENROUTER_API_KEY` (the deck builder flies
 * GPT-5 nano through it), so this is the client the blunder annotator asks and
 * the adapter that lets {@link LlmAgent} fly an OpenRouter model. It speaks the
 * OpenAI-compatible chat API with `fetch` and nothing else: two endpoints, one
 * JSON body, and a structured-output schema, which is not worth an SDK.
 *
 * What it reports is what OpenRouter billed: `usage.cost` comes back on every
 * reply, so a run's spend is the provider's number rather than our price table
 * times our token count. {@link openRouterSpend} reads the key's running total,
 * which is the check a budget is held to.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseEnv } from 'node:util';

import type Anthropic from '@anthropic-ai/sdk';

import type { PilotClient, PilotReply } from './llm-agent.js';
import type { TokenUsage } from './pricing.js';

/** Where the API lives. */
export const OPENROUTER_URL = 'https://openrouter.ai/api/v1';

/** How hard a reasoning model thinks before it answers. */
export type ReasoningEffort = 'minimal' | 'low' | 'medium' | 'high';

/** One message of a chat. */
export interface ChatMessage {
  readonly role: 'system' | 'user' | 'assistant';
  readonly content: string;
}

/** One call. */
export interface ChatRequest {
  /** An OpenRouter model id, `openai/gpt-5-nano`; a leading `openrouter/` is dropped. */
  readonly model: string;
  readonly messages: readonly ChatMessage[];
  /** A JSON Schema the answer must follow, and what to call it. */
  readonly schema?: { readonly name: string; readonly schema: unknown; readonly strict: boolean };
  readonly reasoningEffort?: ReasoningEffort;
  /** Room for the answer, reasoning tokens included. */
  readonly maxTokens?: number;
  readonly signal?: AbortSignal;
}

/** What came back. */
export interface ChatReply {
  /** The answer's text, `''` when there was none. */
  readonly content: string;
  /** What the call spent. */
  readonly usage: TokenUsage;
  /** What OpenRouter billed for it, in dollars, when it said. */
  readonly costUsd: number | undefined;
}

/** Anything that answers a {@link ChatRequest}: OpenRouter, or a stub. */
export interface ChatClient {
  chat(request: ChatRequest): Promise<ChatReply>;
}

/** An HTTP failure, with the status a caller decides on. */
export class OpenRouterError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(`OpenRouter -> ${String(status)}: ${message}`);
    this.name = 'OpenRouterError';
    this.status = status;
  }
}

/** How the client is built. */
export interface OpenRouterOptions {
  readonly apiKey: string;
  readonly baseUrl?: string;
  /** `globalThis.fetch` by default; a test hands in its own. */
  readonly fetch?: typeof fetch;
}

/** The body OpenRouter answers a chat with, as far as this file reads it. */
interface Completion {
  readonly choices?: readonly { readonly message?: { readonly content?: string | null } }[];
  readonly usage?: {
    readonly prompt_tokens?: number;
    readonly completion_tokens?: number;
    readonly cost?: number;
    readonly prompt_tokens_details?: { readonly cached_tokens?: number };
  };
}

/** The OpenAI-compatible chat API at OpenRouter. */
export class OpenRouterClient implements ChatClient {
  readonly #apiKey: string;
  readonly #baseUrl: string;
  readonly #fetch: typeof fetch;

  constructor(options: OpenRouterOptions) {
    this.#apiKey = options.apiKey;
    this.#baseUrl = options.baseUrl ?? OPENROUTER_URL;
    this.#fetch = options.fetch ?? globalThis.fetch;
  }

  async chat(request: ChatRequest): Promise<ChatReply> {
    const body = {
      model: request.model.replace(/^openrouter\//u, ''),
      messages: request.messages,
      ...(request.schema === undefined
        ? {}
        : { response_format: { type: 'json_schema', json_schema: request.schema } }),
      ...(request.reasoningEffort === undefined
        ? {}
        : { reasoning: { effort: request.reasoningEffort } }),
      ...(request.maxTokens === undefined ? {} : { max_tokens: request.maxTokens }),
      usage: { include: true },
    };
    const response = await this.#fetch(`${this.#baseUrl}/chat/completions`, {
      method: 'POST',
      headers: this.#headers(),
      body: JSON.stringify(body),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    const text = await response.text();
    if (!response.ok) throw new OpenRouterError(response.status, text.slice(0, 300));
    return readCompletion(JSON.parse(text) as Completion);
  }

  /** What the key has spent so far, in dollars: OpenRouter's own running total. */
  async spend(): Promise<number> {
    const response = await this.#fetch(`${this.#baseUrl}/auth/key`, { headers: this.#headers() });
    const text = await response.text();
    if (!response.ok) throw new OpenRouterError(response.status, text.slice(0, 300));
    const usage = (JSON.parse(text) as { data?: { usage?: unknown } }).data?.usage;
    if (typeof usage !== 'number') throw new Error('OpenRouter did not say what the key has spent');
    return usage;
  }

  #headers(): Record<string, string> {
    return { authorization: `Bearer ${this.#apiKey}`, 'content-type': 'application/json' };
  }
}

/** A reply, in this package's terms. */
function readCompletion(completion: Completion): ChatReply {
  const usage = completion.usage ?? {};
  const cached = usage.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    content: completion.choices?.[0]?.message?.content ?? '',
    usage: {
      input: (usage.prompt_tokens ?? 0) - cached,
      cached,
      cacheWrite: 0,
      output: usage.completion_tokens ?? 0,
    },
    costUsd: usage.cost,
  };
}

/**
 * A client keyed from the environment, or from the nearest `.env` above `cwd`.
 * Throws naming the variable when there is none — never printing its value.
 */
export function openRouterFromEnv(cwd = process.cwd()): OpenRouterClient {
  const apiKey = process.env['OPENROUTER_API_KEY'] ?? readDotEnv(cwd)['OPENROUTER_API_KEY'] ?? '';
  if (apiKey === '') {
    throw new Error("OpenRouter needs OPENROUTER_API_KEY in the environment or the repo's .env");
  }
  return new OpenRouterClient({ apiKey });
}

/** The nearest `.env` at or above `dir`, parsed; empty when there is none. */
function readDotEnv(dir: string): Record<string, string | undefined> {
  for (let at = dir; ; at = dirname(at)) {
    const path = join(at, '.env');
    if (existsSync(path)) return parseEnv(readFileSync(path, 'utf8'));
    if (dirname(at) === at) return {};
  }
}

/** How the pilot adapter is tuned. */
export interface OpenRouterPilotOptions {
  /** `low` by default: a pilot answers dozens of questions a game, on a clock. */
  readonly reasoningEffort?: ReasoningEffort;
  /**
   * Room for the answer, reasoning included; 8192 by default. The pilot asks for
   * 2048, which is Claude's room for the answer alone, and a reasoning model
   * that spends it thinking returns nothing at all.
   */
  readonly maxTokens?: number;
}

/**
 * {@link LlmAgent}'s client, over OpenRouter.
 *
 * The pilot speaks the Anthropic Messages API; this translates the one call it
 * makes. The system blocks become a system message (the cache marker means
 * nothing to OpenAI, which caches long prefixes by itself), the structured
 * output's JSON Schema goes as a non-strict `json_schema` response format —
 * strict mode wants every property required and refuses the bounds the pilot's
 * schemas carry — and the answer comes back as `parsed_output` for the pilot's
 * own reader to validate, exactly as the SDK would hand it over.
 */
export function openRouterPilotClient(
  client: ChatClient,
  options: OpenRouterPilotOptions = {},
): PilotClient {
  return {
    messages: {
      async parse(
        params: Anthropic.MessageCreateParamsNonStreaming,
        requestOptions?: Anthropic.RequestOptions,
      ): Promise<PilotReply> {
        const format = params.output_config?.format;
        const signal = requestOptions?.signal ?? undefined;
        const reply = await client.chat({
          model: params.model,
          messages: [
            ...systemOf(params.system),
            ...params.messages.map((message) => ({
              role: message.role,
              content: textOf(message.content),
            })),
          ],
          ...(format == null
            ? {}
            : { schema: { name: 'decision', schema: format.schema, strict: false } }),
          reasoningEffort: options.reasoningEffort ?? 'low',
          maxTokens: options.maxTokens ?? 8192,
          ...(signal == null ? {} : { signal }),
        });
        return {
          parsed_output: parseJson(reply.content),
          usage: {
            input_tokens: reply.usage.input,
            output_tokens: reply.usage.output,
            cache_read_input_tokens: reply.usage.cached,
            cache_creation_input_tokens: 0,
          },
        };
      },
    },
  };
}

/** The system prompt, as one message. */
function systemOf(system: Anthropic.MessageCreateParamsNonStreaming['system']): ChatMessage[] {
  if (system === undefined) return [];
  return [{ role: 'system', content: textOf(system) }];
}

/** The text of a message, whatever shape it was given in. */
function textOf(content: string | readonly { readonly type: string; text?: string }[]): string {
  if (typeof content === 'string') return content;
  return content.map((block) => block.text ?? '').join('\n');
}

/** The answer as JSON, or `null` when it is not — the pilot's reader says what is wrong. */
function parseJson(content: string): unknown {
  try {
    return JSON.parse(content) as unknown;
  } catch {
    return null;
  }
}
