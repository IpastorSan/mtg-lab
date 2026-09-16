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
export type ChoosePurpose = "discard" | "sacrifice" | "search" | "reveal" | "return" | "exile";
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
   *
   * Not redacted, because none of it is hidden: attackers and blocks are
   * announced to everybody as they are declared.
   */
  combat?: Combat | null;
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
 * What is attacking what this turn, and how the damage has been divided.
 *
 * The rules that fill this in live in [`crate::combat`]; the shape lives here
 * because it is state, and everything a game is at one instant is in
 * [`GameState`].
 */
export interface Combat {
  /**
   * Who is attacking, and whom.
   */
  attackers: Attack[];
  /**
   * Who is blocking what.
   */
  blocks: Block[];
  /**
   * How each creature's controller has divided its combat damage, while a
   * damage step is collecting the answers; emptied once it is dealt.
   */
  damageAssigned?: AssignedDamage[];
}
/**
 * One attacking creature and its defender.
 */
export interface Attack {
  /**
   * The attacking creature.
   */
  attacker: ObjectRef;
  /**
   * Whether anything blocked it (CR 509.1h).
   *
   * Not the same question as "is anything blocking it now": a creature whose
   * blockers all died to first strike stays *blocked* and deals no combat
   * damage (CR 510.1a), which is a fact about the declaration and cannot be
   * read off the list of blocks that are left.
   */
  blocked?: boolean;
  /**
   * The player being attacked; planeswalkers and battles come later.
   */
  defender: PlayerId;
}
/**
 * One blocking creature and what it blocks.
 */
export interface Block {
  /**
   * The creature it blocks.
   */
  attacker: ObjectRef;
  /**
   * The blocking creature.
   */
  blocker: ObjectRef;
}
/**
 * How one creature's combat damage has been divided up (CR 510.1c).
 *
 * Parked on the state rather than held in a local, because dividing damage can
 * be a question for a player and everything the engine is in the middle of has
 * to survive being serialised — see [`crate::frames`].
 */
export interface AssignedDamage {
  /**
   * The creature dealing it.
   */
  source: ObjectRef;
  /**
   * How much each creature is assigned.
   */
  toCreatures: DamagePortion[];
  /**
   * How much is assigned to the player being attacked — an unblocked
   * attacker's whole power, or what tramples over (CR 702.19b).
   */
  toPlayer: number;
}
/**
 * One creature's share of an attacker's combat damage.
 */
export interface DamagePortion {
  /**
   * How much.
   */
  amount: number;
  /**
   * Who takes it.
   */
  object: ObjectRef;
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
 */
export interface PayManaRequest {
  /**
   * The mana abilities they could activate.
   */
  options: Choice[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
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
