/**
 * The wrapper that keeps a pilot from being asked anything boring.
 *
 * A game of Magic is mostly nothing happening. Between the plays that matter
 * there are hundreds of priority passes with nothing on offer, single-option
 * "choices", and whole turns belonging to the opponent where no instant exists
 * to cast. An LLM asked all of them costs a fortune and, worse, spends its
 * attention on them; mage-bench's error statistics are largely a catalogue of
 * models fumbling questions that had one legal answer.
 *
 * So {@link withAutopilot} sits between the engine and the pilot and answers
 * those itself. It is written to be *timid*: every rule below either has exactly
 * one legal answer or gives up a chance to act that no card in play could use.
 * Anything else — anything where a game could be lost by choosing wrong — goes
 * through to the agent. Combat always goes through.
 *
 * It also keeps the log: what was asked, what was answered, how long it took and
 * whether a human-equivalent made the call. That log is the benchmark's raw
 * material, so it records auto-answers too rather than hiding them.
 */
import type { Choice, Decision, DecisionRequest, PlayerView, Step } from '@mtg-lab/engine-client';

import { type AgentContext, type PlayerAgent, defaultDamage } from './agent.js';
import { COMBAT_STEPS, MAIN_STEPS, stepPrecedes } from './steps.js';

/** How many questions one step may put to the pilot before something is clearly wrong. */
const STEP_DECISION_LIMIT = 30;

/** How the autopilot is tuned. */
export interface AutopilotOptions {
  /**
   * Pass priority until this step arrives, every turn.
   *
   * A standing yield, re-armed each turn: `endStep` means "wake me at the end
   * step", and everything before it in that turn is passed. Combat steps, every
   * non-priority request, and a sorcery-speed action on offer in the seat's own
   * main phase break it regardless — a yield gives up instant-speed windows, never
   * a land drop or a sorcery. Absent means no yield — the pilot sees every
   * priority it could actually act on.
   */
  readonly yieldUntil?: Step;
  /** How many questions one step may put to the pilot; {@link STEP_DECISION_LIMIT} by default. */
  readonly stepDecisionLimit?: number;
  /** Where the clock comes from; `performance.now` by default, overridden in tests. */
  readonly now?: () => number;
}

/** One line of the decision log. */
export interface LoggedDecision {
  /** What the engine asked. */
  readonly request: DecisionRequest;
  /** What was answered. */
  readonly decision: Decision;
  /** How long the answer took to produce, in milliseconds. */
  readonly latencyMs: number;
  /** Whether the autopilot answered it rather than the agent. */
  readonly auto: boolean;
  /** Why the autopilot answered, when it did. */
  readonly reason: AutoReason | undefined;
}

/** Which of the autopilot's rules fired. */
export type AutoReason =
  | 'only-pass'
  | 'opponent-step'
  | 'yield'
  | 'single-option'
  | 'nothing-to-choose'
  | 'default-damage';

/** A pilot with an autopilot in front of it. */
export interface AutopilotAgent extends PlayerAgent {
  /** Every decision it has seen, in order. */
  readonly log: readonly LoggedDecision[];
  /** The agent underneath. */
  readonly agent: PlayerAgent;
}

/** Thrown when one step asks more questions than any step should. */
export class AutopilotLoopError extends Error {
  /** Which step would not end. */
  readonly step: Step;
  /** Which turn it was in. */
  readonly turn: number;

  constructor(turn: number, step: Step, limit: number) {
    super(
      `turn ${String(turn)} ${step} took more than ${String(limit)} decisions: the game is stuck`,
    );
    this.name = 'AutopilotLoopError';
    this.turn = turn;
    this.step = step;
  }
}

/**
 * Wrap a pilot so it is only asked what it could plausibly get wrong.
 *
 * The returned agent is a {@link PlayerAgent} like any other, so it composes:
 * an arena hands it to the same loop it would hand a bare pilot, and the loop
 * cannot tell the difference except by reading {@link AutopilotAgent.log}.
 */
