/**
 * The pilots a benchmark can put in a seat, and what a seat *is*.
 *
 * `packages/pilots` owns what a pilot is ({@link PlayerAgent}) and the two that
 * do not need a model — `RandomAgent` and `ScriptedAgent`. What it cannot own is
 * the thing the arena needs: a *seat*, which is a pilot factory rather than a
 * pilot. One pilot per game is not a convenience but a requirement — a
 * `LlmAgent` carries a conversation, recovery counters and a bill, and all three
 * are per game (its own docs say so) — so `runMatch` never asks for an agent, it
 * asks a {@link Seat} for one and throws it away when the game ends.
 *
 * # `greedy` is a placeholder, and says so
 *
 * `docs/plan.md` puts the random *and greedy* pilots in Rust, for speed, at
 * thousands of games. Neither exists yet (the Rust match runner is MTG-35), and
 * a benchmark that cannot run without them cannot be debugged either — so
 * `greedy` here means a trivial legal-choice policy: take an action whenever one
 * is on offer, attack with everything, block everything blockable, and otherwise
 * give nothing away. It is not good at Magic and does not try to be; it is the
 * cheapest opponent that plays a *recognisable* game, which is what makes a
 * benchmark run possible before there is a key and an LLM to be measured
 * against. **When MTG-35 lands, `greedy` should become the Rust pilot**, and the
 * honest reason to keep this one is that the TS arena can only drive TS agents.
 *
 * # Every seat is wrapped in the autopilot
 *
 * Both seats, always — including the greedy one, so that the two are compared
 * through the same policy. The autopilot answers the decisions that have one
 * legal answer, which is most of a game, and it is also the loop guard: a step
 * that asks the pilot more than thirty questions is a stuck game and comes out
 * as a thrown `AutopilotLoopError` rather than a hang. Auto-answers do not
 * count; a game that never ends on them is `play.ts`'s `MAX_DECISIONS` to stop.
 */
import { type Classifier, clefFromEnv } from '@mtg-lab/cards/clef';
import type { Decision, DecisionRequest, PlayerView } from '@mtg-lab/engine-client';
import {
  ClefAgent,
  LlmAgent,
  RandomAgent,
  autoPass,
  defaultDamage,
  renderContext,
  withAutopilot,
  openRouterFromEnv,
  openRouterPilotClient,
  type AgentContext,
  type ChatClient,
  type OracleSource,
  type PilotDecisionEntry,
  type PilotModel,
  type PlayerAgent,
  type RenderContext,
} from '@mtg-lab/pilots';

import type { Limiter } from './semaphore.js';

/** The pilots `arena run` knows how to build, as `--pilot` spells them. */
export const PILOT_NAMES = ['random', 'greedy', 'haiku', 'sonnet', 'llm', 'clef'] as const;

/** One of {@link PILOT_NAMES}. */
export type PilotName = (typeof PILOT_NAMES)[number];

/** The pilots `LlmAgent` flies. */
type LlmPilotName = 'haiku' | 'sonnet' | 'llm';

/**
 * Which model each LLM pilot flies. `llm` is the repo's OpenRouter model, the
 * one the deck builder runs on: GPT-5 nano, cheap enough to fly whole games.
 */
export const PILOT_MODELS: Readonly<Record<LlmPilotName, PilotModel>> = {
  haiku: 'claude-haiku-4-5',
  sonnet: 'claude-sonnet-5',
  llm: 'openrouter/openai/gpt-5-nano',
};

/** Whether a pilot pays for its decisions: every one but `random` and `greedy`. */
export function isPaidPilot(pilot: PilotName): boolean {
  return pilot !== 'random' && pilot !== 'greedy';
}

/** Whether a string is a pilot name. */
export function isPilotName(value: string): value is PilotName {
  return (PILOT_NAMES as readonly string[]).includes(value);
}

/** What a pilot has to say about itself once a game is over. */
export interface PilotBooks {
  /** Every decision a model made, exactly as `packages/pilots` logged it. */
  readonly log: readonly PilotDecisionEntry[];
  /** What those cost, in dollars. */
  readonly costUsd: number;
  /** How many calls were billed for. */
  readonly calls: number;
  /** Why the seat gave up, when it did. */
  readonly concession: string | null;
}

/** One pilot, for one game, and the books that go with it. */
export interface SeatPilot {
  /** What the seat is called: `greedy`, `haiku`, … Not the wrapper's name. */
  readonly name: string;
  /** The pilot itself. */
  readonly agent: PlayerAgent;
  /** This game's render memory: what this seat has already been shown. */
  readonly render: RenderContext;
  /** Read at the end of the game, because a bill is only known then. */
  readonly books?: () => PilotBooks;
}

