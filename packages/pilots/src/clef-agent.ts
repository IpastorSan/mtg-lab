/**
 * The decision-model pilot: Cloudflare's Clef classifier answers every question.
 *
 * Clef reads one text and returns typed probabilities for up to 64 questions
 * about it — a `choice` between named options, or a `noul` yes/no — and
 * generates nothing. That is the whole reason to fly it: ~0.3 s and a fraction
 * of a cent per decision, and an answer that is a distribution rather than
 * prose. The request shape (state + typed questions) is Jev's too, so a Jev
 * backend is another {@link Classifier} behind the same pilot.
 *
 * **Every answer is legal by construction.** The questions are built from the
 * request's own legal options, and every way of reading the answers back can
 * only produce something the request offered: a `choice` is one of the ids it
 * was given, a top-k by probability is k of them, a yes/no per creature can
 * only name creatures that were candidates. Where the protocol has a rule the
 * ids alone do not carry — menace's `minBlockers`, trample's lethal-first
 * division — the assembly obeys it rather than checking it afterwards. So
 * there is no retry here: there is nothing for one to fix.
 *
 * How each request becomes questions, in one place:
 *
 * | request              | questions                                             | answer                          |
 * | -------------------- | ----------------------------------------------------- | ------------------------------- |
 * | priority, mulligan   | one `choice` over the options                         | argmax                          |
 * | declareAttackers     | a `noul` per candidate (+ `choice` of defender if >1) | yes ≥ 0.5 attacks               |
 * | declareBlockers      | a `noul` per blocker, a `choice` of attacker per one  | under-crewed menace blocks drop |
 * |                      | that may block several                                |                                 |
 * | assignCombatDamage   | `choice` of blocker order, `noul` trample over        | lethal in order, rest after     |
 * | targets/modes/cards  | `choice` when the count is fixed, else a `noul` each  | top-k, or yes clamped to bounds |
 * | bottomCards          | one `choice`                                          | top `count` by probability      |
 * | chooseX              | one `choice` over the values (≤ 21 of them)           | argmax                          |
 * | payAdditional        | a `noul` per optional cost                            | the yeses                       |
 * | payMana              | none: `payable` is the engine's plan                  | `payable`                       |
 * | arrangeCards         | a `noul` per card (scry/surveil), `choice` for order  | yeses on top, by probability    |
 * | yesNo                | one `noul`                                            | yes ≥ 0.5                       |
 * | orderTriggers        | one `choice`                                          | ranked by probability           |
 *
 * Argmax by default; with {@link ClefAgentOptions.sampleSeed} every pick is
 * drawn from its probabilities instead, for diversity across games.
 *
 * **It cannot hang the benchmark.** A call that fails or runs past
 * {@link CLEF_TIMEOUT_MS} is answered by {@link autoPass} and logged with its
 * recovery reason, and three in a row concede the seat as `pilot_error` — the
 * LLM pilot's rules, minus the stall rule, which exists for a conversation that
 * drifts and Clef holds none. A permanent refusal (a bad token, no such model)
 * comes out as {@link PilotApiError} so the orchestrator stops the run.
 */
import type { Decision, DecisionRequest, PlayerView } from '@mtg-lab/engine-client';
import {
  type Answer,
  type Classification,
  type Classifier,
  DEFAULT_CLEF_MODEL,
  type Question,
  clefFromEnv,
} from '@mtg-lab/cards/clef';

import { type AgentContext, type PlayerAgent, autoPass, seededRandom } from './agent.js';
import type { DecisionSink, PilotDecisionEntry, PilotResponse } from './decision-log.js';
import { PilotApiError, type PilotConcession, type PilotSpend } from './llm-agent.js';
import { NO_USAGE, type TokenUsage } from './pricing.js';
import { renderContext, renderDecision } from './render.js';

/** How long one decision may take; Clef answers in well under a second. */
export const CLEF_TIMEOUT_MS = 30_000;

