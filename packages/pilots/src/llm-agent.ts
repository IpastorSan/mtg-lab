/**
 * The LLM pilot: one structured-output call per decision.
 *
 * It is a {@link PlayerAgent} and nothing more — it answers one question at a
 * time and cannot touch the game — but three things inside it are what make an
 * LLM playable at benchmark scale rather than merely possible.
 *
 * **The answer is legal by construction.** The zod schema handed to
 * `messages.parse` is built from *this* request's ids (`src/choice.ts`), so the
 * grammar that generates the reply cannot produce an id the engine did not
 * offer. What the enum cannot express — pairing blockers with attackers —
 * is validated before it is sent, and a bad one costs one retry, not a game.
 *
 * **The prompt is cache-shaped.** The system prompt is one block with a cache
 * breakpoint on it, byte-identical for the life of the process, and it is
 * deliberately long enough to clear Haiku 4.5's 4096-token caching floor. The
 * conversation after it is the last {@link LlmAgentOptions.maxHistory} decisions
 * compressed to a summary line and an answer, then the current board in full.
 * Those pairs *do* shift as the window slides, which costs the message half of
 * the cache; the system prompt, which is the overwhelming majority of a
 * mid-game prompt, keeps hitting.
 *
 * **It cannot hang the benchmark.** mage-bench's recovery constants, which came
 * from thousands of real games: 120 seconds is a timeout, three timeouts in a
 * row is a seat that has stopped working, and twenty turns of passing is a pilot
 * that has lost the thread. Each has an answer here, and each is logged rather
 * than hidden, because a benchmark that silently auto-passes is measuring the
 * autopilot.
 *
 * The one failure it refuses to paper over is a permanent API error — a bad key,
 * a model that does not exist, no credit. Those cannot improve by retrying and
 * every remaining decision of every remaining game would fail the same way, so
 * they come out as {@link PilotApiError} for the orchestrator to abort on.
 */
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';

import type { Decision, DecisionRequest, PlayerView } from '@mtg-lab/engine-client';

import { type AgentContext, type PlayerAgent, autoPass } from './agent.js';
import { IllegalAnswerError, choiceSchema } from './choice.js';
import type {
  DecisionSink,
  PilotDecisionEntry,
  PilotRecovery,
  PilotResponse,
} from './decision-log.js';
import {
  DEFAULT_PILOT_MODEL,
  NO_USAGE,
  type PilotModel,
  type TokenUsage,
  addUsage,
  costUsd,
  isOpenRouterModel,
  usageOf,
} from './pricing.js';
import { OpenRouterError, openRouterFromEnv, openRouterPilotClient } from './openrouter.js';
import { pilotPrompt } from './prompt.js';
import { renderDecision, renderSummary } from './render.js';

/** How long one decision may take before the pilot gives up on it. */
export const DECISION_TIMEOUT_MS = 120_000;

/** How many timeouts in a row mean the seat has stopped working. */
export const MAX_CONSECUTIVE_TIMEOUTS = 3;

/** How many turns of doing nothing mean the pilot has lost the thread. */
export const MAX_TURNS_WITHOUT_PROGRESS = 20;

/** How many decisions of context the model is given. */
export const DEFAULT_MAX_HISTORY = 12;

/** Room for the structured answer; the schema itself caps the prose. */
const MAX_TOKENS = 2048;

/** The HTTP statuses that will never get better by trying again. */
export const PERMANENT_STATUSES: ReadonlySet<number> = new Set([401, 402, 403, 404]);

/** How the pilot is set up. */
export interface LlmAgentOptions {
  /** Which model flies it; Haiku by default, because a benchmark is thousands of calls. */
  readonly model?: PilotModel;
  /** How many past decisions the model is shown; {@link DEFAULT_MAX_HISTORY} by default. */
  readonly maxHistory?: number;
  /**
   * The Anthropic client, or a stub. A real one is built from the environment by
   * default: OpenRouter's (`OPENROUTER_API_KEY`) for an `openrouter/…` model.
   */
  readonly client?: PilotClient;
  /** What to call this seat in a log or a result file. */
  readonly name?: string;
  /** How long one decision may take; {@link DECISION_TIMEOUT_MS} by default. */
  readonly timeoutMs?: number;
  /** Where the decision log goes as well as {@link LlmAgent.log}; nowhere by default. */
  readonly sink?: DecisionSink;
  /** Where the clock comes from; `performance.now` by default, overridden in tests. */
  readonly now?: () => number;
}