/** One seat of a match: what to call it and how to fill it. */
export interface Seat {
  /** What the seat is called in a result file and the summary table. */
  readonly name: string;
  /** Which pilot it flies. */
  readonly pilot: PilotName;
  /** A fresh pilot for one game. */
  forGame(gameSeed: string): SeatPilot;
}

/** How a seat is built. */
export interface SeatOptions {
  /** What the prompts are written from; nothing, for a pilot that reads no cards. */
  readonly oracle?: OracleSource;
  /** The bound on model calls in flight, shared by every seat of a run. */
  readonly limiter?: Limiter;
  /**
   * Where the autopilot yields to; `endStep` by default, `null` for no yield.
   * The yield passes instant-speed windows before the end step (combat aside)
   * and never a land drop or a sorcery-speed action in the seat's own main
   * phase, so it saves a pilot calls without costing it its turn.
   */
  readonly yieldUntil?: 'endStep' | null;
  /**
   * Who answers for `clef`, shared by every seat of a run so the client's
   * pacing caps the run's rate rather than each seat's; Clef from the
   * environment when absent.
   */
  readonly classifier?: Classifier;
  /** Who answers for `llm`; OpenRouter, keyed from the environment or `.env`, when absent. */
  readonly chat?: ChatClient;
}

/**
 * Build the seat `--pilot <name>` asks for.
 *
 * @throws if an LLM pilot is asked for and there is no key to fly it with — the
 * failure the benchmark is most likely to meet, said in one line rather than
 * three, and said before a single game is set up.
 */
export function seat(pilot: PilotName, options: SeatOptions = {}): Seat {
  const oracle = options.oracle ?? (() => undefined);
  const autopilot =
    options.yieldUntil === null ? {} : { yieldUntil: options.yieldUntil ?? 'endStep' };
  // Built here rather than per game, so missing credentials refuse the run
  // before a single game is set up; and limited per call rather than per
  // decision, because most of a Clef seat's decisions never reach Clef.
  const clef = pilot === 'clef' ? (options.classifier ?? clefFromEnv()) : undefined;
  // The same for OpenRouter, whose key may live in the repo's .env as Clef's does.
  const openRouter =
    pilot === 'llm' ? openRouterPilotClient(options.chat ?? openRouterFromEnv()) : undefined;
  const classifier =
    clef === undefined || options.limiter === undefined
      ? clef
      : limitedClassifier(clef, options.limiter);

  return {
    name: pilot,
    pilot,
    forGame(gameSeed: string): SeatPilot {
      const render = renderContext(oracle);
      switch (pilot) {
        case 'random':
          return {
            name: pilot,
            agent: withAutopilot(new RandomAgent(seedFor(gameSeed), pilot), autopilot),
            render,
          };
        case 'greedy':
          return { name: pilot, agent: withAutopilot(new GreedyAgent(), autopilot), render };
        case 'haiku':
        case 'sonnet':
        case 'llm': {
          if (openRouter === undefined) requireKey(pilot);
          const llm = new LlmAgent({
            model: PILOT_MODELS[pilot],
            name: pilot,
            ...(openRouter === undefined ? {} : { client: openRouter }),
          });
          const limited = options.limiter === undefined ? llm : withLimit(llm, options.limiter);
          return metered(pilot, llm, withAutopilot(limited, autopilot), render);
        }
        case 'clef': {
          const agent = new ClefAgent(classifier === undefined ? {} : { classifier });
          return metered(pilot, agent, withAutopilot(agent, autopilot), render);
        }
      }
    },
  };
}

/**
 * A pilot that cannot ask anything until a slot is free.
 *
 * The wrapper is one `await` around `decide` and nothing else: the autopilot
 * sits *outside* it, so the only decisions that ever wait on the API are the
 * ones that are actually going to the API.
 */
export function withLimit(agent: PlayerAgent, limiter: Limiter): PlayerAgent {
  return {
    name: agent.name,
    async decide(request: DecisionRequest, view: PlayerView, ctx: AgentContext): Promise<Decision> {
      return limiter.run(async () => agent.decide(request, view, ctx));
    },
  };
}

/** A classifier that waits for a slot before each call. */
function limitedClassifier(classifier: Classifier, limiter: Limiter): Classifier {
  return {
    classify: (state, questions) => limiter.run(async () => classifier.classify(state, questions)),
  };
}

/** What a pilot that pays for its decisions exposes, for its books. */
interface MeteredPilot {
  readonly log: readonly PilotDecisionEntry[];
  readonly spend: { readonly costUsd: number; readonly calls: number };
  readonly concession: { readonly detail: string } | undefined;
}