/** How many failed calls in a row mean the seat has stopped working. */
const MAX_CONSECUTIVE_FAILURES = 3;

/** Clef's own ceiling on questions per call. */
const MAX_QUESTIONS = 64;

/** The most values a `chooseX` question offers; a wider range is sampled evenly. */
const MAX_X_VALUES = 21;

/** The statuses no retry will fix. */
const PERMANENT_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404]);

/**
 * Which revision of the questions below a log line was asked with, logged as
 * its `promptVersion`. Bump it when a question's wording changes.
 */
export const CLEF_QUESTIONS_VERSION = 'clef-questions-1';

/** What the classifier reads before the board: who "you" are and what you want. */
const FRAME =
  'You are an expert Magic: The Gathering player and you want to win this game. ' +
  'The text below is the game as your seat sees it; "you" are the player being asked.';

/** How the pilot is set up. */
export interface ClefAgentOptions {
  /** Who answers; Clef from `CLOUDFLARE_ACCOUNT_ID` / `CLOUDFLARE_API_TOKEN` by default. */
  readonly classifier?: Classifier;
  /** Which model the classifier runs, for the log; `clef-flash` by default. */
  readonly model?: string;
  /** What to call this seat in a log or a result file. */
  readonly name?: string;
  /** Draw every pick from its probabilities, on this seed; argmax when absent. */
  readonly sampleSeed?: number;
  /** How long one decision may take; {@link CLEF_TIMEOUT_MS} by default. */
  readonly timeoutMs?: number;
  /** Where the decision log goes as well as {@link ClefAgent.log}. */
  readonly sink?: DecisionSink;
  /** Where the clock comes from; `performance.now` by default. */
  readonly now?: () => number;
}

/** A pilot that asks Clef what to do. */
export class ClefAgent implements PlayerAgent {
  readonly name: string;
  readonly #classifier: Classifier;
  readonly #model: string;
  readonly #pick: Picker;
  readonly #timeoutMs: number;
  readonly #sink: DecisionSink | undefined;
  readonly #clock: () => number;
  readonly #log: PilotDecisionEntry[] = [];

  #gameId: string | undefined;
  #decisions = 0;
  #consecutiveFailures = 0;
  #concession: PilotConcession | undefined;
  #inputTokens = 0;
  #costUsd = 0;
  #calls = 0;

