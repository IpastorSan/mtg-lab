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
 * continuous effects, is the layer system's answer and arrives with it in M2.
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
 * Declare attackers (MTG-17).
 */
export interface DeclareAttackersRequest {
  /**
   * The creatures that could attack.
   */
  candidates: ObjectRef[];
  /**
   * Who they could attack.
   */
  defenders: PlayerId[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
}
/**
 * Declare blockers (MTG-17).
 */
export interface DeclareBlockersRequest {
  /**
   * What is attacking.
   */
  attackers: ObjectRef[];
  /**
   * The creatures that could block.
   */
  candidates: ObjectRef[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
}
/**
 * Divide an attacker's combat damage among its blockers (MTG-17).
 */
export interface AssignCombatDamageRequest {
  /**
   * How much damage there is to divide.
   */
  amount: number;
  /**
   * The creature dealing the damage.
   */
  attacker: ObjectRef;
  /**
   * Its blockers, in the order damage must be assigned.
   */
  blockers: ObjectRef[];
  /**
   * Who is being asked.
   */
  player: PlayerId;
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
