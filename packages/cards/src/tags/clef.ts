/**
 * A client for Clef, Cloudflare's classifier on Workers AI — and the
 * `Classifier` interface anything else that classifies text can stand behind.
 *
 * Clef reads one piece of text (`state`) and answers up to 64 questions about it
 * in a single call: a `choice` between named options, a `noul` yes/no
 * probability, or a `score` over an ordered list of criteria. It generates no
 * text, which is what makes it cheap (input tokens only) and fast (~0.3 s).
 *
 * The client mirrors `ScryfallClient`'s manners: requests are paced (a slot
 * every `1000 / maxPerSecond` ms, so several can be in flight while the rate
 * stays capped), 429s and 5xx are retried with a back-off, and anything else
 * fails at once — including the 429 that says the account's daily free
 * allocation is spent ({@link DAILY_ALLOCATION_CODE}), which no back-off can
 * outwait. Nothing is cached here — the caller knows what an answer is
 * worth keeping under, this client does not.
 *
 * Credentials come from `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN`,
 * read from the environment or from the nearest `.env` above the working
 * directory (`clefFromEnv`), and are never printed.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { parseEnv } from 'node:util';

import type { HttpResponse } from '../scryfall/client.js';

export type { HttpResponse };

export const DEFAULT_CLEF_MODEL = 'clef-flash';

/**
 * The Workers AI error code of a 429 that means the free plan's 10,000 daily
 * neurons are gone. It comes back for every call until the allocation resets,
 * so retrying it only turns each call into a slow failure.
 */
export const DAILY_ALLOCATION_CODE = 4006;

/** Workers AI's price for clef-flash, in US dollars per million input tokens. */
export const CLEF_USD_PER_MILLION_INPUT = 0.038;

/** The most questions Clef answers in one call. */
export const MAX_CLEF_QUESTIONS = 64;

/** Our own ceiling; Workers AI's is far higher, and this keeps a run polite. */
const DEFAULT_MAX_PER_SECOND = 10;
const MAX_ATTEMPTS = 5;
/** How long a 429 with no `Retry-After` parks the request. */
const DEFAULT_COOLDOWN_MS = 10_000;

/** Pick one of the named options; `criteria` maps an option id to what it means. */
export interface ChoiceQuestion {
  readonly type: 'choice';
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
}

/** A yes/no question, answered as the probability of yes. */
export interface NoulQuestion {
  readonly type: 'noul';
  readonly instructions: string;
}

/** Place the text on an ordered scale, `criteria[0]` lowest. */
export interface ScoreQuestion {
  readonly type: 'score';
  readonly instructions: string;
  readonly criteria: readonly string[];
}

export type Question = ChoiceQuestion | NoulQuestion | ScoreQuestion;

export interface ChoiceAnswer {
  readonly type: 'choice';
  readonly choice: string;
  readonly probabilities: Readonly<Record<string, number>>;
  readonly confidence: number;
}

export interface NoulAnswer {
  readonly type: 'noul';
  /** The probability that the answer is yes. */
  readonly noul: number;
}

export interface ScoreAnswer {
  readonly type: 'score';
  /**
   * The index of the chosen criterion: 0 for `criteria[0]` up to
   * `criteria.length - 1`, as observed from Workers AI (MTG-13), not a 0–1
   * fraction. Divide by `criteria.length - 1` for a fraction.
   */
  readonly score: number;
  readonly probabilities: Readonly<Record<string, number>>;
  readonly confidence: number;
}

export type Answer = ChoiceAnswer | NoulAnswer | ScoreAnswer;

export interface Usage {
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export interface Classification {
  /** One answer per question id asked. */
  readonly answers: Readonly<Record<string, Answer>>;
  readonly usage: Usage;
  /** What the call cost, in US dollars, from `usage`. */
  readonly costUsd: number;
}

/**
 * A response no retry will fix — a bad token, no such model, a malformed
 * request — with its HTTP status, so a caller can stop rather than carry on.
 */
export class ClefHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ClefHttpError';
    this.status = status;
  }
}