  /**
   * @throws when no classifier is given and the Clef credentials are not in the
   * environment or the repo's `.env` — before a single game is set up.
   */
  constructor(options: ClefAgentOptions = {}) {
    this.#classifier = options.classifier ?? clefFromEnv();
    this.#model = options.model ?? DEFAULT_CLEF_MODEL;
    this.#pick = picker(
      options.sampleSeed === undefined ? undefined : seededRandom(options.sampleSeed),
    );
    this.#timeoutMs = options.timeoutMs ?? CLEF_TIMEOUT_MS;
    this.#sink = options.sink;
    this.#clock = options.now ?? ((): number => performance.now());
    this.name = options.name ?? 'clef';
  }

  /** Every decision this pilot has made, in order. */
  get log(): readonly PilotDecisionEntry[] {
    return this.#log;
  }

  /** Why this seat gave up, if it did; see `LlmAgent.concession`. */
  get concession(): PilotConcession | undefined {
    return this.#concession;
  }

  /** What this pilot has spent so far. */
  get spend(): PilotSpend {
    return {
      usage: { ...NO_USAGE, input: this.#inputTokens },
      costUsd: this.#costUsd,
      calls: this.#calls,
    };
  }

  async decide(request: DecisionRequest, view: PlayerView, ctx: AgentContext): Promise<Decision> {
    if (ctx.gameId !== this.#gameId) this.#newGame(ctx.gameId);
    const started = this.#clock();
    const answer =
      this.#concession === undefined
        ? await this.#answer(request, view, ctx)
        : unasked(autoPass(request), { recovery: 'conceded', attempts: 0 });
    this.#decisions += 1;

    this.#record({
      gameId: ctx.gameId,
      player: request.player,
      turn: view.turn.number,
      requestKind: request.kind,
      render: answer.state,
      response: answer.response,
      model: this.#model,
      promptVersion: CLEF_QUESTIONS_VERSION,
      usage: answer.usage,
      costUsd: answer.costUsd,
      latencyMs: this.#clock() - started,
      auto: answer.response.recovery !== undefined || answer.response.attempts === 0,
    });
    return answer.decision;
  }

  /** One decision: asked, answered without asking, or recovered from. */
  async #answer(
    request: DecisionRequest,
    view: PlayerView,
    ctx: AgentContext,
  ): Promise<ClefAnswer> {
    let plan: ClefPlan;
    try {
      plan = planFor(request);
    } catch (error) {
      return unasked(autoPass(request), invalid(error, 0));
    }
    if ('decision' in plan) return unasked(plan.decision, { attempts: 0 });

    // A fresh render memory every time: Clef remembers nothing between calls,
    // so every card on the board is explained on every call — cheap at Clef's
    // prices, and the only way it can know what a card does.
    const render = renderDecision(
      view,
      request,
      renderContext((key) => ctx.render.oracle(key)),
    );
    const state = `${FRAME}\n\n${render}`;
    let result: Classification;
    try {
      result = await this.#ask(state, plan.questions);
    } catch (error) {
      return { ...unasked(autoPass(request), this.#failed(error)), state };
    }
    this.#inputTokens += result.usage.inputTokens;
    this.#costUsd += result.costUsd;
    this.#calls += 1;
    this.#consecutiveFailures = 0;

    const output = { questions: plan.questions, answers: result.answers };
    const spent = {
      state,
      usage: { ...NO_USAGE, input: result.usage.inputTokens },
      costUsd: result.costUsd,
    };
    try {
      const decision = plan.read(result.answers, this.#pick);
      return { ...spent, decision, response: { output, attempts: 1 } };
    } catch (error) {
      // An answer missing a question it was asked: the call was paid for, and
      // the seat still has to say something legal.
      return { ...spent, decision: autoPass(request), response: { output, ...invalid(error, 1) } };
    }
  }

  #newGame(gameId: string): void {
    this.#gameId = gameId;
    this.#decisions = 0;
    this.#consecutiveFailures = 0;
    this.#concession = undefined;
  }

  /** One call, with a deadline of its own. */
  async #ask(
    state: string,
    questions: Readonly<Record<string, Question>>,
  ): Promise<Classification> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`Clef did not answer within ${String(this.#timeoutMs)}ms`));
      }, this.#timeoutMs);
    });
    const call = this.#classifier.classify(state, questions);
    // The loser of the race still settles; an unhandled rejection would take
    // the process down long after the game moved on.
    call.catch(() => undefined);
    try {
      return await Promise.race([call, deadline]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** A call that failed: transient, permanent, or the third in a row. */
  #failed(error: unknown): PilotResponse {
    const detail = error instanceof Error ? error.message : String(error);
    const status = clefStatus(detail);
    if (status !== undefined && PERMANENT_STATUSES.has(status)) {
      throw new PilotApiError(status, detail, 'Clef');
    }
    this.#consecutiveFailures += 1;
    if (this.#consecutiveFailures < MAX_CONSECUTIVE_FAILURES) {
      return { recovery: 'timeout', error: detail, attempts: 1 };
    }
    this.#concession ??= {
      reason: 'pilot_error',
      detail: `${String(this.#consecutiveFailures)} failed calls in a row: ${detail}`,
      atDecision: this.#decisions,
    };
    return { recovery: 'conceded', error: detail, attempts: 1 };
  }

  #record(entry: PilotDecisionEntry): void {
    this.#log.push(entry);
    this.#sink?.write(entry);
  }
}

