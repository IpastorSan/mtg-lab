/**
 * What a pilot is: one method that answers one question.
 *
 * `decide` is the whole interface, and it is deliberately the *only* thing a
 * pilot may do — it cannot advance the game, look at hidden state or reach the
 * engine. It is handed the question, the view its own seat is entitled to, and
 * enough context to write a prompt, and it hands back an answer the engine will
 * either accept or refuse as `illegal_decision`. Everything else — retries,
 * logging, auto-passing — wraps this rather than living inside it.
 *
 * Two implementations live here. {@link ScriptedAgent} plays a written line and
 * is how a test says "this exact game"; {@link RandomAgent} answers every kind
 * of request legally and at random, and is how a test says "any game at all".
 * The LLM pilot lands in MTG-25 and is a third implementation of this same
 * interface, no wider.
 */
import type {
  BlockerOption,
  Choice,
  Decision,
  DecisionRequest,
  PlayerView,
} from '@mtg-lab/engine-client';

import type { RenderContext } from './render.js';

/** What a pilot knows beyond the question and the view. */
export interface AgentContext {
  /** The game this decision belongs to. */
  readonly gameId: string;
  /** How many decisions this seat has already made in it. */
  readonly index: number;
  /** This game's render memory, for an agent that wants a prompt. */
  readonly render: RenderContext;
}

/** Something that can play a seat. */
export interface PlayerAgent {
  /** What to call it in a log or a result file. */
  readonly name: string;
  /** Answer one question. */
  decide(request: DecisionRequest, view: PlayerView, ctx: AgentContext): Promise<Decision>;
}

/**
 * A pilot that plays a written line.
 *
 * It answers from a fixed list and throws the moment the game does not go as
 * written — a request of the wrong kind, or one more request than there are
 * answers. That strictness is the feature: a scripted test that silently
 * improvised would pass while testing nothing.
 */
export class ScriptedAgent implements PlayerAgent {
  readonly name: string;
  readonly #script: readonly Decision[];
  #next = 0;

  constructor(script: readonly Decision[], name = 'scripted') {
    this.#script = script;
    this.name = name;
  }

  /** How many answers are still unplayed. */
  get remaining(): number {
    return this.#script.length - this.#next;
  }

  // Rejections rather than throws: `decide` promises a promise, and a caller
  // that only catches one of the two would miss a script going wrong.
  decide(request: DecisionRequest): Promise<Decision> {
    const answer = this.#script[this.#next];
    if (answer === undefined) {
      return Promise.reject(
        new Error(
          `${this.name}: the script ran out after ${String(this.#next)} answers, ` +
            `but the engine asked for a ${request.kind}`,
        ),
      );
    }
    if (answer.kind !== request.kind) {
      return Promise.reject(
        new Error(
          `${this.name}: answer ${String(this.#next)} of the script is a ${answer.kind}, ` +
            `but the engine asked for a ${request.kind}`,
        ),
      );
    }
    this.#next += 1;
    return Promise.resolve(answer);
  }
}

/**
 * A pilot that answers at random, always legally.
 *
 * The TypeScript twin of the engine's own random agent, and the same thing it is
 * for: a baseline that plays real games without knowing any Magic, so anything
 * that survives fifty of them is the protocol working rather than one lucky
 * line. Seeded, so a game that breaks can be replayed exactly.
 *
 * "Legally" means the shape is always one the engine will accept — an id it
 * offered, a count inside the bounds it gave. It says nothing about the play
 * being good; it usually is not.
 */
export class RandomAgent implements PlayerAgent {
  readonly name: string;
  readonly #random: () => number;

  constructor(seed: number, name = 'random') {
    this.#random = seededRandom(seed);
    this.name = name;
  }

