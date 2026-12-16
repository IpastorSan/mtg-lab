/* eslint-disable */
/**
 * GameEvent, generated from `mtg-engine schema` by `pnpm engine-client gen-types`.
 *
 * Do not edit: the Rust types in `engine/crates` are the original, and the
 * next generation overwrites whatever is here.
 */

/**
 * One thing that happened.
 *
 * `rename_all_fields` as well as `rename_all`: the variant names have always
 * been camelCase on the wire, and without the second attribute their *fields*
 * were not — an event read `starting_player` where every other engine type
 * reads `startingPlayer`, and a TypeScript pilot had to remember which half of
 * a message it was holding. One vocabulary, everywhere.
 *
 * The `JsonSchema` derive is the other half of that: `mtg-engine schema`
 * exports this enum as `gameEvent`, so `@mtg-lab/engine-client` generates a
 * discriminated union from it instead of hand-writing `{ kind, ...unknown }`
 * and hoping.
 */
export type GameEvent =
  | {
      kind: "gameStarted";
      /**
       * The seed everything random in this game follows from.
       */
      seed: string;
      /**
       * Who takes the first turn.
       */
      startingPlayer: PlayerId;
    }
  | {
      kind: "libraryShuffled";
      /**
       * Whose.
       */
      player: PlayerId;
    }
  | {
      /**
       * How many cards.
       */
      count: number;
      kind: "handDealt";
      /**
       * To whom.
       */
      player: PlayerId;
    }
  | {
      kind: "mulliganTaken";
      /**
       * Who.
       */
      player: PlayerId;
      /**
       * Their nth, counting from 1.
       */
      taken: number;
    }
  | {
      kind: "handKept";
      /**
       * Who.
       */
      player: PlayerId;
      /**
       * How many cards they must put on the bottom.
       */
      toBottom: number;
    }
  | {
      /**
       * How many.
       */
      count: number;
      kind: "cardsBottomed";
      /**
       * Whose.
       */
      player: PlayerId;
    }
  | {
      /**
       * Whose.
       */
      active: PlayerId;
      kind: "turnBegan";
      /**
       * Which.
       */
      number: number;
    }
  | {
      /**
       * Whose turn it is.
       */
      active: PlayerId;
      kind: "stepBegan";
      /**
       * Which.
       */
      step: Step;
    }
  | {
      kind: "stepEnded";
      /**
       * Which.
       */
      step: Step;
    }
  | {
      kind: "priorityPassed";
      /**
       * Who.
       */
      player: PlayerId;
    }
  | {
      kind: "manaPoolEmptied";
      /**
       * Whose.
       */
      player: PlayerId;
    }
  | {
      /**
       * Where it came from.
       */
      from: Zone;
      kind: "zoneChanged";
      /**
       * What moved, as it is now it has arrived.
       */
      object: ObjectRef;
      /**
       * Where it went.
       */
      to: Zone;
    }
  | {
      /**
       * The zone it was in.
       */
      from: Zone;
      kind: "ceasedToExist";
      /**
       * What, as it last was.
       */
      object: ObjectRef;
    }
  | {
      kind: "cardDrawn";
      /**
       * The card, in its new life in the hand.
       */
      object: ObjectRef;
      /**
       * Who drew it.
       */
      player: PlayerId;
    }
  | {
      kind: "drewFromEmptyLibrary";
      /**
       * Who.
       */
      player: PlayerId;
    }
  | {
      kind: "landPlayed";
      /**
       * The land, now on the battlefield.
       */
      object: ObjectRef;
      /**
       * Who played it.
       */
      player: PlayerId;
    }
  | {
      kind: "spellCast";
      /**
       * The spell on the stack.
       */
      object: ObjectRef;
      /**
       * Who cast it.
       */
      player: PlayerId;
    }
  | {
      /**
       * Which of its abilities.
       */
      index: number;
      kind: "abilityActivated";
      /**
       * Who activated it.
       */
      player: PlayerId;
      /**
       * The source.
       */
      source: ObjectRef;
    }
  | {
      /**
       * Which of its abilities.
       */
      index: number;
      kind: "abilityTriggered";
      /**
       * The source.
       */
      source: ObjectRef;
    }
  | {
      kind: "becameTarget";
      /**
       * The permanent that was chosen.
       */
      object: ObjectRef;
      /**
       * Who controls that spell or ability.
       */
      player: PlayerId;
      /**
       * The spell or ability that chose it.
       */
      source: ObjectRef;
    }
  | {
      kind: "resolved";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "countered";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "fizzled";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "tapped";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "untapped";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "manaAdded";
      /**
       * How much, in Scryfall symbol notation.
       */
      mana: string;
      /**
       * Whose pool.
       */
      player: PlayerId;
    }
  | {
      kind: "manaSpent";
      /**
       * How much, in Scryfall symbol notation.
       */
      mana: string;
      /**
       * Whose pool.
       */
      player: PlayerId;
    }
  | {
      /**
       * How much.
       */
      amount: number;
      kind: "playerDamaged";
      /**
       * Who took it.
       */
      player: PlayerId;
      /**
       * What dealt it.
       */
      source?: ObjectRef | null;
    }
  | {
      /**
       * How much.
       */
      amount: number;
      kind: "objectDamaged";
      /**
       * What took it.
       */
      object: ObjectRef;
      /**
       * What dealt it.
       */
      source?: ObjectRef | null;
    }
  | {
      /**
       * How much.
       */
      amount: number;
      kind: "lifeGained";
      /**
       * Who.
       */
      player: PlayerId;
    }
  | {
      /**
       * How much.
       */
      amount: number;
      kind: "lifeLost";
      /**
       * Who.
       */
      player: PlayerId;
    }
  | {
      kind: "cardDiscarded";
      /**
       * Which card, in the graveyard.
       */
      object: ObjectRef;
      /**
       * Who.
       */
      player: PlayerId;
    }
  | {
      kind: "cardMilled";
      /**
       * Which card, in the graveyard.
       */
      object: ObjectRef;
      /**
       * Who.
       */
      player: PlayerId;
    }
  | {
      /**
       * How many.
       */
      count: number;
      /**
       * Which kind, as the DSL spells it.
       */
      counter: CounterKind;
      kind: "countersAdded";
      /**
       * On what.
       */
      object: ObjectRef;
    }
  | {
      /**
       * How many.
       */
      count: number;
      /**
       * Which kind.
       */
      counter: CounterKind;
      kind: "countersRemoved";
      /**
       * From what.
       */
      object: ObjectRef;
    }
  | {
      /**
       * Who controls it.
       */
      controller: PlayerId;
      kind: "tokenCreated";
      /**
       * The token.
       */
      object: ObjectRef;
    }
  | {
      kind: "destroyed";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "sacrificed";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "died";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "exiled";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "attached";
      /**
       * What was attached.
       */
      object: ObjectRef;
      /**
       * To what.
       */
      to: ObjectRef;
    }
  | {
      kind: "unattached";
      /**
       * What came off.
       */
      object: ObjectRef;
    }
  | {
      /**
       * Who controls it now.
       */
      controller: PlayerId;
      kind: "controlChanged";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      /**
       * With what.
       */
      attackers: ObjectRef[];
      kind: "attackersDeclared";
      /**
       * Who attacked.
       */
      player: PlayerId;
    }
  | {
      /**
       * With what.
       */
      blockers: ObjectRef[];
      kind: "blockersDeclared";
      /**
       * Who blocked.
       */
      player: PlayerId;
    }
  | {
      kind: "becameBlocked";
      /**
       * What.
       */
      object: ObjectRef;
    }
  | {
      kind: "playerLost";
      /**
       * Who.
       */
      player: PlayerId;
      /**
       * Why.
       */
      reason: LossReason;
    }
  | {
      kind: "gameEnded";
      /**
       * How.
       */
      result: GameResult;
    };
/**
 * A seat at the table.
 */
export type PlayerId = number;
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
 * The zones of a game of Magic.
 */
export type Zone = "battlefield" | "hand" | "graveyard" | "library" | "exile" | "stack";
/**
 * The identity of one card, token, spell or ability in the game.
 *
 * Also its index into [`GameState::objects`].
 */
export type ObjectId = number;
/**
 * The kinds of counter the v0 engine knows about.
 *
 * The names are the ones printed on cards, so the compiler can copy them
 * straight out of the oracle text.
 */
export type CounterKind = "+1/+1" | "-1/-1" | "loyalty" | "charge" | "stun" | "shield" | "incubation";
/**
 * Why a player lost.
 */
export type LossReason = "lifeTotal" | "emptyLibrary" | "poison" | "concession" | "effect";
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