export function withAutopilot(agent: PlayerAgent, options: AutopilotOptions = {}): AutopilotAgent {
  const limit = options.stepDecisionLimit ?? STEP_DECISION_LIMIT;
  const clock = options.now ?? (() => performance.now());
  const yieldUntil = options.yieldUntil;
  const log: LoggedDecision[] = [];
  let stepKey = '';
  let stepDecisions = 0;

  return {
    name: `autopilot(${agent.name})`,
    agent,
    log,

    async decide(request: DecisionRequest, view: PlayerView, ctx: AgentContext): Promise<Decision> {
      const automatic = autoAnswer(request, view, yieldUntil);
      // The guard counts per step rather than per game: a game that goes long is
      // a game, but a step that will not end is a loop, and only the second is a
      // bug worth stopping the world for. It counts only the questions that
      // reach the pilot: a loop is a pilot choosing to act again and again,
      // while a cascade of triggers is a long run of passes the autopilot gives
      // for free — and a game that never ends at all is the arena's to catch.
      if (automatic === undefined) {
        const key = `${String(view.turn.number)}:${view.turn.step}`;
        stepDecisions = key === stepKey ? stepDecisions + 1 : 1;
        stepKey = key;
        if (stepDecisions > limit) {
          throw new AutopilotLoopError(view.turn.number, view.turn.step, limit);
        }
      }

      const started = clock();
      const decision =
        automatic === undefined ? await agent.decide(request, view, ctx) : automatic.decision;
      log.push({
        request,
        decision,
        latencyMs: clock() - started,
        auto: automatic !== undefined,
        reason: automatic?.reason,
      });
      return decision;
    },
  };
}

/** An answer the autopilot is willing to give, and the rule that gave it. */
interface AutoAnswer {
  /** What to answer. */
  readonly decision: Decision;
  /** Which rule fired. */
  readonly reason: AutoReason;
}

/**
 * What the autopilot would answer, or `undefined` to wake the pilot.
 *
 * Exported for the tests, which is the only honest way to test a policy: the
 * rules are worth asserting one at a time, not only through a whole game.
 */
export function autoAnswer(
  request: DecisionRequest,
  view: PlayerView,
  yieldUntil?: Step,
): AutoAnswer | undefined {
  if (request.kind === 'priority') return autoPriority(request, view, yieldUntil);

  switch (request.kind) {
    case 'mulligan':
      // A mulligan with one option is a player out of mulligans being told so.
      return single(request.options, (id) => ({ kind: 'mulligan', option: id }));

    case 'bottomCards':
      // Bottoming the whole hand is not a choice, it is arithmetic.
      return forced(request.choices, { min: request.count, max: request.count }, (ids) => ({
        kind: 'bottomCards',
        ids,
      }));

    case 'declareAttackers':
      return request.candidates.length === 0
        ? answer({ kind: 'declareAttackers', attackers: [] }, 'nothing-to-choose')
        : undefined;

    case 'declareBlockers':
      // Every attacker with nothing legal in front of it is every attacker
      // getting through, which is not a decision anybody made.
      return request.attackers.every((it) => it.blockers.length < it.minBlockers)
        ? answer({ kind: 'declareBlockers', blocks: [] }, 'nothing-to-choose')
        : undefined;

    case 'assignCombatDamage':
      // One blocker takes all of it, and there is nothing to decide — unless the
      // attacker tramples, when how much to leave behind is the whole question.
      return request.blockers.length === 1 && request.trampleTo == null
        ? answer(
            { kind: 'assignCombatDamage', assignments: defaultDamage(request) },
            'default-damage',
          )
        : undefined;

    case 'chooseTargets':
      return forced(request.legal, request, (chosen) => ({ kind: 'chooseTargets', ids: chosen }));

    case 'chooseMode':
      return forced(request.options, request, (chosen) => ({ kind: 'chooseMode', ids: chosen }));

    case 'chooseCards':
      return forced(request.choices, request, (chosen) => ({ kind: 'chooseCards', ids: chosen }));

    case 'chooseX':
      return request.min === request.max
        ? answer({ kind: 'chooseX', value: request.min }, 'single-option')
        : undefined;

    case 'payAdditional':
      return request.options.length === 0
        ? answer({ kind: 'payAdditional', ids: [] }, 'nothing-to-choose')
        : undefined;

    case 'payMana':
      // One mana ability on the board is one answer, and it is the engine's:
      // `payable` is what its solver would tap, which is the same discipline
      // every other rule here follows — answer what cannot be got wrong, and
      // never a set this pilot worked out for itself. Anything richer goes
      // through, because declining the auto-tapper is something the agent asked
      // for and taking it back here would be answering a different question.
      return single(request.options, () => ({ kind: 'payMana', ids: [...request.payable] }));

    case 'arrangeCards':
      return request.cards.length <= 1
        ? answer(
            { kind: 'arrangeCards', top: request.cards.map((it) => it.id), rest: [] },
            'nothing-to-choose',
          )
        : undefined;

    case 'orderTriggers':
      return single(request.triggers, (id) => ({ kind: 'orderTriggers', ids: [id] }));

    case 'yesNo':
      // Never: a yes/no question is a card asking something, and guessing at it
      // is exactly the blunder this benchmark exists to measure.
      return undefined;
  }
}