  decide(request: DecisionRequest): Promise<Decision> {
    return Promise.resolve(this.#answer(request));
  }

  /**
   * One legal answer to any question the engine can ask.
   *
   * Exhaustive over {@link DecisionRequest}: a kind added to the protocol has to
   * be answered here before this compiles, which is how the random agent stays a
   * real baseline instead of quietly skipping the new half of the game.
   */
  #answer(request: DecisionRequest): Decision {
    switch (request.kind) {
      case 'priority':
        return { kind: 'priority', option: this.#pick(request.options).id };

      case 'mulligan':
        return { kind: 'mulligan', option: this.#pick(request.options).id };

      case 'bottomCards':
        return { kind: 'bottomCards', ids: this.#some(ids(request.choices), request.count) };

      case 'declareAttackers':
        return {
          kind: 'declareAttackers',
          attackers: this.#subset(request.candidates).map((candidate) => ({
            attacker: candidate.attacker.id,
            defender: this.#pick(candidate.defenders).id,
          })),
        };

      case 'declareBlockers':
        return { kind: 'declareBlockers', blocks: this.#blocks(request.attackers) };

      case 'assignCombatDamage':
        return { kind: 'assignCombatDamage', assignments: defaultDamage(request) };

      case 'chooseTargets':
        return { kind: 'chooseTargets', ids: this.#between(ids(request.legal), request) };

      case 'chooseMode':
        return { kind: 'chooseMode', ids: this.#between(ids(request.options), request) };

      case 'chooseX':
        return {
          kind: 'chooseX',
          value: request.min + Math.floor(this.#random() * (request.max - request.min + 1)),
        };

      case 'payAdditional':
        return { kind: 'payAdditional', ids: ids(this.#subset(request.options)) };

      case 'payMana':
        // One mana ability at a time: the engine asks again with whatever is left
        // to pay, so a random agent never has to plan a whole payment.
        return {
          kind: 'payMana',
          ids: request.options.length === 0 ? [] : [this.#pick(request.options).id],
        };

      case 'chooseCards':
        return { kind: 'chooseCards', ids: this.#between(ids(request.choices), request) };

      case 'arrangeCards': {
        const shuffled = this.#shuffle(ids(request.cards));
        const kept = Math.floor(this.#random() * (shuffled.length + 1));
        return { kind: 'arrangeCards', top: shuffled.slice(0, kept), rest: shuffled.slice(kept) };
      }

      case 'yesNo':
        return { kind: 'yesNo', yes: this.#random() < 0.5 };

      case 'orderTriggers':
        return { kind: 'orderTriggers', ids: this.#shuffle(ids(request.triggers)) };
    }
  }

  /** One of them, never `undefined`. */
  #pick<T>(options: readonly T[]): T {
    const chosen = options[Math.floor(this.#random() * options.length)];
    if (chosen === undefined) throw new Error('a request offered nothing to choose from');
    return chosen;
  }

  /**
   * A random set of blocks that is legal *by construction*.
   *
   * Not by luck: a creature blocks at most one attacker, and menace wants two at
   * once (CR 702.110b), so an attacker is either given the whole crew its
   * `minBlockers` asks for or waved through. A random subset of the blockers
   * would fail the second rule about half the time it met a menacing attacker.
   */
  #blocks(attackers: readonly BlockerOption[]): { blocker: string; attacker: string }[] {
    const taken = new Set<string>();
    const blocks: { blocker: string; attacker: string }[] = [];
    for (const option of attackers) {
      const free = option.blockers.filter((it) => !taken.has(it.id));
      if (free.length < option.minBlockers || this.#random() < 0.5) continue;
      for (const blocker of free.slice(0, option.minBlockers)) {
        taken.add(blocker.id);
        blocks.push({ blocker: blocker.id, attacker: option.attacker.id });
      }
    }
    return blocks;
  }

  /** A random subset, in the order the request offered them. */
  #subset<T>(options: readonly T[]): T[] {
    return options.filter(() => this.#random() < 0.5);
  }

  /** Exactly `count` of them, chosen at random. */
  #some<T>(options: readonly T[], count: number): T[] {
    return this.#shuffle(options).slice(0, count);
  }

  /** Between `min` and `max` of them, chosen at random. */
  #between<T>(options: readonly T[], bounds: { min: number; max: number }): T[] {
    const most = Math.min(bounds.max, options.length);
    const least = Math.min(bounds.min, most);
    return this.#some(options, least + Math.floor(this.#random() * (most - least + 1)));
  }

  /** A copy, shuffled. */
  #shuffle<T>(items: readonly T[]): T[] {
    const copy = [...items];
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(this.#random() * (index + 1));
      [copy[index], copy[swap]] = [copy[swap] as T, copy[index] as T];
    }
    return copy;
  }
}

/**
 * The obvious way to divide combat damage: everything onto the first blocker.
 *
 * Legal by CR 510.1c. The 2024 rules left no damage assignment order to respect,
 * so any division that uses every point is legal, and putting nothing on the
 * defending player keeps trample's own constraint (CR 702.19b) out of it. It is
 * a stub in the sense that matters: it is never clever.
 */
export function defaultDamage(
  request: Extract<DecisionRequest, { kind: 'assignCombatDamage' }>,
): { object: string; amount: number }[] {
  return request.blockers.map((blocker, index) => ({
    object: blocker.object.id,
    amount: index === 0 ? request.amount : 0,
  }));
}

/**
 * The timidest legal answer to any question at all.
 *
 * A third answer to the same question {@link RandomAgent} answers: total over
 * every request kind, always legal in shape. Where the random agent picks at
 * random and `autoAnswer` (in `autopilot.ts`) answers only what has one legal
 * answer, this one always gives up whatever the question was offering — which is
 * what you want when nobody is home. An LLM pilot falls back on it when the
 * model times out, stalls, or gives an answer the schema will not take, and
 * nothing should call it while a pilot is answering normally.
 *
 * It sits here rather than in `autopilot.ts` because that module's whole policy
 * is to answer *only* forced decisions and wake the pilot for everything else;
 * this answers decisions that are not forced at all, and putting it there would
 * have the file document two contradictory rules.
 *
 * "Timid" means: give up the chance to act, keep what you have, and change as
 * little as the question allows.
 */
export function autoPass(request: DecisionRequest): Decision {
  switch (request.kind) {
    case 'priority':
      return {
        kind: 'priority',
        option: preferred(request.options, 'pass').id,
      };

    case 'mulligan':
      // Keeping is the answer that ends the mulligan; mulliganing forever is the
      // one way this fallback could fail to move the game on.
      return {
        kind: 'mulligan',
        option: preferred(request.options, 'keep').id,
      };

    case 'bottomCards':
      return {
        kind: 'bottomCards',
        ids: request.choices.slice(0, request.count).map((it) => it.id),
      };

    case 'declareAttackers':
      return { kind: 'declareAttackers', attackers: [] };

    case 'declareBlockers':
      return { kind: 'declareBlockers', blocks: [] };

    case 'assignCombatDamage':
      return { kind: 'assignCombatDamage', assignments: defaultDamage(request) };

    case 'chooseTargets':
      return { kind: 'chooseTargets', ids: request.legal.slice(0, request.min).map((it) => it.id) };

    case 'chooseMode':
      return { kind: 'chooseMode', ids: request.options.slice(0, request.min).map((it) => it.id) };

    case 'chooseCards':
      return { kind: 'chooseCards', ids: request.choices.slice(0, request.min).map((it) => it.id) };

    case 'chooseX':
      return { kind: 'chooseX', value: request.min };

    case 'payAdditional':
      return { kind: 'payAdditional', ids: [] };

    case 'payMana':
      return { kind: 'payMana', ids: request.options.slice(0, 1).map((it) => it.id) };

    case 'arrangeCards':
      return { kind: 'arrangeCards', top: request.cards.map((it) => it.id), rest: [] };

    case 'yesNo':
      // No is the answer that changes nothing, and a "may" trigger declined is
      // always legal where accepting it might not be.
      return { kind: 'yesNo', yes: false };

    case 'orderTriggers':
      return { kind: 'orderTriggers', ids: request.triggers.map((it) => it.id) };
  }
}

/** The choice with that id if it was offered, and otherwise the first one. */
function preferred(options: readonly Choice[], id: string): Choice {
  const chosen = options.find((it) => it.id === id) ?? options[0];
  if (chosen === undefined) throw new Error('a request offered nothing to choose from');
  return chosen;
}

/** mulberry32: a seeded generator, so a game that broke can be replayed. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

/** Just the ids. */
function ids(choices: readonly Choice[]): string[] {
  return choices.map((it) => it.id);
}
