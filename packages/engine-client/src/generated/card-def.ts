/* eslint-disable */
/**
 * CardDef, generated from `mtg-engine schema` by `pnpm engine-client gen-types`.
 *
 * Do not edit: the Rust types in `engine/crates` are the original, and the
 * next generation overwrites whatever is here.
 */

/**
 * One ability of a card.
 *
 * Every variant carries the oracle `text` it was compiled from. That is what
 * makes a mis-compiled card reviewable: the text and its translation sit next
 * to each other in the file.
 */
export type Ability =
  | {
      /**
       * The keyword, with its parameter where it has one.
       */
      keyword: Keyword;
      kind: "keyword";
      /**
       * The oracle line, e.g. `"Flying"`.
       */
      text: string;
    }
  | {
      /**
       * Costs paid on top of the mana cost, such as "as an additional cost, discard a card".
       */
      additionalCosts?: Cost[];
      /**
       * What happens on resolution, in order.
       */
      effects: Effect[];
      kind: "spell";
      /**
       * The choices made as the spell is cast.
       */
      targets?: TargetSpec[];
      /**
       * The oracle text this was compiled from.
       */
      text: string;
    }
  | {
      /**
       * What activating it costs.
       */
      costs: Cost[];
      /**
       * What happens on resolution, in order.
       */
      effects: Effect[];
      /**
       * Whether it is a mana ability — one that produces mana, targets nothing
       * and therefore never uses the stack (CR 605).
       */
      isManaAbility?: boolean;
      kind: "activated";
      /**
       * The choices made as it is activated.
       */
      targets?: TargetSpec[];
      /**
       * The oracle text this was compiled from.
       */
      text: string;
    }
  | {
      kind: "triggered";
      /**
       * The oracle text this was compiled from.
       */
      text: string;
    }
  | {
      /**
       * When set, the rule applies only while this holds.
       */
      condition?: Condition | null;
      /**
       * The rule it imposes.
       */
      effect: StaticEffect;
      kind: "static";
      /**
       * The oracle text this was compiled from.
       */
      text: string;
    }
  | {
      kind: "replacement";
      /**
       * The oracle text this was compiled from.
       */
      text: string;
    }
  | {
      kind: "unsupported";
      /**
       * What would be needed to support it.
       */
      proposal?: Proposal | null;
      /**
       * Why, in one line: which verb or shape was missing.
       */
      reason: string;
      /**
       * The oracle text that could not be compiled.
       */
      text: string;
    };
/**
 * A keyword ability the engine implements natively.
 *
 * Most are flags combat and legality code reads. The last four carry a
 * parameter, which is the only reason this is a tagged enum rather than a
 * string.
 */
export type Keyword =
  | {
      kind: "flying";
    }
  | {
      kind: "reach";
    }
  | {
      kind: "menace";
    }
  | {
      kind: "defender";
    }
  | {
      kind: "vigilance";
    }
  | {
      kind: "haste";
    }
  | {
      kind: "trample";
    }
  | {
      kind: "firstStrike";
    }
  | {
      kind: "doubleStrike";
    }
  | {
      kind: "deathtouch";
    }
  | {
      kind: "lifelink";
    }
  | {
      kind: "indestructible";
    }
  | {
      kind: "hexproof";
    }
  | {
      kind: "flash";
    }
  | {
      kind: "enchant";
      /**
       * The permanents this Aura may enchant, e.g. "creature".
       */
      selector: ObjectSelector;
    }
  | {
      /**
       * The activation cost, paid at sorcery speed.
       */
      cost: Cost[];
      kind: "equip";
    }
  | {
      /**
       * What kicking it costs; whether it was paid is readable as a condition.
       */
      cost: Cost[];
      kind: "kicker";
    }
  | {
      /**
       * The tax; the targeting spell or ability is countered unless it is paid.
       */
      cost: Cost[];
      kind: "ward";
    };
/**
 * One thing an ability points at.
 */