/** Anything that answers questions about a text. `ClefClient` is the real one. */
export interface Classifier {
  classify(state: string, questions: Readonly<Record<string, Question>>): Promise<Classification>;
}

export type FetchLike = (
  url: string,
  init: { method: 'POST'; headers: Record<string, string>; body: string },
) => Promise<HttpResponse>;

export interface ClefClientOptions {
  readonly accountId: string;
  readonly apiToken: string;
  readonly model?: string;
  readonly maxPerSecond?: number;
  readonly usdPerMillionInput?: number;
  /** How long a 429 parks a request when it names no `Retry-After`. */
  readonly cooldownMs?: number;
  readonly fetch?: FetchLike;
  /** Where retry notices go; stderr by default. */
  readonly warn?: (message: string) => void;
}

/** The body Workers AI wraps every answer in. */
interface Envelope {
  readonly success?: boolean;
  readonly errors?: readonly { readonly message?: string; readonly code?: number }[];
  readonly result?: {
    readonly answers?: Record<string, Answer>;
    readonly usage?: { readonly input_tokens?: number; readonly output_tokens?: number };
  };
}

export class ClefClient implements Classifier {
  readonly #url: string;
  readonly #apiToken: string;
  readonly #model: string;
  readonly #intervalMs: number;
  readonly #usdPerMillionInput: number;
  readonly #cooldownMs: number;
  readonly #fetch: FetchLike;
  readonly #warn: (message: string) => void;
  /** When the next request may start; each one claims a slot and moves it on. */
  #nextSlotAt = 0;

  constructor(options: ClefClientOptions) {
    this.#model = options.model ?? DEFAULT_CLEF_MODEL;
    this.#url =
      `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(options.accountId)}` +
      `/ai/run/@cf/cloudflare/${this.#model}`;
    this.#apiToken = options.apiToken;
    this.#intervalMs = 1000 / (options.maxPerSecond ?? DEFAULT_MAX_PER_SECOND);
    this.#usdPerMillionInput = options.usdPerMillionInput ?? CLEF_USD_PER_MILLION_INPUT;
    this.#cooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
    this.#fetch = options.fetch ?? globalThis.fetch;
    this.#warn =
      options.warn ??
      ((message) => {
        console.warn(message);
      });
  }

  async classify(
    state: string,
    questions: Readonly<Record<string, Question>>,
  ): Promise<Classification> {
    const count = Object.keys(questions).length;
    if (count < 1 || count > MAX_CLEF_QUESTIONS) {
      throw new Error(
        `Clef takes 1 to ${String(MAX_CLEF_QUESTIONS)} questions a call, not ${String(count)}`,
      );
    }
    const body = JSON.stringify({ model: this.#model, state, questions });

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      await this.#slot();
      const response = await this.#fetch(this.#url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.#apiToken}`,
          'Content-Type': 'application/json',
        },
        body,
      });
      const text = await response.text();
      if (response.ok) return this.#read(text, questions);
      if ((response.status !== 429 && response.status < 500) || isDailyAllocation(text)) {
        throw new ClefHttpError(
          response.status,
          `Clef -> ${String(response.status)} ${response.statusText}: ${errorMessages(text)}`,
        );
      }
      const backoffMs =
        response.status === 429 ? retryAfterMs(response, this.#cooldownMs) : attempt * 1000;
      this.#warn(
        `  ${String(response.status)} from Clef, waiting ${String(Math.round(backoffMs / 1000))}s…`,
      );
      // Park every request, not just this one — the others would only meet the
      // same limit. The retry waits for its slot like any other request.
      this.#nextSlotAt = Math.max(this.#nextSlotAt, Date.now() + backoffMs);
    }
    throw new Error(`Clef -> gave up after ${String(MAX_ATTEMPTS)} attempts`);
  }

  /** What `usage` costs at this client's price. */
  #costOf(usage: Usage): number {
    return (usage.inputTokens * this.#usdPerMillionInput) / 1_000_000;
  }

  /** Wait for this request's turn: one slot every `#intervalMs`, claimed in call order. */
  async #slot(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.#nextSlotAt);
    this.#nextSlotAt = at + this.#intervalMs;
    if (at > now) await delay(at - now);
  }

  #read(text: string, questions: Readonly<Record<string, Question>>): Classification {
    const envelope = JSON.parse(text) as Envelope;
    const answers = envelope.result?.answers;
    if (envelope.success !== true || answers === undefined) {
      throw new Error(`Clef answered without answers: ${errorMessages(text)}`);
    }
    const missing = Object.keys(questions).filter((id) => answers[id] === undefined);
    if (missing.length > 0) throw new Error(`Clef left unanswered: ${missing.join(', ')}`);
    const usage = {
      inputTokens: envelope.result?.usage?.input_tokens ?? 0,
      outputTokens: envelope.result?.usage?.output_tokens ?? 0,
    };
    return { answers, usage, costUsd: this.#costOf(usage) };
  }
}

