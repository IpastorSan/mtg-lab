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
       * What happens on resolution, in order; `[]` when `modal` says it instead.
       */
      effects: Effect[];
      kind: "spell";
      /**
       * The modes, for a spell that says "choose one —". Its own `targets` and
       * `effects` are then empty, and every mode carries its own.
       */
      modal?: Modal | null;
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
       * What happens on resolution, in order; `[]` when `modal` says it instead.
       */
      effects: Effect[];
      /**
       * Whether it is a mana ability — one that produces mana, targets nothing
       * and therefore never uses the stack (CR 605).
       */
      isManaAbility?: boolean;
      kind: "activated";
      /**
       * "Activate only once", "activate only once each turn" (CR 602.5b): how
       * often this object may activate it. A new object — one that changed
       * zones — starts counting again.
       */
      limit?: ActivationLimit | null;
      /**
       * The modes, for an ability that says "choose one —", as on a spell.
       */
      modal?: Modal | null;
      /**
       * The choices made as it is activated.
       */
      targets?: TargetSpec[];
      /**
       * The oracle text this was compiled from.
       */
      text: string;
      /**
       * The zones it can be activated from, when that is not the battlefield:
       * `["graveyard"]` for "return this card from your graveyard to the
       * battlefield" (CR 602.1).
       */
      zones?: Zone[];
    }
  | {
      /**
       * When set, the event only triggers it while this holds.
       */
      condition?: Condition | null;
      /**
       * What happens on resolution, in order; `[]` when `modal` says it instead.
       */
      effects: Effect[];
      /**
       * "For the first time each turn": it triggers at most once per turn for
       * each object it is on, however often the event happens.
       */
      firstTimeEachTurn?: boolean;
      /**
       * When set, it is re-checked on resolution and the ability does nothing if
       * it no longer holds (CR 603.4).
       */
      interveningIf?: Condition | null;
      kind: "triggered";
      /**
       * The modes, for a trigger that says "choose one —", chosen as it goes on
       * the stack (CR 603.3c), as on a spell.
       */
      modal?: Modal | null;
      /**
       * The event it watches for.
       */
      on: TriggerEvent;
      /**
       * Whether its controller may decline it ("you may draw a card").
       */
      optional?: boolean;
      /**
       * The choices made as it goes on the stack.
       */
      targets?: TargetSpec[];
      /**
       * The oracle text this was compiled from.
       */
      text: string;
      /**
       * The zones the source triggers from; the battlefield when absent.
       *
       * This is what makes a dies-trigger work: the ability has to be watching
       * from the battlefield *and* still be read off the card once it is in the
       * graveyard, so such a card lists both (CR 603.6d, and the look-back the
       * engine's event pipeline does for leave-the-battlefield triggers).
       */
      zones?: Zone[];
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
      /**
       * When set, it only applies while this holds.
       */
      condition?: Condition | null;
      /**
       * The event it watches for.
       */
      event: ReplacementEvent;
      kind: "replacement";
      /**
       * What happens instead.
       */
      replaceWith: ReplaceWith;
      /**
       * The oracle text this was compiled from.
       */
      text: string;
    }
  | {
      /**
       * What has to be paid besides the mana cost.
       */
      costs: Cost[];
      kind: "castingCost";
      /**
       * The oracle line.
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
 * Most are flags combat and legality code reads. The ones with a struct carry a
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
    }
  | {
      /**
       * The cost paid instead of the card's mana cost.
       */
      cost: Cost[];
      kind: "flashback";
    }
  | {
      kind: "hexproofFrom";
      /**
       * The sources it is hexproof from, as cards: `{"types": ["instant"]}`,
       * `{"colors": ["black"]}`. Never names a zone.
       */
      selector: ObjectSelector;
    }
  | {
      kind: "prowess";
    }
  | {
      kind: "affinity";
      /**
       * The permanents counted, among those the caster controls, e.g.
       * `{"subtypes": ["Cat"]}`.
       */
      selector: ObjectSelector;
    };
/**
 * One thing an ability points at.
 */