export type Ref =
  | {
      kind: "self";
    }
  | {
      kind: "controller";
    }
  | {
      kind: "opponent";
    }
  | {
      kind: "eachPlayer";
    }
  | {
      kind: "eachOpponent";
    }
  | {
      /**
       * Zero-based index into the ability's `targets`; validation checks it exists.
       */
      index: number;
      kind: "target";
    }
  | {
      /**
       * Zero-based index into the ability's `targets`; validation checks it exists.
       */
      index: number;
      kind: "targetController";
    }
  | {
      kind: "triggered";
      /**
       * The name the trigger gave it, such as `"source"` or `"attacker"`.
       */
      var: string;
    }
  | {
      kind: "enchanted";
    }
  | {
      kind: "equipped";
    }
  | {
      kind: "var";
      /**
       * The name the binding effect gave it.
       */
      name: string;
    };
/**
 * The five colors, spelled with their Scryfall letters.
 */
export type Color = "W" | "U" | "B" | "R" | "G";
/**
 * Which players something applies to.
 */
export type PlayerSelector =
  | {
      kind: "you";
    }
  | {
      kind: "opponent";
    }
  | {
      kind: "eachPlayer";
    }
  | {
      kind: "eachOpponent";
    }
  | {
      /**
       * Zero-based index into the ability's `targets`; validation checks it exists.
       */
      index: number;
      kind: "target";
    };
/**
 * The comparison operators.
 */
export type CompareOp = "eq" | "ne" | "lt" | "le" | "gt" | "ge";
/**
 * A number the engine computes when the ability resolves.
 */
export type Amount =
  | {
      kind: "const";
      /**
       * The number itself.
       */
      value: number;
    }
  | {
      kind: "x";
    }
  | {
      kind: "var";
      /**
       * The name the binding effect gave it.
       */
      name: string;
    }
  | {
      kind: "count";
      /**
       * The objects to count, for example "creatures you control".
       */
      of: ObjectSelector;
    }
  | {
      /**
       * Which counters to count.
       */
      counter: CounterKind;
      kind: "countersOn";
      /**
       * The object whose counters are being counted.
       */
      object: Ref;
    }
  | {
      kind: "powerOf";
      /**
       * The object to read power from.
       */
      object: Ref;
    }
  | {
      kind: "life";
      /**
       * Whose life total to read.
       */
      player: Ref;
    }
  | {
      kind: "handSize";
      /**
       * Whose hand to count.
       */
      player: Ref;
    }
  | {
      kind: "triggered";
      /**
       * The name the trigger gave the captured value, such as `"damage"`.
       */
      var: string;
    }
  | {
      kind: "add";
      /**
       * The left operand.
       */
      left: Amount;
      /**
       * The right operand.
       */
      right: Amount;
    }
  | {
      kind: "sub";
      /**
       * The left operand.
       */
      left: Amount;
      /**
       * The right operand.
       */
      right: Amount;
    }
  | {
      kind: "mul";
      /**
       * The left operand.
       */
      left: Amount;
      /**
       * The right operand.
       */
      right: Amount;
    }
  | {
      kind: "max";
      /**
       * The left operand.
       */
      left: Amount;
      /**
       * The right operand.
       */
      right: Amount;
    }
  | {
      kind: "min";
      /**
       * The left operand.
       */
      left: Amount;
      /**
       * The right operand.
       */
      right: Amount;
    }
  | {
      kind: "half";
      /**
       * The amount to halve.
       */
      of: Amount;
      /**
       * Which way to round, because Magic never leaves that implicit.
       */
      round: Rounding;
    };
/**
 * The kinds of counter the v0 engine knows about.
 *
 * The names are the ones printed on cards, so the compiler can copy them
 * straight out of the oracle text.
 */
export type CounterKind = "+1/+1" | "-1/-1" | "loyalty" | "charge" | "stun" | "shield";
/**
 * Which way a division rounds.
 */
export type Rounding = "up" | "down";
/**
 * The card types.
 */
export type CardType =
  "artifact" | "battle" | "creature" | "enchantment" | "instant" | "kindred" | "land" | "planeswalker" | "sorcery";
