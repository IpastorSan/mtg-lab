/* eslint-disable */
/**
 * PlayerView, generated from `mtg-engine schema` by `pnpm engine-client gen-types`.
 *
 * Do not edit: the Rust types in `engine/crates` are the original, and the
 * next generation overwrites whatever is here.
 */

/**
 * A seat at the table.
 */
export type PlayerId = number;
/**
 * The identity of one card, token, spell or ability in the game.
 *
 * Also its index into [`GameState::objects`].
 */
export type ObjectId = number;
/**
 * The card types.
 */
export type CardType =
  "artifact" | "battle" | "creature" | "enchantment" | "instant" | "kindred" | "land" | "planeswalker" | "sorcery";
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
 * When an action may be taken.
 */
export type Timing = "sorcery" | "instant";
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
 * A hand, redacted or not.
 */
export type HandView =
  | {
      /**
       * What is in it.
       */
      cards: CardView[];
      kind: "cards";
    }
  | {
      /**
       * How many cards.
       */
      count: number;
      kind: "hidden";
    };
/**
 * How the game ended.
 */
export type GameResult =
  | {
      kind: "winner";
      /**
       * The winner.
       */
      player: PlayerId;
      /**
       * Why.
       */
      reason: GameEndReason;
    }
  | {
      kind: "draw";
      /**
       * Why.
       */
      reason: GameEndReason;
    };
/**
 * Why a game ended.
 */
export type GameEndReason = "opponentLost" | "simultaneousLoss" | "turnLimit" | "effect";
/**
 * The steps of a turn, in the order they happen (CR 500s).
 */
export type Step =
  | "untap"
  | "upkeep"
  | "draw"
  | "precombatMain"
  | "beginningOfCombat"
  | "declareAttackers"
  | "declareBlockers"
  | "firstStrikeDamage"
  | "combatDamage"
  | "endOfCombat"
  | "postcombatMain"
  | "endStep"
  | "cleanup";

/**
 * The game as one player may see it.
 */
export interface PlayerView {
  /**
   * The battlefield, in the order permanents arrived.
   */
  battlefield: CardView[];
  /**
   * Who is attacking whom, while there is a combat.
   */
  combat?: CombatView | null;
  /**
   * Exile.
   */
  exile: CardView[];
  /**
   * What the game is waiting for, when it is waiting on *this* player.
   */
  pending?: DecisionRequest | null;
  /**
   * Every player, in seat order.
   */
  players: PlayerSummary[];
  /**
   * How the game ended, once it has.
   */
  result?: GameResult | null;
  /**
   * The stack, bottom first.
   */
  stack: CardView[];
  /**
   * Where in the turn the game is.
   */
  turn: TurnView;
  /**
   * The state version it was taken at; also its cache key.
   */
  version: number;
  /**
   * Whose view this is.
   */
  viewer: PlayerId;
}
/**
 * One object, as a player sees it.
 *
 * Printed characteristics only: what a card *currently* is, after counters and
 * continuous effects, is [`crate::layers::characteristics`]'s answer, and a
 * caller that wants it has the state and the index to ask with. What is here is
 * what a renderer can draw without a rules engine.
 */
