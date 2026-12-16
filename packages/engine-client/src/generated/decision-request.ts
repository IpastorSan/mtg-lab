/* eslint-disable */
/**
 * DecisionRequest, generated from `mtg-engine schema` by `pnpm engine-client gen-types`.
 *
 * Do not edit: the Rust types in `engine/crates` are the original, and the
 * next generation overwrites whatever is here.
 */

/**
 * A question the engine is waiting on.
 */
export type DecisionRequest =
  | (PriorityRequest & {
      kind: "priority";
    })
  | (DeclareAttackersRequest & {
      kind: "declareAttackers";
    })
  | (DeclareBlockersRequest & {
      kind: "declareBlockers";
    })
  | (AssignCombatDamageRequest & {
      kind: "assignCombatDamage";
    })
  | (ChooseTargetsRequest & {
      kind: "chooseTargets";
    })
  | (ChooseModeRequest & {
      kind: "chooseMode";
    })
  | (ChooseXRequest & {
      kind: "chooseX";
    })
  | (PayAdditionalRequest & {
      kind: "payAdditional";
    })
  | (PayManaRequest & {
      kind: "payMana";
    })
  | (ChooseCardsRequest & {
      kind: "chooseCards";
    })
  | (ArrangeCardsRequest & {
      kind: "arrangeCards";
    })
  | (YesNoRequest & {
      kind: "yesNo";
    })
  | (OrderTriggersRequest & {
      kind: "orderTriggers";
    })
  | (MulliganRequest & {
      kind: "mulligan";
    })
  | (BottomCardsRequest & {
      kind: "bottomCards";
    });
/**
 * What kind of action an option on a priority request is.
 */
export type ActionKind = "pass" | "land" | "cast" | "activate";
/**
 * The identity of one card, token, spell or ability in the game.
 *
 * Also its index into [`GameState::objects`].
 */
export type ObjectId = number;
/**
 * When an action may be taken.
 */
export type Timing = "sorcery" | "instant";
/**
 * A seat at the table.
 */
export type PlayerId = number;
/**
 * Why a player is being asked to pick cards.
 */
export type ChoosePurpose =
  "discard" | "sacrifice" | "search" | "reveal" | "return" | "exile" | "removeCounters" | "pile";
/**
 * What an arrangement is for.
 */
export type ArrangePurpose = "scry" | "surveil" | "order";

/**
 * You have priority: act or pass.
 */