/** Whether a priority pass is free, and therefore the autopilot's to give. */
function autoPriority(
  request: Extract<DecisionRequest, { kind: 'priority' }>,
  view: PlayerView,
  yieldUntil?: Step,
): AutoAnswer | undefined {
  const pass = request.options.find((it) => it.kind === 'pass');
  if (pass === undefined) return undefined;
  const acts = request.options.filter((it) => it.kind !== 'pass');

  if (acts.length === 0) return answer({ kind: 'priority', option: pass.id }, 'only-pass');

  // Somebody else's step and nothing to do at instant speed: whatever is on
  // offer could not legally be taken now anyway, so passing gives up nothing.
  if (view.turn.active !== request.player && !acts.some((it) => it.timing === 'instant')) {
    return answer({ kind: 'priority', option: pass.id }, 'opponent-step');
  }

  if (yieldUntil === undefined || !held(view.turn.step, yieldUntil)) return undefined;

  // A yield is for priorities that could wait. A land drop, a creature or any
  // other sorcery-speed action in the seat's own main phase cannot: passing it
  // is the turn's only chance to take it, and a standing yield that passed it
  // every turn is a pilot that never plays a land (MTG-46's 30-turn draws).
  if (ownMainPhase(request, view) && acts.some((it) => it.timing === 'sorcery')) return undefined;
  return answer({ kind: 'priority', option: pass.id }, 'yield');
}

/** Whether `request` is asked in its own player's main phase. */
function ownMainPhase(
  request: Extract<DecisionRequest, { kind: 'priority' }>,
  view: PlayerView,
): boolean {
  return view.turn.active === request.player && MAIN_STEPS.has(view.turn.step);
}

/** Whether a yield to `target` still covers `step`; combat always breaks it. */
function held(step: Step, target: Step): boolean {
  return !COMBAT_STEPS.has(step) && stepPrecedes(step, target);
}

/** The answer when a list offers exactly one thing. */
function single(
  options: readonly Choice[],
  build: (id: string) => Decision,
): AutoAnswer | undefined {
  const only = options.length === 1 ? options[0] : undefined;
  return only === undefined ? undefined : answer(build(only.id), 'single-option');
}

/** The answer when the bounds leave no room: every choice must be taken, or none may. */
function forced(
  choices: readonly Choice[],
  bounds: { min: number; max: number },
  build: (ids: string[]) => Decision,
): AutoAnswer | undefined {
  if (bounds.max === 0) return answer(build([]), 'nothing-to-choose');
  if (bounds.min >= choices.length && bounds.max >= choices.length) {
    return answer(
      build(choices.map((it) => it.id)),
      choices.length === 1 ? 'single-option' : 'nothing-to-choose',
    );
  }
  return undefined;
}

/** An {@link AutoAnswer}, spelled out once. */
function answer(decision: Decision, reason: AutoReason): AutoAnswer {
  return { decision, reason };
}