/**
 * The one method this pilot calls on an Anthropic client.
 *
 * Narrow on purpose: it is the seam a test injects a stub through, and a stub
 * that had to implement the whole SDK would not get written. A real
 * `new Anthropic()` satisfies it.
 */
export interface PilotClient {
  readonly messages: {
    parse(
      params: Anthropic.MessageCreateParamsNonStreaming,
      options?: Anthropic.RequestOptions,
    ): Promise<PilotReply>;
  };
}

/** What the pilot reads off a reply. */
export interface PilotReply {
  /** The structured answer, or `null` when it did not satisfy the schema. */
  readonly parsed_output?: unknown;
  /** What the call spent. */
  readonly usage: {
    readonly input_tokens?: number | null;
    readonly output_tokens?: number | null;
    readonly cache_read_input_tokens?: number | null;
    readonly cache_creation_input_tokens?: number | null;
  };
}

/** An API failure no retry can fix; the orchestrator should abandon the run. */
export class PilotApiError extends Error {
  /** The HTTP status that came back. */
  readonly status: number;

  constructor(status: number, message: string, api = 'the Claude API') {
    super(`${api} refused the request with ${String(status)}: ${message}`);
    this.name = 'PilotApiError';
    this.status = status;
  }
}

/** A seat that gave up, and why. */
export interface PilotConcession {
  /** Always `pilot_error`: the pilot failed, the game was not lost on the board. */
  readonly reason: 'pilot_error';
  /** What went wrong, for the result file. */
  readonly detail: string;
  /** Which decision of this game it happened on. */
  readonly atDecision: number;
}

/** What a game cost this pilot. */
export interface PilotSpend {
  /** Every token, by how it was billed. */
  readonly usage: TokenUsage;
  /** What they cost, in dollars. */
  readonly costUsd: number;
  /** How many calls were billed for, retries counted separately. */
  readonly calls: number;
}

/** Thrown inside the pilot when a call runs past its deadline. */
class PilotTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`the model did not answer within ${String(timeoutMs)}ms`);
    this.name = 'PilotTimeoutError';
  }
}

/** A pilot that asks Claude what to do. */
export class LlmAgent implements PlayerAgent {
  readonly name: string;
  readonly #model: PilotModel;
  readonly #maxHistory: number;
  readonly #timeoutMs: number;
  readonly #client: PilotClient;
  readonly #sink: DecisionSink | undefined;
  readonly #log: PilotDecisionEntry[] = [];
  readonly #clock: () => number;

  #history: Anthropic.MessageParam[] = [];
  #gameId: string | undefined;
  #consecutiveTimeouts = 0;
  #lastProgressTurn = 0;
  #decisions = 0;
  #asked = 0;
  #usage: TokenUsage = NO_USAGE;
  #concession: PilotConcession | undefined;