/**
 * A client with the credentials from the environment, or from the nearest
 * `.env` above `cwd` for whichever of the two the environment lacks. Throws
 * naming what is missing — never what is there.
 */
export function clefFromEnv(
  options: Omit<ClefClientOptions, 'accountId' | 'apiToken'> & { readonly cwd?: string } = {},
): ClefClient {
  const { cwd = process.cwd(), ...rest } = options;
  const fromFile = readDotEnv(cwd);
  const value = (key: string) => process.env[key] ?? fromFile[key] ?? '';
  const accountId = value('CLOUDFLARE_ACCOUNT_ID');
  const apiToken = value('CLOUDFLARE_API_TOKEN');
  const missing = [
    ...(accountId === '' ? ['CLOUDFLARE_ACCOUNT_ID'] : []),
    ...(apiToken === '' ? ['CLOUDFLARE_API_TOKEN'] : []),
  ];
  if (missing.length > 0) {
    throw new Error(
      `Clef needs ${missing.join(' and ')} — set them in the environment or in the repo's .env`,
    );
  }
  return new ClefClient({ ...rest, accountId, apiToken });
}

/**
 * The nearest `.env` at or above `dir`, parsed; empty when there is none. The
 * web chat and the LLM pilot read their model keys through it too, so every
 * credential is looked up in one place.
 */
export function readDotEnv(dir: string): Record<string, string | undefined> {
  for (let at = dir; ; at = dirname(at)) {
    const path = join(at, '.env');
    if (existsSync(path)) return parseEnv(readFileSync(path, 'utf8'));
    if (dirname(at) === at) return {};
  }
}

/** Double whatever the 429 asks for, as `ScryfallClient` does. */
function retryAfterMs(response: HttpResponse, fallbackMs: number): number {
  const header = response.headers.get('retry-after');
  const seconds = header === null ? Number.NaN : Number(header);
  return Number.isFinite(seconds) ? seconds * 2000 : fallbackMs;
}

/** The `errors[].message`s of a Workers AI body, or the body itself when it is not one. */
/** Whether an error body says the daily free allocation is spent. */
function isDailyAllocation(text: string): boolean {
  try {
    const envelope = JSON.parse(text) as Envelope;
    return (envelope.errors ?? []).some((error) => error.code === DAILY_ALLOCATION_CODE);
  } catch {
    return false;
  }
}

function errorMessages(text: string): string {
  try {
    const envelope = JSON.parse(text) as Envelope;
    const messages = (envelope.errors ?? []).map((error) => error.message ?? '').filter(Boolean);
    if (messages.length > 0) return messages.join('; ');
  } catch {
    // Not JSON: fall through to the raw text.
  }
  return text.slice(0, 200);
}