export interface CardView {
  /**
   * Who controls it.
   */
  controller: PlayerId;
  /**
   * Damage marked on it.
   */
  damage: number;
  /**
   * The card's name, or its key if the index has never heard of it.
   */
  name: string;
  /**
   * A reference a decision can name.
   */
  object: ObjectRef;
  /**
   * Printed power, for creatures.
   */
  power?: string | null;
  /**
   * Whether it came under its controller's control this turn.
   */
  summoningSick: boolean;
  /**
   * Whether it is tapped.
   */
  tapped: boolean;
  /**
   * Whether it is a token.
   */
  token: boolean;
  /**
   * Printed toughness, for creatures.
   */
  toughness?: string | null;
  /**
   * The type line as printed.
   */
  typeLine: string;
  /**
   * Its card types, so a reader never has to read the type line for them.
   */
  types: CardType[];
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
 * A combat in progress, as everyone sees it.
 *
 * A projection and not [`crate::state::Combat`] itself: what is public about a
 * combat is who is attacking whom and what is blocking what, all of it
 * announced as it was declared. How an attacker has divided its damage while
 * the engine is still collecting the answers is combat's own bookkeeping, and
 * putting it on the wire would make every future field combat needs for itself
 * a breaking change to the client.
 */
export interface CombatView {
  /**
   * One entry per attacking creature.
   */
  attackers: AttackView[];
}
/**
 * One attacking creature, and what is in its way.
 */
export interface AttackView {
  /**
   * The attacking creature.
   */
  attacker: ObjectRef;
  /**
   * Whether it was blocked at all — which is not the same as having blockers
   * left, once one has died (CR 510.1a).
   */
  blocked: boolean;
  /**
   * What is blocking it, in the order the blocks were declared.
   */
  blockers: ObjectRef[];
  /**
   * The player it is attacking.
   */
  defender: PlayerId;
}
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
 * The request carries its answers, like every other one: `plans` are complete
 * payments, each a set of `options` that pays `remaining`, found by the same
 * solver the auto-tapper uses and checked by the same function payment uses
 * ([`crate::mana::plans_for`]). Which mana abilities cover a cost is
 * arithmetic, so a pilot picks a whole plan rather than assembling one, and an
 * answer copied out of `plans` is one the engine cannot refuse.
 *
 * The answer is still a list of ids, so the engine also takes any other set of
 * `options` that pays — a scenario's `decide` step names lands that way — and
 * refuses a set that does not, or that names one permanent twice.
 *
 * `plans` is never empty: when no set of the abilities on offer pays the cost,
 * the engine does not ask.
 */
export interface PayManaRequest {
  /**
   * The mana abilities they could activate.
   */
  options: Choice[];
  /**
   * Complete payments to choose from, each the ids out of `options` to
   * activate; at most [`crate::mana::MAX_PLANS`] of them.
   *
   * The first is the payment the auto-tapper would have made, when it found
   * one; the rest tap no permanent the payment does not need, one plan per
   * set of permanents, fewest sacrifices and fewest taps first.
   */
  plans: string[][];
  /**
   * Who is being asked.
   */
  player: PlayerId;
  /**
   * What the mana abilities still have to pay, in Scryfall symbol notation:
   * the cost less what the mana floating in this player's pool covers, since
   * floating mana pays first and needs no answer. The pool itself is on the
   * view, as [`crate::view::PlayerSummary::pool`].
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
/**
 * One player, as seen from a seat.
 */
export interface PlayerSummary {
  /**
   * Their graveyard, oldest first; public information.
   */
  graveyard: CardView[];
  /**
   * Their hand: the cards if it is yours, the count if it is not.
   */
  hand: HandView;
  /**
   * Whether they have lost.
   */
  hasLost: boolean;
  /**
   * Their seat.
   */
  id: PlayerId;
  /**
   * How many cards are in their library. The order is nobody's business.
   */
  library: number;
  /**
   * The top card of their library, in your own summary only, while a
   * static ability lets you look at it or cast from it.
   */
  libraryTop?: CardView | null;
  /**
   * Life total.
   */
  life: number;
  /**
   * How many mulligans they took.
   */
  mulligans: number;
  /**
   * Their name.
   */
  name: string;
  /**
   * Poison counters.
   */
  poison: number;
  /**
   * The mana floating in their pool, in Scryfall symbol notation
   * (`"{G}{G}{C}"`); left out while the pool is empty, which is almost
   * always. Shown for every player, and on the view rather than
   * on one request so that any prompt — a priority as much as a `payMana` —
   * can say what is floating.
   */
  pool?: string;
}
/**
 * Where in the turn the game is.
 */
export interface TurnView {
  /**
   * Whose turn.
   */
  active: PlayerId;
  /**
   * How many they may still play, so a renderer never has to do the
   * subtraction and get the house rules wrong.
   */
  landDropsRemaining: number;
  /**
   * How many lands the active player has played this turn.
   */
  landsPlayed: number;
  /**
   * Turn number.
   */
  number: number;
  /**
   * Who has priority.
   */
  priority?: PlayerId | null;
  /**
   * Which step.
   */
  step: Step;
}
