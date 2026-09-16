/* eslint-disable */
/**
 * Decision, generated from `mtg-engine schema` by `pnpm engine-client gen-types`.
 *
 * Do not edit: the Rust types in `engine/crates` are the original, and the
 * next generation overwrites whatever is here.
 */

/**
 * What a player answers with.
 */
export type Decision =
  | (OptionDecision & {
      kind: "priority";
    })
  | (DeclareAttackersDecision & {
      kind: "declareAttackers";
    })
  | (DeclareBlockersDecision & {
      kind: "declareBlockers";
    })
  | (AssignCombatDamageDecision & {
      kind: "assignCombatDamage";
    })
  | (IdsDecision & {
      kind: "chooseTargets";
    })
  | (IdsDecision & {
      kind: "chooseMode";
    })
  | (ChooseXDecision & {
      kind: "chooseX";
    })
  | (IdsDecision & {
      kind: "payAdditional";
    })
  | (IdsDecision & {
      kind: "payMana";
    })
  | (IdsDecision & {
      kind: "chooseCards";
    })
  | (ArrangeCardsDecision & {
      kind: "arrangeCards";
    })
  | (YesNoDecision & {
      kind: "yesNo";
    })
  | (IdsDecision & {
      kind: "orderTriggers";
    })
  | (OptionDecision & {
      kind: "mulligan";
    })
  | (IdsDecision & {
      kind: "bottomCards";
    });

/**
 * One option id, chosen from the ones a request offered.
 *
 * Shared by `priority` and `mulligan` for the same reason [`IdsDecision`] is
 * shared: they differ in what the engine does with the id, never in the shape
 * of the answer.
 */
export interface OptionDecision {
  /**
   * The id of the option taken.
   */
  option: string;
}
/**
 * Attack with these creatures (CR 508.1).
 */
export interface DeclareAttackersDecision {
  /**
   * One entry per attacking creature; an empty list attacks with nothing.
   */
  attackers: AttackerChoice[];
}
/**
 * One creature attacking one defender (MTG-17).
 */
export interface AttackerChoice {
  /**
   * The id of the attacking creature, as the request offered it.
   */
  attacker: string;
  /**
   * The id of who it attacks.
   */
  defender: string;
}
/**
 * Block like this (MTG-17).
 */
export interface DeclareBlockersDecision {
  /**
   * One entry per blocking creature.
   */
  blocks: BlockerChoice[];
}
/**
 * One creature blocking one attacker (MTG-17).
 */
export interface BlockerChoice {
  /**
   * The id of the attacker it blocks.
   */
  attacker: string;
  /**
   * The id of the blocking creature.
   */
  blocker: string;
}
/**
 * Divide combat damage like this (MTG-17).
 */
export interface AssignCombatDamageDecision {
  /**
   * How much damage each blocker is assigned, in the request's order.
   */
  assignments: DamageAssignment[];
}
/**
 * How much damage one creature is assigned (MTG-17).
 */
export interface DamageAssignment {
  /**
   * How much.
   */
  amount: number;
  /**
   * The id of the creature being assigned damage.
   */
  object: string;
}
/**
 * A list of option ids, in the order they were chosen.
 *
 * One struct for every decision that is "these ids, in this order": choosing
 * targets, modes, cards to discard, cards to bottom. They differ in what the
 * engine does with the list, never in its shape, and one type means one
 * validator.
 */
export interface IdsDecision {
  /**
   * The chosen ids, in order.
   */
  ids: string[];
}
/**
 * `{X}` is this (MTG-16).
 */
export interface ChooseXDecision {
  /**
   * The chosen value.
   */
  value: number;
}
/**
 * Cards in this order (M2).
 */
export interface ArrangeCardsDecision {
  /**
   * The ids that go elsewhere — the bottom of the library, or the graveyard.
   */
  rest: string[];
  /**
   * The ids that stay on top, topmost first.
   */
  top: string[];
}
/**
 * Yes or no (M2).
 */
export interface YesNoDecision {
  /**
   * The answer.
   */
  yes: boolean;
}