/**
 * The zones of a game of Magic.
 */
export type Zone = "battlefield" | "hand" | "graveyard" | "library" | "exile" | "stack";
/**
 * One component of a cost.
 */
export type Cost =
  | {
      kind: "mana";
      /**
       * The symbols, e.g. `"{2}{B}"`.
       */
      mana: string;
    }
  | {
      kind: "tap";
    }
  | {
      kind: "sacrifice";
      /**
       * What is sacrificed; `self` is the common case ("Sacrifice this token").
       */
      what: Ref;
    }
  | {
      /**
       * How much life.
       */
      amount: Amount;
      kind: "payLife";
    }
  | {
      /**
       * How many cards.
       */
      amount: Amount;
      kind: "discard";
      /**
       * What the discarded cards have to be; any card when absent.
       */
      selector?: ObjectSelector | null;
    };
/**
 * One thing that happens when an ability resolves.
 */
export type Effect =
  | {
      /**
       * How much.
       */
      amount: Amount;
      kind: "dealDamage";
      /**
       * What is dealt damage.
       */
      target: Ref;
    }
  | {
      kind: "destroy";
      /**
       * What is destroyed.
       */
      target: Ref;
    }
  | {
      /**
       * How long it lasts.
       */
      duration: Duration;
      kind: "pumpPt";
      /**
       * Power change; negative shrinks.
       */
      power: Amount;
      /**
       * What is pumped.
       */
      target: Ref;
      /**
       * Toughness change; negative shrinks.
       */
      toughness: Amount;
    }
  | {
      /**
       * How much.
       */
      amount: Amount;
      kind: "gainLife";
      /**
       * Who gains it.
       */
      player: Ref;
    }
  | {
      /**
       * How much.
       */
      amount: Amount;
      kind: "loseLife";
      /**
       * Who loses it.
       */
      player: Ref;
    }
  | {
      /**
       * How many cards.
       */
      amount: Amount;
      kind: "draw";
      /**
       * Who draws.
       */
      player: Ref;
    }
  | {
      kind: "tap";
      /**
       * What is tapped.
       */
      target: Ref;
    }
  | {
      kind: "untap";
      /**
       * What is untapped.
       */
      target: Ref;
    }
  | {
      /**
       * Who gets them.
       */
      controller: Ref;
      /**
       * How many.
       */
      count: Amount;
      kind: "createToken";
      /**
       * The key of the token definition, e.g. `"token:food"`.
       *
       * Tokens are hand-written [`crate::card::CardDef`]s in `data/tokens/`, not
       * something the compiler invents, so that "a Food token" means exactly one
       * thing across every card that makes one.
       */
      token: string;
    }
  | {
      /**
       * What decides the branch.
       */
      condition: Condition;
      kind: "if";
      /**
       * What happens when it does not; nothing when absent.
       */
      otherwise?: Effect[];
      /**
       * What happens when it holds.
       */
      then: Effect[];
    };
/**
 * How long a continuous effect created during resolution lasts.
 *
 * No variant carries data, so this one is *not* tagged: it is a plain JSON
 * string (`"endOfTurn"`). Tagging it would only add a `kind` wrapper around a
 * word, and the engine never does anything with a duration but compare it.
 */
export type Duration =
  "endOfTurn" | "yourNextTurn" | "permanent" | "whileAttached" | "whileSourceOnBattlefield" | "thisTurn";
/**
 * Something the engine can check about the current game state.
 */
export type Condition =
  | {
      kind: "compare";
      /**
       * The left-hand amount.
       */
      left: Amount;
      /**
       * How to compare the two.
       */
      op: CompareOp;
      /**
       * The right-hand amount.
       */
      right: Amount;
    }
  | {
      kind: "exists";
      /**
       * What has to exist.
       */
      selector: ObjectSelector;
    }
  | {
      kind: "wasKicked";
    }
  | {
      kind: "isYourTurn";
    }
  | {
      /**
       * The condition being negated.
       */
      condition: Condition;
      kind: "not";
    }
  | {
      /**
       * The conditions, all of which must hold.
       */
      conditions: Condition[];
      kind: "and";
    }
  | {
      /**
       * The conditions, one of which must hold.
       */
      conditions: Condition[];
      kind: "or";
    };