export interface PriorityRequest {
  /**
   * Everything they may do, `pass` always among them.
   */
  options: ActionOption[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
}
/**
 * One thing a player may do with priority.
 */
export interface ActionOption {
  /**
   * Its mana cost as printed, when it has one.
   */
  cost?: string | null;
  /**
   * The stable id an answer names, e.g. `"land:17"`.
   */
  id: string;
  /**
   * What sort of action it is.
   */
  kind: ActionKind;
  /**
   * Whether taking it will ask for targets next.
   */
  needsTargets: boolean;
  /**
   * The object it would play, cast or activate; absent for `pass`.
   */
  object?: ObjectId | null;
  /**
   * A line a renderer or a model reads.
   */
  text: string;
  /**
   * When it may be taken.
   */
  timing: Timing;
}
/**
 * Declare attackers (CR 508.1).
 *
 * The request carries the answer: every creature that may legally attack, and
 * for each of them everyone it may legally attack. A pilot never has to know
 * what defender, summoning sickness or an aura do — and the engine is bound by
 * what it offered, because [`crate::advance::legality_of`] checks an answer
 * against this list and nothing else.
 */
export interface DeclareAttackersRequest {
  /**
   * One entry per creature that could attack; attacking with none is legal.
   */
  candidates: AttackerOption[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
}
/**
 * One creature that could attack, and who it could attack (CR 508.1).
 */
export interface AttackerOption {
  /**
   * The creature, as `"card:<id>"`.
   */
  attacker: Choice;
  /**
   * Who it may attack, as `"player:<seat>"`.
   */
  defenders: Choice[];
  /**
   * Whether it *must* attack if it can (CR 508.1d).
   *
   * On the request rather than left to the engine to enforce silently: a
   * pilot that can see the requirement can satisfy it, and a pilot that
   * ignores it is told which creature it forgot.
   */
  mustAttack?: boolean;
}
/**
 * One thing a player may choose, and how to describe it.
 *
 * The `{ id, text }` pair every list of choices is made of: the id is what an
 * answer names, the text is what a renderer or a model reads.
 */
export interface Choice {
  /**
   * The stable id an answer names.
   */
  id: string;
  /**
   * A line a renderer or a model reads, e.g. `"Play Forest"`.
   */
  text: string;
}
/**
 * Declare blockers (CR 509.1).
 */
export interface DeclareBlockersRequest {
  /**
   * One entry per attacking creature; blocking with nothing is legal.
   */
  attackers: BlockerOption[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
}
/**
 * One attacking creature and what may block it (CR 509.1b).
 */
export interface BlockerOption {
  /**
   * The attacker, as `"card:<id>"`.
   */
  attacker: Choice;
  /**
   * The creatures that may block it, as `"card:<id>"`; evasion has already
   * been applied, so anything listed here is a legal block.
   */
  blockers: Choice[];
  /**
   * How many creatures must block it together if any do — two for menace
   * (CR 702.110b), one otherwise.
   */
  minBlockers: number;
}
/**
 * Divide one creature's combat damage (CR 510.1c).
 *
 * Only asked when the division is a real choice: two or more blockers, or
 * trample. One blocker and no trample is assigned everything without anybody
 * being asked.
 */
export interface AssignCombatDamageRequest {
  /**
   * How much damage there is to divide; the answer must use all of it.
   */
  amount: number;
  /**
   * The creature dealing the damage, as `"card:<id>"`.
   */
  attacker: Choice;
  /**
   * Everything blocking it, and what counts as lethal damage on each.
   */
  blockers: DamageOption[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * The player the excess may be assigned to, when the attacker has trample
   * (CR 702.19b), as `"player:<seat>"`; absent when it has not.
   */
  trampleTo?: Choice | null;
}
/**
 * One creature combat damage may be assigned to (CR 510.1c).
 */
export interface DamageOption {
  /**
   * What counts as lethal damage on it right now: its remaining toughness,
   * or 1 if the damage comes from a source with deathtouch (CR 702.2b).
   * Only trample has to respect this — without it the division is free.
   */
  lethal: number;
  /**
   * The creature, as `"card:<id>"`.
   */
  object: Choice;
}
/**
 * Choose the targets of a spell or ability (MTG-16).
 */
export interface ChooseTargetsRequest {
  /**
   * Which of the source's target slots this is.
   */
  index: number;
  /**
   * The legal choices.
   */
  legal: Choice[];
  /**
   * How many may be chosen, at most.
   */
  max: number;
  /**
   * How many must be chosen, at least.
   */
  min: number;
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * What is asking.
   */
  source: ObjectRef;
}
/**
 * A reference to an object *as it was*, per CR 400.7.
 *
 * Holding one of these and finding [`GameState::resolve`] return `None` is the
 * normal way a spell learns its target left the battlefield.
 */
export interface ObjectRef {
  /**
   * Which object.
   */
  id: ObjectId;
  /**
   * The zone-change counter it had when this reference was taken.
   */
  zcc: number;
}
/**
 * Choose which modes a modal spell uses (MTG-16).
 */
export interface ChooseModeRequest {
  /**
   * How many may be chosen, at most.
   */
  max: number;
  /**
   * How many must be chosen, at least.
   */
  min: number;
  /**
   * The modes.
   */
  options: Choice[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * What is asking.
   */
  source: ObjectRef;
}
/**
 * Choose a value for `{X}` (MTG-16).
 */
export interface ChooseXRequest {
  /**
   * The largest value they can pay for.
   */
  max: number;
  /**
   * The smallest legal value.
   */
  min: number;
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * What is asking.
   */
  source: ObjectRef;
}
/**
 * Choose whether to pay an optional additional cost (MTG-16).
 */
export interface PayAdditionalRequest {
  /**
   * The costs on offer, e.g. a kicker.
   */
  options: Choice[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * What is asking.
   */
  source: ObjectRef;
}
/**
 * Pay a mana cost by hand (MTG-16).
 *
 * The request carries the answer, like every other one: `payable` is a subset
 * of `options` that does pay `remaining`, worked out by the same solver the
 * auto-tapper uses ([`crate::mana::plan_for`]). Which mana abilities cover a
 * cost is arithmetic, and it used to be the one thing the protocol left to the
 * pilot — so a pilot with nothing to say tapped *everything* it was offered and
 * let the overpay float away. Now it answers `payable`, and a pilot that wants
 * different lands still has the whole `options` list to choose from, which is
 * the only reason this question is ever asked by hand.
 *
 * `payable` is empty exactly when the solver could find no payment at all. The
 * engine asks anyway then, because its solver is a greedy that is allowed to
 * refuse a cost it could in principle pay, and a pilot that can see further is
 * the escape hatch — but it is no longer promising an answer it does not have.
 */
export interface PayManaRequest {
  /**
   * The mana abilities they could activate.
   */
  options: Choice[];
  /**
   * The ids, out of `options`, of one set of abilities that pays the cost.
   *
   * Empty only when the solver found no payment; see the type's own docs.
   */
  payable: string[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * The mana already floating in this player's pool, in the same notation.
   *
   * It pays first and needs no answer, so the abilities named below only have
   * to cover what `remaining` asks for beyond it. Nothing else shows a pilot
   * its own pool — a [`crate::view::PlayerView`] does not carry one — so an
   * answer worked out without this would be guessing at the arithmetic.
   */
  pool: string;
  /**
   * What is left to pay, in Scryfall symbol notation.
   */
  remaining: string;
  /**
   * What is being paid for.
   */
  source: ObjectRef;
}
/**
 * Choose cards from a set (MTG-16/M2).
 */
export interface ChooseCardsRequest {
  /**
   * What they may choose from.
   */
  choices: Choice[];
  /**
   * How many may be chosen, at most.
   */
  max: number;
  /**
   * How many must be chosen, at least.
   */
  min: number;
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * Why.
   */
  purpose: ChoosePurpose;
}
/**
 * Put a set of cards in an order (M2).
 */
export interface ArrangeCardsRequest {
  /**
   * The cards being arranged, as they are now.
   */
  cards: Choice[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * What the arrangement is for.
   */
  purpose: ArrangePurpose;
}
/**
 * Answer a yes/no question (M2).
 */
export interface YesNoRequest {
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * The question, as a renderer would show it.
   */
  question: string;
  /**
   * What is asking, when something is.
   */
  source?: ObjectRef | null;
}
/**
 * Put several of your triggers on the stack in an order (M2).
 */
export interface OrderTriggersRequest {
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * The triggers, in the order they went off.
   */
  triggers: Choice[];
}
/**
 * Keep this opening hand or take a mulligan.
 */
export interface MulliganRequest {
  /**
   * How many cards they would end up keeping if they mulligan now; `None`
   * when there is no mulligan left to take.
   *
   * The London mulligan draws a fresh seven every time and taxes the *keep*
   * (CR 103.5), so "how many have I taken" and "how big will my hand be" are
   * two different numbers and only the engine knows the second one — it is
   * the starting hand size less the mulligans, and the starting hand size is
   * a dial ([`crate::state::GameRules`]). A renderer working it out from
   * `taken` and a hard-coded seven is a prompt describing a different game
   * from the one being played.
   */
  downTo?: number | null;
  /**
   * The hand they are looking at.
   */
  hand: Choice[];
  /**
   * `keep`, and `mulligan` while one is left to take.
   */
  options: Choice[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * How many mulligans they have already taken.
   */
  taken: number;
}
/**
 * Put cards from your hand on the bottom of your library.
 */
export interface BottomCardsRequest {
  /**
   * Their hand.
   */
  choices: Choice[];
  /**
   * Exactly how many cards they must put back.
   */
  count: number;
  /**
   * Who is being asked.
   */
  player: PlayerId;
}