  constructor(options: LlmAgentOptions = {}) {
    this.#model = options.model ?? DEFAULT_PILOT_MODEL;
    this.#maxHistory = options.maxHistory ?? DEFAULT_MAX_HISTORY;
    this.#timeoutMs = options.timeoutMs ?? DECISION_TIMEOUT_MS;
    this.#client =
      options.client ??
      (isOpenRouterModel(this.#model)
        ? openRouterPilotClient(openRouterFromEnv())
        : new Anthropic());
    this.#sink = options.sink;
    this.#clock = options.now ?? ((): number => performance.now());
    this.name = options.name ?? `llm(${this.#model})`;
  }

  /** Every decision this pilot has made, in order. */
  get log(): readonly PilotDecisionEntry[] {
    return this.#log;
  }

  /**
   * Why this seat gave up, if it did.
   *
   * The engine has no concede — a game ends on the board or not at all — so a
   * pilot that has failed three times in a row keeps auto-passing to the end and
   * says so here instead. The arena reads it and records the game as lost to
   * `pilot_error` rather than to the opponent's deck, which is the distinction
   * the whole benchmark rests on.
   */
  get concession(): PilotConcession | undefined {
    return this.#concession;
  }

  /** What this pilot has spent so far. */
  get spend(): PilotSpend {
    return {
      usage: this.#usage,
      costUsd: costUsd(this.#model, this.#usage),
      calls: this.#asked,
    };
  }

  async decide(request: DecisionRequest, view: PlayerView, ctx: AgentContext): Promise<Decision> {
    if (ctx.gameId !== this.#gameId) this.#newGame(ctx.gameId, view.turn.number);
    // A conceded seat will not be shown a board again, and the board is the most
    // expensive thing this method builds — and the biggest string in the log.
    const render = this.#concession === undefined ? renderDecision(view, request, ctx.render) : '';
    const started = this.#clock();

    const answer = await this.#answer(request, view, render, view.turn.number);
    const decision = answer.decision;
    if (advances(request, decision)) this.#lastProgressTurn = view.turn.number;
    this.#decisions += 1;

    this.#record({
      gameId: ctx.gameId,
      player: request.player,
      turn: view.turn.number,
      requestKind: request.kind,
      render,
      response: answer.response,
      model: this.#model,
      promptVersion: pilotPrompt().version,
      usage: answer.usage,
      costUsd: costUsd(this.#model, answer.usage),
      latencyMs: this.#clock() - started,
      auto: answer.response.recovery !== undefined || answer.response.attempts === 0,
    });
    return decision;
  }

  /** Forget everything: a new game is a new conversation. */
  #newGame(gameId: string, turn: number): void {
    this.#gameId = gameId;
    this.#history = [];
    this.#consecutiveTimeouts = 0;
    this.#lastProgressTurn = turn;
    this.#decisions = 0;
    this.#concession = undefined;
  }

  /** One decision, recovery rules and all. */
  async #answer(
    request: DecisionRequest,
    view: PlayerView,
    render: string,
    turn: number,
  ): Promise<PilotAnswer> {
    if (this.#concession !== undefined) return recovered(request, 'conceded');

    // A question with nothing to choose from has one answer, and paying a
    // network round trip to be told so is the cost this whole package exists to
    // avoid. `autoAnswer` covers most of these when an autopilot is in front —
    // a `payMana` with no plan and `orderTriggers` with an empty list are two it does not —
    // and a bare pilot has no autopilot in front of it at all, so this is the
    // floor rather than a patch over that gap.
    const schema = choiceSchema(request);
    if (schema === undefined) {
      return { decision: autoPass(request), response: { attempts: 0 }, usage: NO_USAGE };
    }

    if (turn - this.#lastProgressTurn >= MAX_TURNS_WITHOUT_PROGRESS) {
      // Auto-pass once and start the conversation over. A pilot that has passed
      // for twenty turns is usually one whose context has drifted, and the
      // cheapest fix is to stop showing it the drift. The count restarts from
      // here, so the next twenty turns get asked normally.
      this.#history = [];
      this.#lastProgressTurn = turn;
      return recovered(request, 'stall');
    }

    // Built once: `zodOutputFormat` converts the schema to JSON Schema eagerly,
    // and the retry asks the same question with the same grammar.
    const format = zodOutputFormat(schema.schema);
    let usage = NO_USAGE;
    let correction: string | undefined;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      let reply: PilotReply;
      try {
        reply = await this.#ask(render, correction, format);
      } catch (error) {
        return this.#failed(request, error, usage, attempt);
      }
      usage = addUsage(usage, usageOf(reply.usage));
      this.#usage = addUsage(this.#usage, usageOf(reply.usage));
      this.#asked += 1;
      this.#consecutiveTimeouts = 0;

      const output = reply.parsed_output;
      try {
        const decision = schema.read(output);
        this.#remember(view, request, output);
        return { decision, response: { output, attempts: attempt }, usage };
      } catch (error) {
        if (!(error instanceof IllegalAnswerError)) throw error;
        correction = error.message;
      }
    }

    // Two tries and still not a legal answer. Take the safe line rather than
    // sending the engine something it will refuse.
    return {
      decision: autoPass(request),
      response: { recovery: 'invalid', error: correction, attempts: 2 },
      usage,
    };
  }