/**
 * One choice a player makes when putting a spell or ability on the stack.
 *
 * The order of these in an ability's `targets` is the order the player is asked
 * in, and it is the index [`Ref::Target`] uses; an ability that needs two
 * choices lists two of them.
 */
export type TargetSpec =
  | {
      kind: "object";
      /**
       * What the chosen object has to be.
       */
      selector: ObjectSelector;
    }
  | {
      kind: "player";
      /**
       * Which players are legal choices.
       */
      who: PlayerSelector;
    }
  | {
      kind: "any";
    };
/**
 * A rule a static ability imposes while it applies.
 */
export type StaticEffect =
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "modifyPt";
      /**
       * Added to power; negative shrinks.
       */
      power: Amount;
      /**
       * Added to toughness; negative shrinks.
       */
      toughness: Amount;
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      /**
       * The keywords they gain.
       */
      keywords: Keyword[];
      kind: "grantKeywords";
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "cantAttack";
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "cantBlock";
    };
/**
 * What a static ability applies to.
 *
 * A static ability is the one place where "one object" and "every object like
 * this" are equally common — Pacifism stops the creature it enchants, an anthem
 * pumps a whole team — so it takes either.
 */
export type Affected =
  | {
      kind: "object";
      /**
       * The object in question.
       */
      object: Ref;
    }
  | {
      kind: "matching";
      /**
       * What the affected objects have to be.
       */
      selector: ObjectSelector;
    };
/**
 * The supertypes.
 */
export type Supertype = "basic" | "legendary" | "snow" | "world";
/**
 * How well the engine can play a given card.
 *
 * Recorded per card in `data/cards/support.json`, which the deck builder
 * filters on so a deck can never contain something the engine would choke on.
 */
export type SupportStatus = "supported" | "partial" | "unsupported" | "needs-review";

/**
 * Everything the engine knows about one card.
 *
 * Tokens use this same type — a Food token is a `CardDef` whose key is
 * `token:food` — because a token on the battlefield is an object with
 * characteristics and abilities like any other, and one type means one
 * interpreter rather than two that drift apart.
 */
export interface CardDef {
  /**
   * What the card does, in printed order.
   */
  abilities: Ability[];
  /**
   * The Scryfall `oracle_id`, or `token:<slug>` for a token definition.
   */
  key: string;
  /**
   * Where this file came from, for cache invalidation and review.
   */
  meta: Meta;
  /**
   * The card name, exactly as printed.
   */
  name: string;
  /**
   * The printed characteristics, copied from Scryfall and never invented.
   */
  printed: Printed;
  /**
   * How much of the card the engine can actually play.
   */
  support: Support;
}
/**
 * A set of objects, described by what is true of them.
 *
 * Every field is optional and all of them must hold, so `{}` matches every
 * object in the game and each field you add narrows it. That is what keeps the
 * vocabulary finite: "creatures you control", "tapped artifacts" and "other
 * Goblins" are all the same shape with different fields filled in.
 */