export type Ref =
  | {
      kind: "self";
    }
  | {
      kind: "followSource";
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
    }
  | {
      kind: "defenderOf";
      /**
       * The attacking creature, usually `{"kind": "triggered", "var": "object"}`.
       */
      object: Ref;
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
 * The card types.
 */
export type CardType =
  "artifact" | "battle" | "creature" | "enchantment" | "instant" | "kindred" | "land" | "planeswalker" | "sorcery";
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
      kind: "toughnessOf";
      /**
       * The object to read toughness from.
       */
      object: Ref;
    }
  | {
      kind: "manaValueOf";
      /**
       * The object to read it from; read from where it was if it has moved.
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
export type CounterKind = "+1/+1" | "-1/-1" | "loyalty" | "charge" | "stun" | "shield" | "incubation";
/**
 * Which way a division rounds.
 */
export type Rounding = "up" | "down";
/**
 * The supertypes.
 */
export type Supertype = "basic" | "legendary" | "snow" | "world";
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
      kind: "untap";
    }
  | {
      kind: "sacrifice";
      /**
       * What it has to be, when the payer picks: one permanent they control that
       * matches it, chosen as the cost is paid.
       */
      selector?: ObjectSelector | null;
      /**
       * What is sacrificed, when the card names it; `self` is the common case.
       */
      what?: Ref | null;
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
    }
  | {
      /**
       * How many.
       */
      amount: Amount;
      /**
       * Which kind.
       */
      counter: CounterKind;
      kind: "removeCounters";
      /**
       * What they come off; `self` is the common case.
       */
      what: Ref;
    }
  | {
      /**
       * How many, in all.
       */
      amount: Amount;
      /**
       * Which kind; any kind at all when absent.
       */
      counter?: CounterKind | null;
      kind: "removeCountersAmong";
      /**
       * The permanents they may come off; the payer's own, on the battlefield.
       */
      selector: ObjectSelector;
    }
  | {
      /**
       * How many.
       */
      amount: Amount;
      kind: "exileFrom";
      /**
       * What they have to be; any card when absent.
       */
      selector?: ObjectSelector | null;
      /**
       * Which zone they come from.
       */
      zone: Zone;
    }
  | {
      /**
       * The printed number: `+1` adds a counter, `-3` removes three.
       */
      change: number;
      kind: "loyalty";
    }
  | {
      kind: "oneOf";
      /**
       * The alternatives, each a whole cost paid in full; at least two.
       */
      options: Cost[][];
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
       * The object that deals it, when that is not the source of the ability:
       * "that creature deals damage equal to its power to target creature" is a
       * one-sided fight. Its lifelink, deathtouch and controller are what count
       * (CR 120.3), and when it is no longer there no damage is dealt.
       */
      source?: Ref | null;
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
       * The creature on this side, usually the source.
       */
      first: Ref;
      kind: "fight";
      /**
       * The creature on the other side.
       */
      second: Ref;
    }
  | {
      /**
       * How much damage is prevented; absent prevents all of it.
       */
      amount?: Amount | null;
      /**
       * How long the shield lasts.
       */
      duration: Duration;
      kind: "preventDamage";
      /**
       * Who or what is being protected.
       */
      target: Ref;
    }
  | {
      kind: "counter";
      /**
       * The spell or ability being countered.
       */
      target: Ref;
      /**
       * A cost its controller may pay to keep it ("unless its controller pays {3}").
       */
      unlessPays?: Cost[];
    }
  | {
      kind: "exile";
      /**
       * What is exiled.
       */
      target: Ref;
      /**
       * When it comes back; absent exiles it for good.
       */
      until?: Delay | null;
    }
  | {
      kind: "returnToHand";
      /**
       * What is returned.
       */
      target: Ref;
    }
  | {
      /**
       * Who controls it; its owner when absent.
       */
      controller?: Ref | null;
      /**
       * Counters it arrives with: "with a +1/+1 counter on it".
       */
      counters?: EntryCounters | null;
      kind: "putOntoBattlefield";
      /**
       * Whether it arrives tapped.
       */
      tapped?: boolean;
      /**
       * What arrives.
       */
      target: Ref;
    }
  | {
      kind: "sacrifice";
      /**
       * What is sacrificed.
       */
      target: Ref;
    }
  | {
      /**
       * The Aura or Equipment being moved; the source when absent.
       */
      attachment?: Ref | null;
      kind: "attach";
      /**
       * What it becomes attached to.
       */
      to: Ref;
    }
  | {
      /**
       * How many cards may be found.
       */
      count: Amount;
      kind: "searchLibrary";
      /**
       * Whose library is searched.
       */
      player: Ref;
      /**
       * What may be found.
       */
      selector: ObjectSelector;
      /**
       * Whether what was found arrives tapped, when it goes to the battlefield.
       */
      tapped?: boolean;
      /**
       * Where what was found goes.
       */
      to: Zone;
    }
  | {
      /**
       * How many of them may be played; all of them when absent.
       */
      choose?: Amount | null;
      /**
       * How many cards are exiled.
       */
      count: Amount;
      /**
       * How long they may be played for.
       */
      duration: Duration;
      kind: "exileTopMayPlay";
      /**
       * Whose library, and who may play the chosen cards.
       */
      player: Ref;
    }
  | {
      kind: "revealUntil";
      /**
       * Whose library.
       */
      player: Ref;
      /**
       * What the revealing stops at.
       */
      selector: ObjectSelector;
      /**
       * Where that card goes.
       */
      to: Zone;
    }
  | {
      /**
       * How many cards are looked at.
       */
      count: Amount;
      kind: "lookAtTop";
      /**
       * Whose library.
       */
      player: Ref;
      /**
       * What may be taken from among them.
       */
      selector: ObjectSelector;
      /**
       * Where what is taken goes.
       */
      to: Zone;
      /**
       * How many may be taken, at most; the player may take fewer.
       */
      upTo: Amount;
    }
  | {
      /**
       * Who chooses a pile.
       */
      chooser: Ref;
      /**
       * Where the chosen pile goes.
       */
      chosenTo: Zone;
      /**
       * How many cards are looked at.
       */
      count: Amount;
      /**
       * Whether one of the piles is face down, so the chooser does not see it.
       */
      faceDown?: boolean;
      kind: "separatePiles";
      /**
       * Where the other pile goes.
       */
      otherTo: Zone;
      /**
       * Whose library, and who separates its top cards.
       */
      player: Ref;
    }
  | {
      /**
       * The name the tokens just made are bound to inside `effects`, read as
       * [`crate::selector::Ref::Var`]: the "they" in "They gain haste until end
       * of turn".
       */
      bind?: string | null;
      /**
       * Who gets them.
       */
      controller: Ref;
      /**
       * How many.
       */
      count: Amount;
      /**
       * What happens with them bound.
       */
      effects?: Effect[];
      kind: "createToken";
      /**
       * Whether they arrive tapped.
       */
      tapped?: boolean;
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
       * Subtypes the copy has in addition to the original's, e.g. `"Nightmare"`.
       */
      addSubtypes?: string[];
      /**
       * Who gets the token.
       */
      controller: Ref;
      kind: "createTokenCopy";
      /**
       * What is copied.
       */
      of: Ref;
    }
  | {
      /**
       * How much, or how many.
       */
      amount: Amount;
      kind: "draw";
      /**
       * Who it happens to.
       */
      player: Ref;
    }
  | {
      /**
       * How many cards.
       */
      amount: Amount;
      /**
       * Whether the cards are chosen at random rather than by the player.
       */
      atRandom?: boolean;
      kind: "discard";
      /**
       * Who discards.
       */
      player: Ref;
    }
  | {
      /**
       * How much, or how many.
       */
      amount: Amount;
      kind: "mill";
      /**
       * Who it happens to.
       */
      player: Ref;
    }
  | {
      /**
       * How much, or how many.
       */
      amount: Amount;
      kind: "gainLife";
      /**
       * Who it happens to.
       */
      player: Ref;
    }
  | {
      /**
       * How much, or how many.
       */
      amount: Amount;
      kind: "loseLife";
      /**
       * Who it happens to.
       */
      player: Ref;
    }
  | {
      /**
       * How much, or how many.
       */
      amount: Amount;
      kind: "scry";
      /**
       * Who it happens to.
       */
      player: Ref;
    }
  | {
      /**
       * How much, or how many.
       */
      amount: Amount;
      kind: "surveil";
      /**
       * Who it happens to.
       */
      player: Ref;
    }
  | {
      kind: "addMana";
      /**
       * What is added, in Scryfall symbol notation, e.g. `"{G}{G}"` or `"{C}"`.
       *
       * "One mana of any color" is the five-way hybrid `"{W/U/B/R/G}"`, which is
       * the symbol set's own way of writing a choice between colours — a Treasure
       * token says exactly that. Spelling it as a symbol rather than as a flag
       * keeps every mana an ability can produce in one string the parser already
       * has to read.
       */
      mana: string;
      /**
       * Whose pool it goes in.
       */
      player: Ref;
      /**
       * "Spend this mana only to cast an Angel spell": the spells it may pay
       * for (CR 106.6). Only on a mana ability, which the engine taps while it
       * pays for a spell; matched against the spell wherever it is cast from.
       */
      spendOnly?: ObjectSelector | null;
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
       * How long it lasts.
       */
      duration: Duration;
      kind: "setPt";
      /**
       * Its new power.
       */
      power: Amount;
      /**
       * What is being set.
       */
      target: Ref;
      /**
       * Its new toughness.
       */
      toughness: Amount;
    }
  | {
      /**
       * How long it lasts.
       */
      duration: Duration;
      /**
       * The keywords it gains.
       */
      keywords: Keyword[];
      kind: "gainKeyword";
      /**
       * What gains them.
       */
      target: Ref;
    }
  | {
      /**
       * The ability it gains.
       */
      ability: Ability;
      /**
       * How long it lasts.
       */
      duration: Duration;
      kind: "grantAbility";
      /**
       * What gains it.
       */
      target: Ref;
    }
  | {
      /**
       * How long it lasts.
       */
      duration: Duration;
      kind: "loseAllAbilities";
      /**
       * What loses them.
       */
      target: Ref;
    }
  | {
      /**
       * How long it lasts.
       */
      duration: Duration;
      kind: "addType";
      /**
       * Subtypes it gains at the same time, e.g. `"Elemental"`.
       */
      subtypes?: string[];
      /**
       * What gains them.
       */
      target: Ref;
      /**
       * The card types it gains, in addition to the ones it has.
       */
      types: CardType[];
    }
  | {
      /**
       * How long for.
       */
      duration: Duration;
      kind: "cantAttack";
      /**
       * Who is stopped.
       */
      target: Ref;
    }
  | {
      /**
       * How long for.
       */
      duration: Duration;
      kind: "cantBlock";
      /**
       * Who is stopped.
       */
      target: Ref;
    }
  | {
      /**
       * How long for.
       */
      duration: Duration;
      kind: "cantBeBlocked";
      /**
       * Who is stopped.
       */
      target: Ref;
    }
  | {
      /**
       * How many.
       */
      amount: Amount;
      /**
       * Which kind.
       */
      counter: CounterKind;
      kind: "addCounters";
      /**
       * What gets them.
       */
      target: Ref;
    }
  | {
      /**
       * How many.
       */
      amount: Amount;
      /**
       * Which kind.
       */
      counter: CounterKind;
      kind: "removeCounters";
      /**
       * What loses them.
       */
      target: Ref;
    }
  | {
      /**
       * Who gains control of it.
       */
      controller: Ref;
      /**
       * How long for.
       */
      duration: Duration;
      kind: "gainControl";
      /**
       * What changes hands.
       */
      target: Ref;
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
    }
  | {
      /**
       * The name each object is bound to inside `effects`, read as
       * [`crate::selector::Ref::Var`].
       */
      bind: string;
      /**
       * What happens for each of them.
       */
      effects: Effect[];
      kind: "forEach";
      /**
       * What to iterate over.
       */
      selector: ObjectSelector;
    }
  | {
      /**
       * What it is bound to.
       */
      amount: Amount;
      /**
       * What happens with it bound.
       */
      effects: Effect[];
      kind: "let";
      /**
       * The name, read as [`crate::amount::Amount::Var`].
       */
      name: string;
    }
  | {
      /**
       * The name their choice is bound to, read as
       * [`crate::selector::Ref::Var`].
       */
      bind: string;
      /**
       * How many they choose.
       */
      count: Amount;
      /**
       * What happens with it bound.
       */
      effects: Effect[];
      kind: "choose";
      /**
       * Who chooses.
       */
      player: Ref;
      /**
       * What they may choose from.
       */
      selector: ObjectSelector;
    }
  | {
      /**
       * What happens if they say yes.
       */
      effects: Effect[];
      kind: "may";
      /**
       * Who is asked; the controller when absent.
       */
      player?: Ref | null;
      /**
       * The question, as a renderer would show it.
       */
      prompt: string;
    }
  | {
      /**
       * What happens each time.
       */
      effects: Effect[];
      kind: "repeat";
      /**
       * How many times.
       */
      times: Amount;
    }
  | {
      /**
       * What happens then.
       */
      effects: Effect[];
      kind: "delayedTrigger";
      /**
       * When it goes off.
       */
      when: Delay;
    }
  | {
      /**
       * What it would cost them.
       */
      cost: Cost[];
      /**
       * What happens if they do not pay, for `unlessPays`; if they do, for
       * `mayPay`.
       */
      effects: Effect[];
      kind: "unlessPays";
      /**
       * Who may pay.
       */
      player: Ref;
    }
  | {
      /**
       * What it would cost them.
       */
      cost: Cost[];
      /**
       * What happens if they do not pay, for `unlessPays`; if they do, for
       * `mayPay`.
       */
      effects: Effect[];
      kind: "mayPay";
      /**
       * Who may pay.
       */
      player: Ref;
    }
  | {
      /**
       * What happens when it resolves.
       */
      effects: Effect[];
      kind: "reflexiveTrigger";
      /**
       * What it targets.
       */
      targets?: TargetSpec[];
    }
  | {
      /**
       * How long it lasts.
       */
      duration: Duration;
      /**
       * What it watches them for.
       */
      event: ReplacementEvent;
      kind: "createReplacement";
      /**
       * What happens instead.
       */
      replaceWith: ReplaceWith;
      /**
       * The objects it watches.
       */
      target: Ref;
    }
  | {
      kind: "additionalCombatPhase";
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
 * A moment later in the game.
 *
 * Shared by [`DelayedTrigger`] and by [`Exile`]: "at the beginning of the next
 * end step" is the same moment whether something *happens* then or something
 * *comes back* then. Two enums three values apart would have been two entries
 * in the vocabulary a compiler has to tell apart, and one of them would
 * eventually gain a moment the other did not.
 */
export type Delay = "nextEndStep" | "yourNextUpkeep" | "endOfCombat" | "sourceLeaves";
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
      kind: "matches";
      /**
       * Which object is being asked about.
       */
      object: Ref;
      /**
       * What it has to be.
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
      kind: "phase";
      /**
       * Which step.
       */
      step: TriggerStep;
      /**
       * Whose turn it has to be.
       */
      whose: PlayerSelector;
    }
  | {
      kind: "selfIsAttacking";
    }
  | {
      kind: "selfIsBlocking";
    }
  | {
      /**
       * How many times it has to have happened.
       */
      atLeast?: Amount | null;
      /**
       * The event to look back for, described the way a trigger describes one.
       */
      event: TriggerEvent;
      kind: "thisTurn";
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
 * The steps a trigger can name.
 *
 * A subset of the engine's own steps: the ones cards actually say. "At the
 * beginning of your upkeep" is a trigger; "during the untap step" is not
 * something a card says, so it is not here.
 */
export type TriggerStep =
  | "upkeep"
  | "draw"
  | "precombatMain"
  | "beginningOfCombat"
  | "declareAttackers"
  | "declareBlockers"
  | "endOfCombat"
  | "postcombatMain"
  | "endStep";
/**
 * What a triggered ability watches for.
 */
export type TriggerEvent =
  | {
      kind: "entersBattlefield";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "leavesBattlefield";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "dies";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "attacks";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "blocks";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "becomesBlocked";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      /**
       * Whether only combat damage counts.
       */
      combatOnly?: boolean;
      kind: "dealsDamage";
      /**
       * Whether only damage that is not combat damage counts.
       */
      noncombat?: boolean;
      /**
       * What dealt or was dealt the damage, depending on the variant.
       *
       * For `dealsDamage` this is the source, wherever it is: a selector with no
       * `zone` matches it in any zone, so "a source you control" counts the
       * controller's burn spells on the stack too.
       */
      object?: ObjectSelector;
      /**
       * When set, only damage dealt to one of these players counts: "deals combat
       * damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent"
       * `{"kind": "opponent"}`.
       */
      toPlayer?: PlayerSelector | null;
    }
  | {
      /**
       * Whether only combat damage counts.
       */
      combatOnly?: boolean;
      kind: "dealtDamage";
      /**
       * Whether only damage that is not combat damage counts.
       */
      noncombat?: boolean;
      /**
       * What dealt or was dealt the damage, depending on the variant.
       *
       * For `dealsDamage` this is the source, wherever it is: a selector with no
       * `zone` matches it in any zone, so "a source you control" counts the
       * controller's burn spells on the stack too.
       */
      object?: ObjectSelector;
      /**
       * When set, only damage dealt to one of these players counts: "deals combat
       * damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent"
       * `{"kind": "opponent"}`.
       */
      toPlayer?: PlayerSelector | null;
    }
  | {
      kind: "lifeGained";
      /**
       * Which players it has to have happened to.
       */
      player: PlayerSelector;
    }
  | {
      kind: "lifeLost";
      /**
       * Which players it has to have happened to.
       */
      player: PlayerSelector;
    }
  | {
      /**
       * Who cast it.
       */
      caster: PlayerSelector;
      /**
       * Card types the spell must have, for the common "whenever you cast a
       * noncreature spell" wording without spelling out a selector.
       */
      excludingTypes?: CardType[];
      kind: "spellCast";
      /**
       * What the spell has to be; `{}` watches every spell.
       */
      spell?: ObjectSelector;
    }
  | {
      /**
       * Which kind of counter; any kind when absent.
       */
      counter?: CounterKind | null;
      kind: "counterPlaced";
      /**
       * What they were put on.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "draws";
      /**
       * What the card involved has to be, where there is one.
       */
      object?: ObjectSelector | null;
      /**
       * Which players it has to have happened to.
       */
      player: PlayerSelector;
    }
  | {
      kind: "discards";
      /**
       * What the card involved has to be, where there is one.
       */
      object?: ObjectSelector | null;
      /**
       * Which players it has to have happened to.
       */
      player: PlayerSelector;
    }
  | {
      kind: "sacrificed";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "tapped";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "untapped";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "tokenCreated";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "landPlayed";
      /**
       * What the card involved has to be, where there is one.
       */
      object?: ObjectSelector | null;
      /**
       * Which players it has to have happened to.
       */
      player: PlayerSelector;
    }
  | {
      /**
       * Whose spells and abilities count.
       */
      by: PlayerSelector;
      kind: "becomesTarget";
    }
  | {
      kind: "phaseStep";
      /**
       * Which step.
       */
      step: TriggerStep;
      /**
       * Whose turn it has to be.
       */
      whose: PlayerSelector;
    }
  | {
      /**
       * The event that would otherwise trigger once per object.
       */
      event: TriggerEvent;
      kind: "oneOrMore";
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
      /**
       * "Up to N target …": the player chooses between none and this many
       * different objects, and `{"kind": "target", "index": i}` then names all
       * of them — an effect on it happens to each. Absent means exactly one.
       * A slot with nothing to choose never stops the spell being cast, and one
       * left empty is not a target the spell can lose (CR 115.3, 608.2b).
       */
      upTo?: number | null;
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
 * What a replacement ability watches for (CR 614).
 *
 * A replacement is not a trigger: it does not use the stack and it does not
 * wait for priority. It watches an event that is *about to* happen and swaps it
 * for something else — which is why the list is short and every name starts
 * with "would".
 */
export type ReplacementEvent =
  | {
      /**
       * Whether only combat damage counts.
       */
      combatOnly?: boolean;
      kind: "wouldBeDealtDamage";
      /**
       * Whether only damage that is not combat damage counts.
       */
      noncombat?: boolean;
      /**
       * What dealt or was dealt the damage, depending on the variant.
       *
       * For `dealsDamage` this is the source, wherever it is: a selector with no
       * `zone` matches it in any zone, so "a source you control" counts the
       * controller's burn spells on the stack too.
       */
      object?: ObjectSelector;
      /**
       * When set, only damage dealt to one of these players counts: "deals combat
       * damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent"
       * `{"kind": "opponent"}`.
       */
      toPlayer?: PlayerSelector | null;
    }
  | {
      /**
       * Whether only combat damage counts.
       */
      combatOnly?: boolean;
      kind: "wouldDealDamage";
      /**
       * Whether only damage that is not combat damage counts.
       */
      noncombat?: boolean;
      /**
       * What dealt or was dealt the damage, depending on the variant.
       *
       * For `dealsDamage` this is the source, wherever it is: a selector with no
       * `zone` matches it in any zone, so "a source you control" counts the
       * controller's burn spells on the stack too.
       */
      object?: ObjectSelector;
      /**
       * When set, only damage dealt to one of these players counts: "deals combat
       * damage to a player" is `{"kind": "eachPlayer"}`, "to an opponent"
       * `{"kind": "opponent"}`.
       */
      toPlayer?: PlayerSelector | null;
    }
  | {
      kind: "wouldDie";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "wouldEnterBattlefield";
      /**
       * What the event has to have happened to; `{}` watches everything.
       */
      object?: ObjectSelector;
    }
  | {
      kind: "wouldDraw";
      /**
       * Which players it has to have happened to.
       */
      player: PlayerSelector;
    }
  | {
      kind: "wouldGainLife";
      /**
       * Which players it has to have happened to.
       */
      player: PlayerSelector;
    }
  | {
      /**
       * Where from; anywhere when absent.
       */
      from?: Zone | null;
      kind: "wouldBePutIntoGraveyard";
      /**
       * What is moving.
       */
      object?: ObjectSelector;
    };
/**
 * What a replacement effect puts in the event's place.
 */
export type ReplaceWith =
  | {
      /**
       * What happens instead, in order.
       */
      effects: Effect[];
      kind: "effects";
    }
  | {
      kind: "prevent";
    };
/**
 * The span an activation limit counts over.
 */
export type LimitPeriod = "game" | "turn";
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
      kind: "setPt";
      /**
       * Their power.
       */
      power: Amount;
      /**
       * Their toughness.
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
       * The ability they gain.
       */
      ability: Ability;
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "grantAbility";
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "addTypes";
      /**
       * The subtypes they gain, spelled as Scryfall spells them.
       */
      subtypes?: string[];
      /**
       * The card types they gain, in addition to the ones they have.
       */
      types?: CardType[];
    }
  | {
      /**
       * Which objects this applies to; usually the source itself.
       */
      affects: Affected;
      kind: "cda";
      /**
       * What their power is; absent leaves the printed one.
       */
      power?: Amount | null;
      /**
       * What their toughness is; absent leaves the printed one.
       */
      toughness?: Amount | null;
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
    }
  | {
      /**
       * Which attacking creatures this applies to.
       */
      affects: Affected;
      /**
       * Which creatures may not block them.
       */
      blockers: ObjectSelector;
      kind: "cantBeBlockedBy";
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "mustAttack";
    }
  | {
      /**
       * Which objects this protects.
       */
      affects: Affected;
      /**
       * Whose spells and abilities can't target them.
       */
      by: PlayerSelector;
      kind: "cantBeTargeted";
    }
  | {
      /**
       * Which spells this applies to, selected as the cards they are cast from.
       * `{"self": true}` is "this spell costs … less": the card's own cost,
       * read from wherever it is cast, with "you" as its caster and the
       * ability's `condition` asked as the cost is worked out.
       */
      affects: ObjectSelector;
      /**
       * Whose spells; every player's when absent.
       */
      caster?: PlayerSelector | null;
      /**
       * How much generic mana is added to the cost; negative makes it cheaper,
       * and a reduction never takes a cost below its coloured pips (CR 601.2f).
       */
      generic: Amount;
      kind: "costModification";
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "entersTapped";
    }
  | {
      /**
       * Which permanents this applies to.
       */
      affects: Affected;
      /**
       * How many.
       */
      amount: Amount;
      /**
       * Which kind of counter.
       */
      counter: CounterKind;
      kind: "entersWithCounters";
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "hasFlash";
    }
  | {
      kind: "additionalLandDrop";
      /**
       * Which players this applies to.
       */
      players: PlayerSelector;
    }
  | {
      kind: "maxHandSize";
      /**
       * Which players this applies to.
       */
      players: PlayerSelector;
      /**
       * Their new maximum hand size; absent means no maximum.
       */
      size?: Amount | null;
    }
  | {
      kind: "cantGainLife";
      /**
       * Which players this applies to.
       */
      players: PlayerSelector;
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "doesntUntap";
    }
  | {
      /**
       * Which objects this applies to.
       */
      affects: Affected;
      kind: "cantBeCountered";
    }
  | {
      /**
       * Paid on top of its mana cost and any additional cost it prints.
       */
      additionalCosts?: Cost[];
      kind: "castFromGraveyard";
    }
  | {
      kind: "lookAtTopOfLibrary";
      /**
       * Which players this applies to.
       */
      players: PlayerSelector;
    }
  | {
      kind: "castFromLibraryTop";
      /**
       * Which players it is for.
       */
      players: PlayerSelector;
      /**
       * Which spells: "creature spells" is `{"types": ["creature"]}`. Matched
       * against the card wherever it is cast from.
       */
      spells?: ObjectSelector;
    }
  | {
      kind: "spendManaAsAnyType";
      /**
       * Which players it is for.
       */
      players: PlayerSelector;
      /**
       * Which spells: "creature spells" is `{"types": ["creature"]}`. Matched
       * against the card wherever it is cast from.
       */
      spells?: ObjectSelector;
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
   * Alternatives, at least one of which it must also match: "creature or
   * planeswalker" is two entries, one per type. Every other field still
   * holds as well, so what the alternatives share is said once, outside
   * them. An alternative never names a `zone`; it is looked for where the
   * selector around it looks.
   */
  anyOf?: ObjectSelector[];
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
   * Keywords it must have none of: "creature without flying".
   */
  excludingKeywords?: Keyword[];
  /**
   * Subtypes it must have none of, as Scryfall spells them: "non-Bear".
   */
  excludingSubtypes?: string[];
  /**
   * Card types it must have none of: the "non" in "nonland permanent" and
   * "noncreature spell".
   */
  excludingTypes?: CardType[];
  /**
   * The one object it must be: `{"kind": "equipped"}` for "equipped
   * creature", `{"kind": "enchanted"}` for "enchanted creature". Only those two
   * and `self` are allowed, because a selector is read with no choices made.
   */
  is?: Ref | null;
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
   * Whether it was put into the graveyard it is in this turn: "creature
   * card from a graveyard that was put there this turn". Only ever true of a
   * card in a graveyard.
   */
  putIntoGraveyardThisTurn?: boolean | null;
  /**
   * `true` matches only the source itself — the "this creature" in "when this
   * creature enters", "whenever this creature attacks" or "when this creature
   * dies". The mirror of `other`; never both on one selector, and never on a
   * spell, which has no permanent to be.
   */
  self?: boolean | null;
  /**
   * Subtypes it must all have, spelled as Scryfall spells them ("Goblin").
   */
  subtypes?: string[];
  /**
   * Supertypes it must all have: `basic` for "basic land card".
   */
  supertypes?: Supertype[];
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
 * The counters something enters the battlefield with.
 */
export interface EntryCounters {
  /**
   * How many.
   */
  amount: Amount;
  /**
   * Which kind.
   */
  counter: CounterKind;
}
/**
 * The modes of a modal spell or ability, and how many of them are chosen
 * (CR 700.2).
 *
 * The modes are chosen as the spell or ability is put on the stack, before its
 * targets, and only the chosen modes ask for targets: a mode whose targets
 * cannot all be chosen cannot be chosen (CR 700.2a). On resolution the chosen
 * modes run in the order they are printed, whatever order they were picked in.
 *
 * "Choose one —" is `min: 1, max: 1`, which is also what both default to;
 * "choose one or both —" is `max: 2`.
 */
export interface Modal {
  /**
   * The most modes that may be chosen; no mode is chosen twice.
   */
  max?: number;
  /**
   * The fewest modes that must be chosen.
   */
  min?: number;
  /**
   * The modes, in the order they are printed.
   */
  modes: Mode[];
}
/**
 * One mode of a modal spell or ability: one bullet of its text.
 */
export interface Mode {
  /**
   * What this mode does on resolution, in order.
   */
  effects: Effect[];
  /**
   * The choices this mode asks for when it is chosen. A `target` reference
   * inside the mode's `effects` counts in this list, not the ability's.
   */
  targets?: TargetSpec[];
  /**
   * The bullet's oracle text, without the bullet.
   */
  text: string;
}
/**
 * How many times an activated ability may be activated, and over what.
 */
export interface ActivationLimit {
  /**
   * The span they are counted over.
   */
  per: LimitPeriod;
  /**
   * How many activations are allowed.
   */
  times: number;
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