  /** One call to the model, with a deadline of its own. */
  async #ask(
    render: string,
    correction: string | undefined,
    format: ReturnType<typeof zodOutputFormat>,
  ): Promise<PilotReply> {
    const prompt = pilotPrompt();
    const user =
      correction === undefined ? render : `${render}\n\n${CORRECTION_HEADER}${correction}`;
    const params: Anthropic.MessageCreateParamsNonStreaming = {
      model: this.#model,
      max_tokens: MAX_TOKENS,
      // One block, one breakpoint, never rebuilt: this is the whole cached
      // prefix, and anything that varies has to live after it.
      system: [{ type: 'text', text: prompt.text, cache_control: { type: 'ephemeral' } }],
      messages: [...this.#history, { role: 'user', content: user }],
      output_config: { format },
    };

    // The deadline is wall-clock across the SDK's own retries, which is why it
    // is a race here rather than the SDK's per-attempt `timeout`: two retried
    // 500s inside one 120-second budget must still cost 120 seconds, not 360.
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PilotTimeoutError(this.#timeoutMs));
      }, this.#timeoutMs);
    });
    const call = this.#client.messages.parse(params, { signal: controller.signal });
    // The loser of the race still settles, and an unhandled rejection would take
    // the process down long after the game moved on.
    call.catch(() => undefined);
    try {
      return await Promise.race([call, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A call that threw: a timeout, something transient, or the end of the run. */
  #failed(
    request: DecisionRequest,
    error: unknown,
    usage: TokenUsage,
    attempts: number,
  ): PilotAnswer {
    const status = statusOf(error);
    if (status !== undefined && PERMANENT_STATUSES.has(status)) {
      throw new PilotApiError(
        status,
        error instanceof Error ? error.message : String(error),
        error instanceof OpenRouterError ? 'OpenRouter' : undefined,
      );
    }

    // A timeout and a transient failure are the same event from the game's point
    // of view: the model did not answer, and the seat has to say something.
    this.#consecutiveTimeouts += 1;
    this.#history = [];
    const detail = error instanceof Error ? error.message : String(error);
    if (this.#consecutiveTimeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
      this.#concession ??= {
        reason: 'pilot_error',
        detail: `${String(this.#consecutiveTimeouts)} failed calls in a row: ${detail}`,
        atDecision: this.#decisions,
      };
      return {
        decision: autoPass(request),
        response: { recovery: 'conceded', error: detail, attempts },
        usage,
      };
    }
    return {
      decision: autoPass(request),
      response: { recovery: 'timeout', error: detail, attempts },
      usage,
    };
  }

  /** Add this decision to the conversation, compressed, and drop what fell out of the window. */
  #remember(view: PlayerView, request: DecisionRequest, output: unknown): void {
    this.#history.push(
      { role: 'user', content: renderSummary(view, request) },
      { role: 'assistant', content: flatten(output) },
    );
    const keep = this.#maxHistory * 2;
    if (this.#history.length > keep) this.#history = this.#history.slice(-keep);
  }

  /** Log a decision, in memory and wherever else the caller asked for. */
  #record(entry: PilotDecisionEntry): void {
    this.#log.push(entry);
    this.#sink?.write(entry);
  }
}

/** What one decision produced. */
interface PilotAnswer {
  /** What to send the engine. */
  readonly decision: Decision;
  /** What to write down about it. */
  readonly response: PilotResponse;
  /** What it spent getting there. */
  readonly usage: TokenUsage;
}

/**
 * The HTTP status an error came back with, if it came from the API at all.
 *
 * `APIError` is generic over its own status, so the unparameterised class the
 * `instanceof` narrows to says `any` — which is exactly the type that must not
 * reach a `Set<number>` unchecked.
 */
function statusOf(error: unknown): number | undefined {
  if (error instanceof OpenRouterError) return error.status;
  if (!(error instanceof Anthropic.APIError)) return undefined;
  const status: unknown = error.status;
  return typeof status === 'number' ? status : undefined;
}

/** How a correction is introduced, so the model can see it is one. */
const CORRECTION_HEADER = 'Your last answer was refused: ';

/** A decision the pilot made without the model. */
function recovered(request: DecisionRequest, recovery: PilotRecovery): PilotAnswer {
  return { decision: autoPass(request), response: { recovery, attempts: 0 }, usage: NO_USAGE };
}

/**
 * Whether a decision moved the game on.
 *
 * Only priority can be spent on nothing: every other question is asked because
 * something is already happening, and answering it at all is progress. So a
 * stall is a seat that has done nothing but pass priority for twenty turns.
 */
function advances(request: DecisionRequest, decision: Decision): boolean {
  if (request.kind !== 'priority' || decision.kind !== 'priority') return true;
  const taken = request.options.find((option) => option.id === decision.option);
  return taken !== undefined && taken.kind !== 'pass';
}

/**
 * The answer, in the flat `field=value` form the prompt asks for.
 *
 * The model is shown its own past answers in the shape it writes them, not as
 * the JSON the transport happened to carry them in.
 */
function flatten(output: unknown): string {
  if (typeof output !== 'object' || output === null) return String(output);
  return Object.entries(output)
    .map(([field, value]) => `${field}=${Array.isArray(value) ? value.join(',') : String(value)}`)
    .join('\n');
}