/** What one decision came to, and what to write down about it. */
interface ClefAnswer {
  readonly decision: Decision;
  readonly response: PilotResponse;
  /** What Clef was shown; empty when it was not asked. */
  readonly state: string;
  readonly usage: TokenUsage;
  readonly costUsd: number;
}

/** A decision that cost nothing. */
function unasked(decision: Decision, response: PilotResponse): ClefAnswer {
  return { decision, response, state: '', usage: NO_USAGE, costUsd: 0 };
}

/** The questions could not be asked, or their answers not read. */
function invalid(error: unknown, attempts: number): PilotResponse {
  return {
    recovery: 'invalid',
    error: error instanceof Error ? error.message : String(error),
    attempts,
  };
}

/** The HTTP status in a `ClefClient` error (`Clef -> 401 …`), if it carries one. */
function clefStatus(message: string): number | undefined {
  const match = /^Clef -> (\d{3})\b/.exec(message);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** Answers, by question id. */
type Answers = Readonly<Record<string, Answer>>;

/**
 * What to ask about one request and how to read the answers back — or, when
 * the request leaves nothing to ask, the answer itself.
 */
export type ClefPlan =
  | { readonly decision: Decision }
  | {
      readonly questions: Readonly<Record<string, Question>>;
      read(answers: Answers, pick: Picker): Decision;
    };

/** How a probability becomes a pick: argmax, or a draw. */
export interface Picker {
  /** Whether a yes/no with this probability of yes is a yes. */
  yes(probability: number): boolean;
  /** The ids, best first: by probability, or drawn without replacement. */
  rank(ids: readonly string[], probabilities: Readonly<Record<string, number>>): string[];
}

/** Argmax when `random` is absent, sampling when it is given. */
export function picker(random?: () => number): Picker {
  if (random === undefined) {
    return {
      yes: (probability) => probability >= 0.5,
      // Stable on ties, so equal probabilities keep the request's order.
      rank: (ids, probabilities) =>
        [...ids].sort((left, right) => (probabilities[right] ?? 0) - (probabilities[left] ?? 0)),
    };
  }
  return {
    yes: (probability) => random() < probability,
    rank(ids, probabilities) {
      const left = [...ids];
      const ranked: string[] = [];
      while (left.length > 0) {
        const weights = left.map((id) => Math.max(probabilities[id] ?? 0, 1e-9));
        let at = random() * weights.reduce((sum, weight) => sum + weight, 0);
        let index = weights.findIndex((weight) => (at -= weight) < 0);
        if (index === -1) index = left.length - 1;
        ranked.push(...left.splice(index, 1));
      }
      return ranked;
    },
  };
}

/**
 * The questions for one request, and how their answers become a decision.
 *
 * Exhaustive over {@link DecisionRequest}, like `RandomAgent`: a kind added to
 * the protocol has to be answered here before this compiles.
 */
export function planFor(request: DecisionRequest): ClefPlan {
  switch (request.kind) {
    case 'priority':
      return oneOf(
        request.options.map((it) => ({
          id: it.id,
          text: it.kind === 'pass' ? 'Pass priority and do nothing now' : withCost(it),
        })),
        'What do you do now?',
        (id) => ({ kind: 'priority', option: id }),
      );

    case 'mulligan':
      return oneOf(
        request.options.map((it) => ({
          id: it.id,
          text:
            it.id === 'mulligan' && request.downTo != null
              ? `Mulligan: shuffle this hand away and keep ${String(request.downTo)} cards`
              : it.text,
        })),
        'Do you keep this opening hand?',
        (id) => ({ kind: 'mulligan', option: id }),
      );

    case 'bottomCards':
      return someOf(
        request.choices,
        { min: request.count, max: request.count },
        'Which card from your hand is the best one to put on the bottom of your library?',
        (it) => `Put ${it} on the bottom of your library?`,
        (ids) => ({ kind: 'bottomCards', ids }),
      );

    case 'chooseTargets':
      return someOf(
        request.legal,
        request,
        'Which is the best choice of target for this?',
        (it) => `Should you choose ${it} as a target?`,
        (ids) => ({ kind: 'chooseTargets', ids }),
      );

    case 'chooseMode':
      return someOf(
        request.options,
        request,
        'Which mode is the best one to choose?',
        (it) => `Should you choose the mode "${it}"?`,
        (ids) => ({ kind: 'chooseMode', ids }),
      );

    case 'chooseCards':
      return someOf(
        request.choices,
        request,
        `Which card is the best one to choose to ${request.purpose}?`,
        (it) => `Should you choose ${it} to ${request.purpose}?`,
        (ids) => ({ kind: 'chooseCards', ids }),
      );

    case 'chooseX': {
      const values = xValues(request.min, request.max);
      return oneOf(
        values.map((value) => ({ id: String(value), text: `X = ${String(value)}` })),
        'What value should X be?',
        (id) => ({ kind: 'chooseX', value: Number(id) }),
      );
    }

    case 'payAdditional':
      return someOf(
        request.options,
        { min: 0, max: request.options.length },
        'Which optional additional cost is the best one to pay?',
        (it) => `Should you pay the optional additional cost ${it}?`,
        (ids) => ({ kind: 'payAdditional', ids }),
      );

    case 'payMana':
      // `payable` is the engine's own solver over these same abilities, and it
      // is the one plan the request carries — there is no second one to choose
      // between. With no plan at all, offering every ability is the one answer
      // that could still cover the cost.
      return {
        decision: {
          kind: 'payMana',
          ids: request.payable.length > 0 ? [...request.payable] : ids(request.options),
        },
      };

    case 'arrangeCards':
      return arrange(request);

    case 'yesNo':
      return {
        questions: { yes: { type: 'noul', instructions: request.question } },
        read: (answers, pick) => ({ kind: 'yesNo', yes: pick.yes(noul(answers, 'yes')) }),
      };

    case 'orderTriggers': {
      if (request.triggers.length <= 1) {
        return { decision: { kind: 'orderTriggers', ids: ids(request.triggers) } };
      }
      const all = ids(request.triggers);
      return {
        questions: {
          first: choice(
            'Which of your triggers should go on the stack first? The first one resolves last.',
            request.triggers,
          ),
        },
        read: (answers, pick) => ({
          kind: 'orderTriggers',
          ids: ranked(answers, 'first', all, pick),
        }),
      };
    }

    case 'declareAttackers':
      return attack(request);

    case 'declareBlockers':
      return block(request);

    case 'assignCombatDamage':
      return assignDamage(request);
  }
}

/** One option out of several; one option is not a question. */
function oneOf(
  options: readonly Choice[],
  instructions: string,
  decide: (id: string) => Decision,
): ClefPlan {
  const only = options.length === 1 ? options[0] : undefined;
  if (only !== undefined) return { decision: decide(only.id) };
  const all = ids(options);
  return {
    questions: { pick: choice(instructions, options) },
    read: (answers, pick) => decide(first(ranked(answers, 'pick', all, pick))),
  };
}

/**
 * Between `min` and `max` of the choices.
 *
 * A fixed count is one `choice`, read as its top `min` by probability. A free
 * count is one yes/no per choice, and the yeses are then clamped into the
 * bounds by probability: too few are topped up with the likeliest noes, too
 * many lose the least likely yeses. Past {@link MAX_QUESTIONS} choices the
 * yes/noes would not fit in one call, and the fixed-count reading takes the
 * least it may.
 */
function someOf(
  choices: readonly Choice[],
  bounds: { readonly min: number; readonly max: number },
  pickInstructions: string,
  yesInstructions: (text: string) => string,
  decide: (chosen: string[]) => Decision,
): ClefPlan {
  const all = ids(choices);
  const max = Math.min(bounds.max, all.length);
  const min = Math.min(bounds.min, max);
  if (max === 0) return { decision: decide([]) };
  if (min === all.length) return { decision: decide(all) };

  if (min === max || all.length > MAX_QUESTIONS) {
    return {
      questions: { pick: choice(pickInstructions, choices) },
      read: (answers, pick) => decide(ranked(answers, 'pick', all, pick).slice(0, min)),
    };
  }
  return {
    questions: yesNoEach(choices, yesInstructions),
    read(answers, pick) {
      const p = probabilitiesOf(answers, all);
      const byLikelihood = picker().rank(all, p);
      const yes = byLikelihood.filter((id) => pick.yes(p[id] ?? 0));
      const no = byLikelihood.filter((id) => !yes.includes(id));
      return decide([...yes, ...no].slice(0, Math.max(min, Math.min(yes.length, max))));
    },
  };
}

/** Scry and surveil: a yes/no per card to keep it on top; an order: a ranking. */
function arrange(request: Extract<DecisionRequest, { kind: 'arrangeCards' }>): ClefPlan {
  const all = ids(request.cards);
  if (all.length <= 1) return { decision: { kind: 'arrangeCards', top: all, rest: [] } };

  if (request.purpose === 'order' || all.length > MAX_QUESTIONS) {
    return {
      questions: {
        first: choice('Which of these cards do you want on top of your library?', request.cards),
      },
      read: (answers, pick) => ({
        kind: 'arrangeCards',
        top: ranked(answers, 'first', all, pick),
        rest: [],
      }),
    };
  }
  const elsewhere = request.purpose === 'surveil' ? 'into your graveyard' : 'on the bottom';
  return {
    questions: yesNoEach(
      request.cards,
      (it) => `Keep ${it} on top of your library? No puts it ${elsewhere}.`,
    ),
    read(answers, pick) {
      const p = probabilitiesOf(answers, all);
      const top = picker()
        .rank(all, p)
        .filter((id) => pick.yes(p[id] ?? 0));
      return { kind: 'arrangeCards', top, rest: all.filter((id) => !top.includes(id)) };
    },
  };
}

/** A yes/no per candidate, a defender choice where there is more than one. */
function attack(request: Extract<DecisionRequest, { kind: 'declareAttackers' }>): ClefPlan {
  if (request.candidates.length === 0)
    return { decision: { kind: 'declareAttackers', attackers: [] } };
  const questions: Record<string, Question> = {};
  request.candidates.forEach((candidate, index) => {
    if (candidate.defenders.length === 0) return;
    if (candidate.mustAttack !== true) {
      questions[`attack${String(index)}`] = {
        type: 'noul',
        instructions: `Should ${candidate.attacker.text} attack this turn?`,
      };
    }
    if (candidate.defenders.length > 1) {
      questions[`defender${String(index)}`] = choice(
        `If ${candidate.attacker.text} attacks, whom should it attack?`,
        candidate.defenders,
      );
    }
  });
  if (Object.keys(questions).length === 0) {
    return {
      decision: { kind: 'declareAttackers', attackers: chosenAttackers(request, {}, picker()) },
    };
  }
  return {
    questions: capped(questions),
    read: (answers, pick) => ({
      kind: 'declareAttackers',
      attackers: chosenAttackers(request, answers, pick),
    }),
  };
}

function chosenAttackers(
  request: Extract<DecisionRequest, { kind: 'declareAttackers' }>,
  answers: Answers,
  pick: Picker,
): { attacker: string; defender: string }[] {
  return request.candidates.flatMap((candidate, index) => {
    const defenders = ids(candidate.defenders);
    if (defenders.length === 0) return [];
    const attacks =
      candidate.mustAttack === true || pick.yes(noul(answers, `attack${String(index)}`));
    if (!attacks) return [];
    const defender =
      defenders.length === 1
        ? first(defenders)
        : first(ranked(answers, `defender${String(index)}`, defenders, pick));
    return [{ attacker: candidate.attacker.id, defender }];
  });
}

/**
 * A yes/no per creature that may block, and for one that may block more than
 * one attacker a `choice` of which — asked in the same call, so a block costs
 * one round trip, not two. The blocks are then assembled per attacker, and an
 * attacker with fewer blockers than its `minBlockers` (menace) is left
 * unblocked rather than illegally blocked.
 */
function block(request: Extract<DecisionRequest, { kind: 'declareBlockers' }>): ClefPlan {
  const blockers = new Map<string, { text: string; attackers: Choice[] }>();
  for (const option of request.attackers) {
    if (option.blockers.length < option.minBlockers) continue;
    for (const blocker of option.blockers) {
      const entry = blockers.get(blocker.id) ?? { text: blocker.text, attackers: [] };
      entry.attackers.push(option.attacker);
      blockers.set(blocker.id, entry);
    }
  }
  if (blockers.size === 0) return { decision: { kind: 'declareBlockers', blocks: [] } };

  const order = [...blockers.entries()];
  const questions: Record<string, Question> = {};
  order.forEach(([, entry], index) => {
    const only = entry.attackers.length === 1 ? entry.attackers[0] : undefined;
    questions[`block${String(index)}`] = {
      type: 'noul',
      instructions:
        only === undefined
          ? `Should ${entry.text} block this combat?`
          : `Should ${entry.text} block ${only.text}?`,
    };
    if (only === undefined) {
      questions[`blockTarget${String(index)}`] = choice(
        `If ${entry.text} blocks, which attacker should it block?`,
        entry.attackers,
      );
    }
  });

  return {
    questions: capped(questions),
    read(answers, pick) {
      const blocks: { blocker: string; attacker: string }[] = [];
      order.forEach(([blocker, entry], index) => {
        if (!pick.yes(noul(answers, `block${String(index)}`))) return;
        const legal = ids(entry.attackers);
        const attacker =
          legal.length === 1
            ? first(legal)
            : first(ranked(answers, `blockTarget${String(index)}`, legal, pick));
        blocks.push({ blocker, attacker });
      });
      const crew = (attacker: string): number =>
        blocks.filter((it) => it.attacker === attacker).length;
      const short = new Set(
        request.attackers
          .filter((it) => crew(it.attacker.id) > 0 && crew(it.attacker.id) < it.minBlockers)
          .map((it) => it.attacker.id),
      );
      return {
        kind: 'declareBlockers',
        blocks: blocks.filter((it) => !short.has(it.attacker)),
      };
    },
  };
}

/**
 * Lethal damage to each blocker in the order Clef ranks them, then whatever is
 * left to the defending player if it tramples and Clef says to, or to the
 * first-ranked blocker otherwise. Lethal-before-player is trample's rule
 * (CR 702.19b), so the division is legal with and without it.
 */
function assignDamage(request: Extract<DecisionRequest, { kind: 'assignCombatDamage' }>): ClefPlan {
  const all = request.blockers.map((it) => it.object.id);
  const trampleTo = request.trampleTo ?? undefined;
  const questions: Record<string, Question> = {};
  if (all.length > 1) {
    questions['first'] = choice(
      `Which blocker should ${request.attacker.text} deal lethal damage to first?`,
      request.blockers.map((it) => it.object),
    );
  }
  if (trampleTo !== undefined && all.length > 0) {
    questions['trample'] = {
      type: 'noul',
      instructions:
        `${request.attacker.text} tramples: should the damage left after lethal damage to ` +
        `its blockers go to ${trampleTo.text}?`,
    };
  }

  const read = (answers: Answers, pick: Picker): Decision => {
    const order = all.length > 1 ? ranked(answers, 'first', all, pick) : all;
    const given = new Map<string, number>();
    let left = request.amount;
    for (const id of order) {
      const lethal = request.blockers.find((it) => it.object.id === id)?.lethal ?? 0;
      const amount = Math.min(lethal, left);
      given.set(id, amount);
      left -= amount;
    }
    // With nobody left blocking it, a trampler's damage all goes through.
    const spill =
      trampleTo !== undefined &&
      left > 0 &&
      (order.length === 0 || pick.yes(noul(answers, 'trample')));
    const head = order[0];
    if (!spill && head !== undefined) given.set(head, (given.get(head) ?? 0) + left);
    const assignments = all.map((id) => ({ object: id, amount: given.get(id) ?? 0 }));
    if (spill) assignments.push({ object: trampleTo.id, amount: left });
    return { kind: 'assignCombatDamage', assignments };
  };

  if (Object.keys(questions).length === 0) return { decision: read({}, picker()) };
  return { questions, read };
}

/** A choice between the given options, each described by its own text. */
function choice(instructions: string, options: readonly Choice[]): Question {
  return {
    type: 'choice',
    instructions,
    criteria: Object.fromEntries(options.map((it) => [it.id, it.text])),
  };
}

/** One yes/no per choice, keyed `pick<i>` in the choices' order. */
function yesNoEach(
  choices: readonly Choice[],
  instructions: (text: string) => string,
): Record<string, Question> {
  return Object.fromEntries(
    choices.map((it, index) => [
      `pick${String(index)}`,
      { type: 'noul', instructions: instructions(it.text) } satisfies Question,
    ]),
  );
}

/** The yes-probabilities of {@link yesNoEach}'s questions, by choice id. */
function probabilitiesOf(answers: Answers, all: readonly string[]): Record<string, number> {
  return Object.fromEntries(all.map((id, index) => [id, noul(answers, `pick${String(index)}`)]));
}

/** The yes-probability of one question. */
function noul(answers: Answers, id: string): number {
  const answer = answers[id];
  if (answer?.type !== 'noul') throw new Error(`Clef gave no yes/no answer to ${id}`);
  return answer.noul;
}

/**
 * The legal ids of a `choice` question, best first.
 *
 * Only ever the ids passed in: probabilities for anything else are ignored, and
 * an id Clef gave no probability for ranks last.
 */
function ranked(answers: Answers, id: string, legal: readonly string[], pick: Picker): string[] {
  const answer = answers[id];
  if (answer?.type !== 'choice') throw new Error(`Clef gave no choice answer to ${id}`);
  return pick.rank(legal, answer.probabilities);
}

/** The values a `chooseX` offers: all of them, or an even spread with both ends. */
function xValues(min: number, max: number): number[] {
  const span = max - min;
  if (span + 1 <= MAX_X_VALUES) return Array.from({ length: span + 1 }, (_, it) => min + it);
  const steps = MAX_X_VALUES - 1;
  return [
    ...new Set(
      Array.from({ length: MAX_X_VALUES }, (_, it) => min + Math.round((span * it) / steps)),
    ),
  ];
}

/** A priority option, with its cost when it has one. */
function withCost(option: { text: string; cost?: string | null }): string {
  return option.cost == null || option.cost === '' || option.text.includes(option.cost)
    ? option.text
    : `${option.text} (${option.cost})`;
}

/** Questions that fit in one call, or a refusal the pilot recovers from. */
function capped(questions: Record<string, Question>): Record<string, Question> {
  const count = Object.keys(questions).length;
  if (count > MAX_QUESTIONS) {
    throw new Error(`${String(count)} questions do not fit in one Clef call`);
  }
  return questions;
}

/** The first of a list the caller knows is not empty. */
function first(list: readonly string[]): string {
  const head = list[0];
  if (head === undefined) throw new Error('nothing to choose from');
  return head;
}

/** `{ id, text }`, as every list in a request is made of. */
interface Choice {
  readonly id: string;
  readonly text: string;
}

function ids(choices: readonly Choice[]): string[] {
  return choices.map((it) => it.id);
}