export interface ObjectSelector {
  /**
   * Something it must be attached to.
   */
  attachedTo?: Ref | null;
  /**
   * Whether it is attacking.
   */
  attacking?: boolean | null;
  /**
   * Colors it must all be.
   */
  colors?: Color[];
  /**
   * Who controls it.
   */
  controller?: PlayerSelector | null;
  /**
   * Whether it came under its controller's control this turn.
   */
  enteredThisTurn?: boolean | null;
  /**
   * Keywords it must all have.
   */
  keywords?: Keyword[];
  /**
   * A comparison its mana value must satisfy.
   */
  manaValue?: Comparison | null;
  /**
   * The exact card name it must have.
   */
  named?: string | null;
  /**
   * `true` excludes the source itself — the "other" in "other creatures you control".
   */
  other?: boolean | null;
  /**
   * A comparison its power must satisfy.
   */
  power?: Comparison | null;
  /**
   * Subtypes it must all have, spelled as Scryfall spells them ("Goblin").
   */
  subtypes?: string[];
  /**
   * Whether it is tapped.
   */
  tapped?: boolean | null;
  /**
   * Whether it is a token.
   */
  token?: boolean | null;
  /**
   * A comparison its toughness must satisfy.
   */
  toughness?: Comparison | null;
  /**
   * Card types it must all have.
   */
  types?: CardType[];
  /**
   * A kind of counter it must have at least one of.
   */
  withCounters?: CounterKind | null;
  /**
   * Where the object is. Defaults to the battlefield when the engine needs one.
   */
  zone?: Zone | null;
}
/**
 * A comparison an `ObjectSelector` or a condition applies to a number.
 *
 * The compared-against amount is boxed because the types are mutually
 * recursive — "creatures with power greater than the number of Goblins you
 * control" is an `Amount` inside a selector inside an `Amount` — and Rust wants
 * one pointer somewhere in that loop so the size is finite.
 */
export interface Comparison {
  /**
   * How to compare.
   */
  op: CompareOp;
  /**
   * What to compare against.
   */
  value: Amount;
}
/**
 * A proposed addition to the DSL, written by whatever failed to compile a card.
 */
export interface Proposal {
  /**
   * What it would do.
   */
  description: string;
  /**
   * A sketch of the parameters it would take. Free-form JSON: it is a
   * suggestion for a human, not something the engine ever executes.
   */
  exampleParams: {
    [k: string]: unknown;
  };
  /**
   * The verb or variant being proposed, e.g. `"exile"`.
   */
  name: string;
}
/**
 * Where a compiled card came from.
 *
 * This is the cache key of the compiler: change the schema, the prompt or the
 * oracle text and the card is recompiled instead of quietly kept.
 */
export interface Meta {
  /**
   * Version of the compiler that produced this file.
   */
  compilerVersion: string;
  /**
   * The model that compiled it; absent when a human or the fast path did.
   */
  model?: string | null;
  /**
   * The [`crate::SCHEMA_VERSION`] this file was written against.
   */
  schemaVersion: number;
  /**
   * Hash of the Scryfall data it was compiled from.
   */
  sourceHash: string;
}
/**
 * The printed characteristics of a card.
 *
 * Every field here comes from the Scryfall cache. The LLM compiler reads this
 * half and writes the `abilities` half; nothing it produces is ever allowed to
 * land in here, because a hallucinated mana cost would silently change the
 * game rather than merely break a card.
 */
export interface Printed {
  /**
   * Colors of the card.
   */
  colors?: Color[];
  /**
   * Printed starting loyalty, for planeswalkers.
   */
  loyalty?: string | null;
  /**
   * The mana cost in Scryfall symbol notation; absent for lands and tokens.
   */
  manaCost?: string | null;
  /**
   * The mana value (converted mana cost).
   */
  manaValue: number;
  /**
   * The oracle text, newlines and all. The abilities are a translation of it.
   */
  oracleText: string;
  /**
   * Printed power, as printed: `"2"`, but also `"*"`.
   */
  power?: string | null;
  /**
   * Subtypes as Scryfall spells them, e.g. `"Aura"`, `"Angel"`.
   */
  subtypes?: string[];
  /**
   * Supertypes, e.g. legendary.
   */
  supertypes?: Supertype[];
  /**
   * Printed toughness, as printed.
   */
  toughness?: string | null;
  /**
   * The full type line as printed, e.g. `"Enchantment — Aura"`.
   */
  typeLine: string;
  /**
   * Card types.
   */
  types: CardType[];
}
/**
 * How much of a card the engine can actually play.
 */
export interface Support {
  /**
   * Why, when it is not `supported`: one line per missing piece.
   */
  reasons?: string[];
  /**
   * The verdict.
   */
  status: SupportStatus;
}