/** A seat flown by a pilot with a bill, `agent` being that pilot as wrapped. */
function metered(
  name: PilotName,
  pilot: MeteredPilot,
  agent: PlayerAgent,
  render: RenderContext,
): SeatPilot {
  return {
    name,
    agent,
    render,
    books: () => ({
      log: pilot.log,
      costUsd: pilot.spend.costUsd,
      calls: pilot.spend.calls,
      concession: pilot.concession?.detail ?? null,
    }),
  };
}

/**
 * Refuse an LLM pilot when there is no key to fly it with.
 *
 * The SDK says something like this anyway, but it says it from underneath a
 * constructor and in its own vocabulary; what a benchmark needs is the name of
 * the flag and the way out — run it with a pilot that costs nothing — before a
 * single game is set up.
 */
function requireKey(pilot: LlmPilotName): void {
  if ((process.env['ANTHROPIC_API_KEY'] ?? '') !== '') return;
  throw new Error(
    `--pilot ${pilot} needs ANTHROPIC_API_KEY in the environment: without a key, ` +
      `run the benchmark with --pilot greedy or --pilot random`,
  );
}

/**
 * The same seed for the same game, as a number the random pilot can use.
 *
 * `RandomAgent` takes a number and seeds mulberry32, so a `game-<i>` seed that
 * is a hex string has to become one; the first eight hex digits are 32 bits of
 * the same derivation, which is as much as a 32-bit generator can hold.
 */
function seedFor(gameSeed: string): number {
  return Number.parseInt(gameSeed.slice(0, 8), 16);
}

/**
 * A pilot that takes whatever is on offer.
 *
 * Written as a diff from {@link autoPass} rather than from scratch, so what it
 * does *not* do is visible: it is the timid default — decline, keep, change
 * nothing — plus the four answers that make it a player. Those four are the
 * whole policy:
 *
 * - **priority**: take the first action that is not a pass.
 * - **attacking**: everything attacks.
 * - **blocking**: everything blockable blocks.
 * - **X**: as much as the engine will take.
 *
 * Nothing here can be an `illegal_decision`: every id it answers with is one the
 * engine offered in the question, which is the same discipline `RandomAgent`
 * keeps.
 */
export class GreedyAgent implements PlayerAgent {
  readonly name: string;

  constructor(name = 'greedy') {
    this.name = name;
  }

  decide(request: DecisionRequest): Promise<Decision> {
    return Promise.resolve(greedyAnswer(request));
  }
}

/** One legal, greedy answer to any question the engine can ask. */
export function greedyAnswer(request: DecisionRequest): Decision {
  switch (request.kind) {
    case 'priority': {
      const chosen = request.options.find((option) => option.kind !== 'pass') ?? request.options[0];
      if (chosen === undefined) throw new Error('the engine offered no priority to take');
      return { kind: 'priority', option: chosen.id };
    }

    case 'declareAttackers':
      return {
        kind: 'declareAttackers',
        attackers: request.candidates.flatMap((candidate) => {
          const defender = candidate.defenders[0];
          return defender === undefined
            ? []
            : [{ attacker: candidate.attacker.id, defender: defender.id }];
        }),
      };

    case 'declareBlockers': {
      // Greedy by construction: one blocker per attacker, in the order the
      // engine offered them, skipping an attacker there are not enough free
      // blockers left for — menace asks for two at once (CR 702.110b).
      const taken = new Set<string>();
      const blocks: { blocker: string; attacker: string }[] = [];
      for (const option of request.attackers) {
        const free = option.blockers.filter((blocker) => !taken.has(blocker.id));
        if (free.length < option.minBlockers) continue;
        for (const blocker of free.slice(0, option.minBlockers)) {
          taken.add(blocker.id);
          blocks.push({ blocker: blocker.id, attacker: option.attacker.id });
        }
      }
      return { kind: 'declareBlockers', blocks };
    }

    case 'chooseX':
      return { kind: 'chooseX', value: request.max };

    case 'assignCombatDamage':
      return { kind: 'assignCombatDamage', assignments: defaultDamage(request) };

    case 'yesNo':
      // Still no: a `may` that changes the board is the decision an LLM is
      // being measured on, and a greedy pilot has nothing to say about it.
      return autoPass(request);

    case 'arrangeCards':
    case 'bottomCards':
    case 'chooseCards':
    case 'chooseMode':
    case 'chooseTargets':
    case 'mulligan':
    case 'orderTriggers':
    case 'payAdditional':
    case 'payMana':
      return autoPass(request);
  }
}
