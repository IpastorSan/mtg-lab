/**
 * Baseline tests: what a compiled card's own printed facts say about it.
 *
 * No model is asked anything here. A baseline scenario is derived from the
 * `CardDef` and the printed half of the card, and it asserts only what the card
 * itself claims: that it can be cast for exactly the mana it prints, that it
 * goes where its type says it goes, that a permanent arrives with the power and
 * toughness and the keywords on it, and that an activated ability can be paid
 * for and resolves. Those are the claims a wrong compile breaks first — a card
 * that cost too little, a creature that lost flying, a permanent that never
 * arrived, an ability whose target was never offered.
 *
 * The scenarios are deliberately dumb about *effects*. A baseline test cannot
 * know that "Bake into a Pie destroys a creature" means the bear ends up in the
 * graveyard; that is what a model-written behaviour test is for, and what a
 * human regression test is for. What it can do is catch a compile that does not
 * hold together, for every compiled card the moment it is written, for nothing.
 *
 * # Two things the plan asks for that are not here, and why
 *
 * **A fizzle scenario** (CR 608.2b) would assert nothing. The only way a
 * scenario can move a permanent off the battlefield is to cast something else at
 * it, and for a spell whose whole effect is on the target that left, the final
 * state is identical whether the spell resolved or did nothing at all — so a
 * generated "and it fizzles" would pass either way. What *is* generated is the
 * other half of the claim: the cast names one choice per `TargetSpec`, and the
 * engine refuses a choice it never offered, so a card whose target is not
 * available fails here. The engine's own corpus pins the rule itself in
 * `engine/crates/engine/tests/rules/fizzling.rs`, and a per-card fizzle test
 * belongs to a hand or a model, both of which can name the observable.
 *
 * **A mana ability** is never activated by an `activate` step: the engine never
 * offers one as an action, because paying a cost is what activates one (CR
 * 605.1b). A land's is exercised the way the rules use it instead — through the
 * auto-tapper, by casting a one-mana spell of each colour it claims to make with
 * that land as the only source on the board (`manaScenarios`).
 *
 * # The canonical board
 *
 * A scenario names cards by key, and the keys it may use are the ones the engine
 * has loaded — so the board is built from cards already in the index: the
 * compiled basics for mana, and a creature or two for anything that targets. A
 * card whose target has to be an artifact the board does not have is *skipped*
 * with a reason rather than guessed at: a scenario that points at something
 * illegal fails, and a failure that is the generator's fault would be read as
 * the card being wrong.
 */

import type { CardDef } from '@mtg-lab/engine-client';

import type { Ability, Effect } from '../carddef.js';
import type { CardPlacement, Expectation, PlayerSetup, Scenario, Step } from './scenario.js';

/** One choice an ability asks for as it goes on the stack. */
type TargetSpec = NonNullable<Extract<Ability, { kind: 'spell' }>['targets']>[number];

/** One card the canonical board can be built out of, with what it is. */
export interface BoardCard {
  readonly key: string;
  readonly card: CardDef;
}

/**
 * What the baseline generator is allowed to put on a board.
 *
 * `lands` is a colour letter to the key of a land that produces it, and
 * `creatures` are the permanents a targeting effect can be pointed at. Both are
 * read off the index the engine has loaded: a basic land the index does not have
 * is a scenario that cannot be written, not one that fails.
 */
export interface BaselineBoard {
  readonly lands: ReadonlyMap<string, string>;
  readonly creatures: readonly BoardCard[];
  /**
   * A colour letter to a creature that costs exactly one mana of it and asks
   * nothing as it is cast or arrives: the spell a land's mana is spent on, and
   * the creature spell a counterspell is pointed at.
   */
  readonly probes: ReadonlyMap<string, string>;
}

/** The basic land type that produces each colour, as Scryfall spells it. */
const BASIC_LANDS: ReadonlyMap<string, string> = new Map([
  ['Plains', 'W'],
  ['Island', 'U'],
  ['Swamp', 'B'],
  ['Mountain', 'R'],
  ['Forest', 'G'],
]);

/** The letters a mana symbol can carry, for spotting a coloured one. */
const COLOUR_LETTERS = new Set(['W', 'U', 'B', 'R', 'G']);

/** The permanent types a spell of that type lands on the battlefield as. */
const PERMANENT_TYPES: readonly string[] = [
  'artifact',
  'battle',
  'creature',
  'enchantment',
  'land',
  'planeswalker',
];

/** How many creatures the board keeps as candidates for a target. */
const CANDIDATES = 4;

/**
 * The labels a scenario uses for the three things it can name.
 *
 * Fixed strings rather than card keys: the runner resolves a name by label
 * first, and a key can belong to more than one object — the filler library is
 * made of the lowest key in the index, and a scenario's own target may be the
 * card under test. A label is one object, always.
 */
const CARD = 'card';
const MINE = 'mine';
const FOE = 'foe';
/** A probe: the spell a land pays for, or the one a counterspell targets. */
const SPELL = 'spell';

/** The ability kinds a probe may carry: none of them asks a question as it arrives. */
const QUIET_KINDS: readonly string[] = ['keyword', 'activated'];

/**
 * The board a baseline test may name, read off the cards the engine has.
 *
 * A basic land is recognised by its subtype rather than its name, so a
 * snow-covered or a reprinted one counts the same as the original.
 */
export function baselineBoard(cards: readonly CardDef[]): BaselineBoard {
  const lands = new Map<string, string>();
  const creatures: BoardCard[] = [];
  const probes = new Map<string, string>();

  for (const card of cards) {
    const types = card.printed.types;
    if ((card.printed.supertypes ?? []).includes('basic') && types.includes('land')) {
      for (const subtype of card.printed.subtypes ?? []) {
        const colour = BASIC_LANDS.get(subtype);
        if (colour !== undefined && !lands.has(colour)) lands.set(colour, card.key);
      }
      continue;
    }
    if (
      creatures.length < CANDIDATES &&
      types.includes('creature') &&
      integer(card.printed.power)
    ) {
      creatures.push({ key: card.key, card });
    }
    const colour = /^\{([WUBRG])\}$/.exec(card.printed.manaCost ?? '')?.[1];
    if (
      colour !== undefined &&
      !probes.has(colour) &&
      types.includes('creature') &&
      card.abilities.every((ability) => QUIET_KINDS.includes(ability.kind))
    ) {
      probes.set(colour, card.key);
    }
  }

  return { lands, creatures, probes };
}

/** Why one baseline scenario could not be written. */
export interface SkippedScenario {
  /** Which scenario it would have been, e.g. `cast`. */
  readonly what: string;
  readonly why: string;
}

/** What the generator came to: the scenarios, and what it could not write. */
export interface BaselineTests {
  readonly scenarios: readonly Scenario[];
  readonly skipped: readonly SkippedScenario[];
}

/** Every baseline scenario this card can have. */
export function baselineScenarios(card: CardDef, board: BaselineBoard): BaselineTests {
  const scenarios: Scenario[] = [];
  const skipped: SkippedScenario[] = [];
  const skip = (what: string, why: string): void => void skipped.push({ what, why });
  const abilities = card.abilities;

  const zone = resolutionZone(card);
  if (zone === null) {
    skip('cast', 'the card is neither a permanent nor an instant or sorcery');
  } else if (card.printed.manaCost === undefined || card.printed.manaCost === null) {
    skip('cast', 'the card prints no mana cost, so there is nothing to pay');
  } else {
    const cast = castScenario(card, board, abilities);
    if (typeof cast === 'string') skip('cast', cast);
    else scenarios.push(cast);
  }

  const characteristics = characteristicsScenario(card, abilities);
  if (typeof characteristics === 'string') skip('characteristics', characteristics);
  else if (characteristics !== null) scenarios.push(characteristics);

  if (card.printed.types.includes('land')) {
    scenarios.push(landScenario(card));
    for (const [colour, mana] of manaScenarios(card, board)) {
      if (typeof mana === 'string') skip(`mana[${colour}]`, mana);
      else scenarios.push(mana);
    }
  }

  for (const [index, ability] of abilities.entries()) {
    if (ability.kind !== 'activated') continue;
    const activated = activatedScenario(card, ability, index, board);
    if (typeof activated === 'string') skip(`activated[${String(index)}]`, activated);
    else scenarios.push(activated);
  }

  if (scenarios.length === 0)
    skip('everything', 'nothing about this card can be checked from its printed facts');

  return { scenarios, skipped };
}

/**
 * Where a resolved spell of this card's type goes.
 *
 * `null` when the card is neither a spell nor a permanent — a card with no types
 * at all, which no source produces but a hand-written file could.
 */
function resolutionZone(card: CardDef): 'battlefield' | 'graveyard' | null {
  const types = card.printed.types;
  if (types.some((type) => PERMANENT_TYPES.includes(type))) return 'battlefield';
  if (types.includes('instant') || types.includes('sorcery')) return 'graveyard';
  return null;
}

/**
 * Cast it for exactly the mana it prints, and see it land.
 *
 * "Exactly" is the assertion: as many lands as the cost needs and no more, so a
 * compile that wrote a cheaper ability than the card prints shows up as a cast
 * the engine never offered, and one that wrote a dearer one as a cast that could
 * not be paid for.
 *
 * The card under test is labelled `card` throughout — in the hand, on the board
 * and in the expectations — because a card key can name more than one object
 * (the runner's filler library is the lowest key in the index, and a creature on
 * the canonical board is often the card under test itself) and a scenario that
 * named a key twice would be refused before it played a card.
 */
function castScenario(
  card: CardDef,
  board: BaselineBoard,
  abilities: readonly Ability[],
): Scenario | string {
  const manaCost = card.printed.manaCost ?? '';
  const lands = landsFor(manaCost, card.printed.colors ?? [], board);
  if (typeof lands === 'string') return lands;

  const spell = abilities.find((it) => it.kind === 'spell');
  if (spell !== undefined && spell.kind === 'spell' && (spell.additionalCosts ?? []).length > 0) {
    return 'the card has an additional cost, and a scenario has no way to pay one by hand yet';
  }

  const plan = planFor(card, spell, board);
  if (typeof plan === 'string') return plan;
  const { targets, effects, answers } = plan;

  const index = targets.indexOf(SPELL);
  const stack = index < 0 ? null : spellToTarget(effects, index, board);
  if (typeof stack === 'string') return stack;

  const expect: Expectation[] = [{ kind: 'stackEmpty' }];
  const zone = resolutionZone(card);
  if (zone !== null) expect.unshift({ kind: 'zone', card: CARD, zone });
  if (stack?.countered === true) expect.unshift({ kind: 'zone', card: SPELL, zone: 'graveyard' });

  const mine = {
    hand: [placement(card.key, CARD)],
    battlefield: [...lands, ...candidates(board, MINE)],
  };
  const at = stack === null ? '' : 'at a creature spell ';
  return {
    name: assuming(`${card.name} is cast ${at}for its printed cost and resolves`, answers),
    card: card.key,
    setup:
      stack === null
        ? setupOf(mine, seatOne(board))
        : { ...setupOf(mine, stack.theirs), active: 1 },
    steps: [
      ...(stack === null ? [] : [cast(SPELL, [], '')]),
      cast(CARD, targets, manaCost, plan.modes),
      ...resolving(answers),
    ],
    expect,
  };
}

/**
 * The spell a spell's target points at: seat 1's creature spell, cast first and
 * left on the stack.
 *
 * Seat 1 is the active player, so a creature is a spell it may cast; it casts
 * a probe, and the `cast` step for the card under test passes priority until
 * seat 0 is offered the cast. A creature spell is what the probe is, so it
 * meets both "target creature spell" and "target spell". When the card
 * *counters* that target the probe ends in its owner's graveyard, and that is
 * asserted; a spell that does anything else to a spell is only asserted to
 * resolve.
 */
function spellToTarget(
  effects: readonly Effect[],
  index: number,
  board: BaselineBoard,
): { theirs: PlayerSetup; countered: boolean } | string {
  const counter = effects.find(
    (effect): effect is Extract<Effect, { kind: 'counter' }> =>
      effect.kind === 'counter' && effect.target.kind === 'target' && effect.target.index === index,
  );
  if ((counter?.unlessPays ?? []).length > 0) {
    return "the target's controller is asked whether to pay, and the scenario cannot answer for seat 1";
  }
  for (const [colour, key] of board.probes) {
    const land = landsFor(`{${colour}}`, [], board);
    if (typeof land === 'string') continue;
    return {
      theirs: { hand: [placement(key, SPELL)], battlefield: land },
      countered: counter !== undefined,
    };
  }
  return 'the target is a creature spell, and the index has no one-mana creature to cast as one';
}

/** A permanent's printed power and toughness, and the keywords on it. */
function characteristicsScenario(
  card: CardDef,
  abilities: readonly Ability[],
): Scenario | null | string {
  if (resolutionZone(card) !== 'battlefield') return null;
  const expect: Expectation[] = [];
  const power = integer(card.printed.power);
  const toughness = integer(card.printed.toughness);
  if (power !== null && toughness !== null) {
    expect.push({ kind: 'pt', card: CARD, power, toughness });
  }

  for (const ability of abilities) {
    if (ability.kind !== 'keyword') continue;
    // Only a keyword with no parameter: `protection from red` is a shape this
    // test does not build, and asserting it by name alone would be a lie.
    if (!isSimpleKeyword(ability.keyword)) continue;
    expect.push({ kind: 'hasKeyword', card: CARD, keyword: { kind: ability.keyword.kind } });
  }

  if (expect.length === 0) return 'the card prints no power, toughness or keyword to check';

  return {
    name: `${card.name} has the characteristics it prints`,
    card: card.key,
    setup: setupOf({ battlefield: [placement(card.key, CARD)] }, {}),
    expect,
  };
}

/**
 * Play it from hand: a land is the one card whose test is that it lands.
 *
 * Untapped, unless the card says otherwise: "This land enters tapped." is a
 * static `entersTapped` on the card itself, and then tapped is the claim. A
 * conditional one ("… unless you control two or more other lands") turns on a
 * board this scenario does not build, so it asserts neither.
 */
function landScenario(card: CardDef): Scenario {
  const tapped = entersTapped(card);
  return {
    name: `${card.name} is played from hand${tapped ? ' and enters tapped' : ''}`,
    card: card.key,
    setup: setupOf({ hand: [placement(card.key, CARD)] }, {}),
    steps: [{ kind: 'playLand', card: CARD }],
    expect: [
      { kind: 'zone', card: CARD, zone: 'battlefield' },
      ...(tapped === null ? [] : [{ kind: 'tapped' as const, card: CARD, tapped }]),
    ],
  };
}

/** Whether the card enters tapped; `null` when a condition decides it. */
function entersTapped(card: CardDef): boolean | null {
  for (const ability of card.abilities) {
    if (ability.kind !== 'static' || ability.effect.kind !== 'entersTapped') continue;
    const affects = ability.effect.affects;
    if (affects.kind !== 'object' || affects.object.kind !== 'self') continue;
    return ability.condition == null ? true : null;
  }
  return false;
}

/**
 * Spend each colour a land's mana abilities claim: by colour, a scenario or why
 * there is none.
 *
 * The land is the only mana source on the board, untapped, and a creature that
 * costs exactly one mana of the colour is cast: the auto-tapper can pay only by
 * activating the land's ability for that colour, so `"{W/U}"` is held to making
 * both `{W}` and `{U}`, and a land that makes the wrong one leaves the cast
 * never on offer. Only a `{T}`-only ability is read, since that is the shape
 * the engine taps for mana; colourless mana has no one-pip spell to spend it on.
 */
function manaScenarios(card: CardDef, board: BaselineBoard): Map<string, Scenario | string> {
  const colours = new Set<string>();
  for (const ability of card.abilities) {
    if (ability.kind !== 'activated' || ability.isManaAbility !== true) continue;
    if (ability.costs.length !== 1 || ability.costs[0]?.kind !== 'tap') continue;
    for (const effect of ability.effects) {
      if (effect.kind !== 'addMana') continue;
      for (const letter of effect.mana.toUpperCase().match(/[WUBRG]/g) ?? []) colours.add(letter);
    }
  }
  return new Map(
    [...colours].map((colour): [string, Scenario | string] => {
      const probe = board.probes.get(colour);
      if (probe === undefined) {
        return [colour, `the index has no one-mana creature costing {${colour}} to spend it on`];
      }
      return [
        colour,
        {
          name: `${card.name} pays {${colour}} with its mana ability`,
          card: card.key,
          setup: setupOf(
            { hand: [placement(probe, SPELL)], battlefield: [placement(card.key, CARD)] },
            {},
          ),
          steps: [cast(SPELL, [], ''), { kind: 'resolveStack' }],
          expect: [
            { kind: 'zone', card: SPELL, zone: 'battlefield' },
            { kind: 'tapped', card: CARD, tapped: true },
            { kind: 'stackEmpty' },
          ],
        },
      ];
    }),
  );
}

/**
 * Activate an ability, pay what it costs, and watch it resolve.
 *
 * A mana ability is skipped rather than tested: the engine never offers one as
 * an action (CR 605.1b — paying a cost is what activates it), so there is no
 * `activate` step that could take it, and a scenario that tried would fail
 * because of the rules rather than because of the card. A land's mana ability
 * is spent through the auto-tapper instead, by `manaScenarios`.
 */
function activatedScenario(
  card: CardDef,
  ability: Ability,
  index: number,
  board: BaselineBoard,
): Scenario | string {
  if (ability.kind !== 'activated') return 'the ability is not an activated one';
  if (ability.isManaAbility === true) {
    return 'a mana ability is never an action the engine offers; it is paid through the auto-tapper';
  }
  const costs = ability.costs;
  const blocked = costs.find((cost) => cost.kind !== 'mana' && cost.kind !== 'tap');
  if (blocked !== undefined) {
    return `the ability's cost is \`${blocked.kind}\`, which the scenario cannot pay by hand`;
  }
  const manaCost = costs.flatMap((cost) => (cost.kind === 'mana' ? [cost.mana] : [])).join('');
  const lands = manaCost === '' ? [] : landsFor(manaCost, card.printed.colors ?? [], board);
  if (typeof lands === 'string') return lands;

  const plan = planFor(card, ability, board);
  if (typeof plan === 'string') return plan;
  const { targets, answers } = plan;
  if (targets.includes(SPELL)) {
    return 'the ability targets a spell, and only a cast puts one on the stack for it yet';
  }

  const expect: Expectation[] = [{ kind: 'stackEmpty' }];
  if (costs.some((cost) => cost.kind === 'tap')) {
    expect.unshift({ kind: 'tapped', card: CARD, tapped: true });
  }

  // An ability that works only from the graveyard ("return this card from your graveyard") is
  // activated with the card there; the battlefield is the default and the usual case.
  const zones = ability.zones ?? [];
  const fromGraveyard = zones.includes('graveyard') && !zones.includes('battlefield');
  const source = placement(card.key, CARD);
  return {
    name: assuming(`${card.name} pays for its ${ordinal(index)} ability and resolves`, answers),
    card: card.key,
    setup: setupOf(
      fromGraveyard
        ? { graveyard: [source], battlefield: [...lands, ...candidates(board, MINE)] }
        : { battlefield: [source, ...lands, ...candidates(board, MINE)] },
      seatOne(board),
    ),
    steps: [
      {
        kind: 'activate',
        card: CARD,
        ability: index,
        ...(plan.modes.length === 0 ? {} : { modes: plan.modes }),
        ...(targets.length === 0 ? {} : { targets }),
      },
      ...resolving(answers),
    ],
    expect,
  };
}

/**
 * Exactly the mana the printed cost needs: one land per mana, and no more.
 *
 * A symbol carries either a number of generic mana, a colour, or a hybrid of the
 * two, and `{X}` is the one the caster chooses — the scenario says X=1, so one
 * more land pays for it. A colour with no basic land in the index comes back as
 * the `string` the caller reports as a skip, because a cast that could not be
 * paid for would otherwise be reported as the card's fault.
 */
function landsFor(
  manaCost: string,
  colors: readonly string[],
  board: BaselineBoard,
): CardPlacement[] | string {
  const wanted = manaWanted(manaCost);
  if (wanted.length === 0) return 'the printed cost has no symbols to pay';

  const lands: CardPlacement[] = [];
  for (const colour of wanted) {
    const key =
      colour === null
        ? (board.lands.get(colors[0] ?? '') ?? anyLand(board))
        : board.lands.get(colour);
    if (key === undefined) {
      return `the index has no land that produces ${colour ?? 'the mana this cost needs'}`;
    }
    lands.push(placement(key));
  }
  return lands;
}

/** One entry per land the cost needs, by colour; `null` means "any colour". */
function manaWanted(manaCost: string): (string | null)[] {
  const wanted: (string | null)[] = [];
  for (const symbol of manaCost.match(/\{[^}]*\}/g) ?? []) {
    const inner = symbol.slice(1, -1).toUpperCase();
    // `{X}` is the number the caster picks, and a scenario has to pick: 1, paid
    // for with one extra land of whatever the card makes.
    if (inner === 'X') {
      wanted.push(null);
      continue;
    }
    const parts = inner.split('/');
    const [head = ''] = parts;
    if (/^\d+$/.test(head)) {
      const colour = parts.find((it) => COLOUR_LETTERS.has(it)) ?? null;
      for (let count = Number(head); count > 0; count -= 1) wanted.push(colour);
      continue;
    }
    wanted.push(COLOUR_LETTERS.has(head) ? head : null);
  }
  return wanted;
}

function anyLand(board: BaselineBoard): string | undefined {
  return board.lands.values().next().value;
}

/** What a scenario casts or activates: the modes, the targets, and what then resolves. */
interface Plan {
  /** The modes to choose; empty for an ability that is not modal. */
  readonly modes: readonly number[];
  readonly targets: readonly string[];
  readonly effects: readonly Effect[];
  readonly answers: Answers;
}

/**
 * The targets and the resolution of an ability, or why they cannot be scripted.
 *
 * A modal ability plays the first of its modes this board can promise a target
 * for and whose resolution can be answered in advance — one mode, because "the
 * card resolves" is the whole claim, and the first one that works, so the
 * choice is the same every time the card is generated. When the engine has
 * only that one mode to offer it does not ask, and the step's `modes` simply
 * goes unread.
 */
function planFor(card: CardDef, ability: Ability | undefined, board: BaselineBoard): Plan | string {
  const modal = ability !== undefined && 'modal' in ability ? ability.modal : undefined;
  if (ability === undefined || modal === undefined || modal === null) {
    const targets = targetsFor(
      card,
      ability !== undefined && 'targets' in ability ? (ability.targets ?? []) : [],
      board,
    );
    if (typeof targets === 'string') return targets;
    const effects = ability !== undefined && 'effects' in ability ? ability.effects : [];
    const answers = resolutionAnswers(effects);
    if (typeof answers === 'string') return answers;
    return { modes: [], targets, effects, answers };
  }
  if ((modal.min ?? 1) > 1) {
    return 'the ability chooses more than one mode, and the generator plays one at a time';
  }
  const why: string[] = [];
  for (const [index, mode] of modal.modes.entries()) {
    const targets = targetsFor(card, mode.targets ?? [], board);
    if (typeof targets === 'string') {
      why.push(`mode ${String(index)}: ${targets}`);
      continue;
    }
    const answers = resolutionAnswers(mode.effects);
    if (typeof answers === 'string') {
      why.push(`mode ${String(index)}: ${answers}`);
      continue;
    }
    return { modes: [index], targets, effects: mode.effects, answers };
  }
  return `no mode can be played on this board (${why.join('; ')})`;
}

/**
 * One choice per target of the card, or why one cannot be made.
 *
 * The specs come from whichever ability asks for them: a spell's own `targets`,
 * an activated ability's, and — the case that is easy to miss — an Aura's
 * `Enchant creature` keyword, whose `selector` is the target the engine asks for
 * as the Aura is cast.
 *
 * A player target is always available — `player:1` is the opponent's seat — and
 * an object target is one of the creatures on the canonical board. A selector
 * that demands more than a plain creature (an artifact, a permanent with a
 * counter on it, something attached to something) is a skip.
 */
function targetsFor(
  card: CardDef,
  fromAbility: readonly TargetSpec[],
  board: BaselineBoard,
): string[] | string {
  const enchantment = card.abilities.find(
    (it) => it.kind === 'keyword' && it.keyword.kind === 'enchant',
  );
  const selector =
    enchantment !== undefined &&
    enchantment.kind === 'keyword' &&
    enchantment.keyword.kind === 'enchant'
      ? enchantment.keyword.selector
      : null;
  const specs = [
    ...fromAbility,
    ...(selector === null ? [] : [{ kind: 'object' as const, selector }]),
  ];
  const chosen: string[] = [];

  for (const spec of specs) {
    if (spec.kind === 'any') {
      chosen.push('player:1');
      continue;
    }
    if (spec.kind === 'player') {
      chosen.push(spec.who.kind === 'you' ? 'player:0' : 'player:1');
      continue;
    }
    // A spell on the stack: the counter scenario's probe, a creature spell.
    if (spec.selector.zone === 'stack') {
      if (selectorBlocker({ ...spec.selector, zone: null }) !== null) {
        return 'the target has to be more than a creature spell, which this board cannot promise';
      }
      chosen.push(SPELL);
      continue;
    }
    const blocked = selectorBlocker(spec.selector);
    if (blocked !== null) return blocked;
    const mine = spec.selector.controller?.kind === 'you' || selector !== null;
    if (mine && board.creatures.length === 0) {
      return 'the target has to be a creature you control, and the index has none to place';
    }
    chosen.push(mine ? MINE : FOE);
  }
  return chosen;
}

/** The parts of a selector this board cannot promise, or `null` when it can. */
function selectorBlocker(selector: {
  readonly types?: readonly string[];
  readonly subtypes?: readonly string[];
  readonly colors?: unknown;
  readonly power?: unknown;
  readonly toughness?: unknown;
  readonly manaValue?: unknown;
  readonly keywords?: unknown;
  readonly withCounters?: unknown;
  readonly attachedTo?: unknown;
  readonly is?: unknown;
  readonly token?: unknown;
  readonly tapped?: unknown;
  readonly attacking?: unknown;
  readonly enteredThisTurn?: unknown;
  readonly named?: string | null;
  readonly zone?: string | null;
  readonly supertypes?: readonly string[];
  readonly excludingTypes?: readonly string[];
  readonly excludingSubtypes?: readonly string[];
  readonly anyOf?: readonly Parameters<typeof selectorBlocker>[0][];
}): string | null {
  // "Creature or planeswalker": a plain creature will do when one alternative
  // asks no more than that.
  const alternatives = selector.anyOf ?? [];
  if (alternatives.length > 0 && alternatives.every((it) => selectorBlocker(it) !== null)) {
    return 'none of the alternatives is a plain creature, which is all this board can promise';
  }
  const beyond =
    (selector.supertypes?.length ?? 0) > 0 ||
    // The board's creature is a vanilla Bear: only "noncreature" or "non-Bear" rule it out.
    (selector.excludingTypes?.includes('creature') ?? false) ||
    (selector.excludingSubtypes?.includes('Bear') ?? false) ||
    (selector.types?.some((type) => type !== 'creature') ?? false) ||
    (selector.subtypes?.length ?? 0) > 0 ||
    selector.colors !== undefined ||
    selector.power !== undefined ||
    selector.toughness !== undefined ||
    selector.manaValue !== undefined ||
    selector.keywords !== undefined ||
    selector.withCounters !== undefined ||
    selector.attachedTo !== undefined ||
    selector.is !== undefined ||
    selector.token !== undefined ||
    selector.tapped !== undefined ||
    selector.attacking !== undefined ||
    selector.enteredThisTurn !== undefined ||
    (selector.named ?? null) !== null ||
    (selector.zone ?? 'battlefield') !== 'battlefield';
  return beyond
    ? 'the target has to be more than a plain creature, which this board cannot promise'
    : null;
}

/** The questions a resolution asks, answered, and what each answer assumed. */
interface Answers {
  readonly steps: readonly Step[];
  readonly assumed: readonly string[];
}

/**
 * Answer the questions an ability asks as it resolves, the least eventful way.
 *
 * `engine::testing::auto_answer` deliberately leaves these to the scenario, so
 * the scenario says what it assumed: a scry or a surveil keeps every card where
 * it was, and a `may` is declined. That is a weak claim about the effect — it
 * says the card resolves, not that its scry is right — and the assumption goes
 * in the scenario's name so whoever reads the file knows it. (`{X}` is not here:
 * it is asked as the spell is cast, and the `cast` step answers it.)
 *
 * The answers are `decide` steps in resolution order. A question nested where
 * how often it is asked depends on the game — under an `if`, a `forEach`, a
 * `repeat`, an `unlessPays` — cannot be scripted in advance, and comes back as
 * the reason the scenario is skipped.
 */
function resolutionAnswers(effects: readonly Effect[]): Answers | string {
  const steps: Step[] = [];
  const assumed = new Set<string>();
  for (const effect of effects) {
    switch (effect.kind) {
      case 'scry':
      case 'surveil':
        steps.push({ kind: 'decide', decision: 'arrangeCards' });
        assumed.add(
          `${effect.kind} keeps the order, nothing to the ${effect.kind === 'scry' ? 'bottom' : 'graveyard'}`,
        );
        break;
      case 'may':
        steps.push({ kind: 'decide', decision: 'yesNo', yes: false });
        assumed.add('every "may" is declined');
        break;
      case 'let': {
        const inner = resolutionAnswers(effect.effects);
        if (typeof inner === 'string') return inner;
        steps.push(...inner.steps);
        for (const it of inner.assumed) assumed.add(it);
        break;
      }
      case 'if':
      case 'forEach':
      case 'repeat':
      case 'unlessPays': {
        const nested =
          effect.kind === 'if' ? [...effect.then, ...(effect.otherwise ?? [])] : effect.effects;
        const inner = resolutionAnswers(nested);
        if (typeof inner === 'string') return inner;
        if (inner.steps.length > 0) {
          return `a question is asked under \`${effect.kind}\`, and how often depends on the game`;
        }
        break;
      }
      default:
        break;
    }
  }
  return { steps, assumed: [...assumed] };
}

/** `name`, with what its answers assumed, when they assumed anything. */
function assuming(name: string, answers: Answers): string {
  return answers.assumed.length === 0 ? name : `${name} (assuming ${answers.assumed.join('; ')})`;
}

/**
 * The steps that resolve what was just put on the stack, answering on the way.
 *
 * `resolveStack` cannot stop half-way through a resolution, and a `decide` step
 * answers only the question already pending — so a resolution that asks
 * something starts with both seats passing priority in succession, which is
 * what resolves the top of the stack (CR 117.4), and then the engine waits at
 * the first question.
 */
function resolving(answers: Answers): Step[] {
  const pass: Step = { kind: 'pass' };
  return answers.steps.length === 0
    ? [{ kind: 'resolveStack' }]
    : [pass, pass, ...answers.steps, { kind: 'resolveStack' }];
}

function placement(key: string, label?: string): CardPlacement {
  return label === undefined ? { card: key } : { card: key, label };
}

function cast(
  key: string,
  targets: readonly string[],
  manaCost: string,
  modes: readonly number[] = [],
): Step {
  return {
    kind: 'cast',
    card: key,
    ...(modes.length === 0 ? {} : { modes }),
    ...(targets.length === 0 ? {} : { targets }),
    ...(manaCost.includes('{X}') ? { x: 1 } : {}),
  };
}

/**
 * Every creature candidate, with only the first one labelled.
 *
 * Labels are unique per game — the runner refuses two cards under one label —
 * and a scenario only ever names the first of them, so the rest ride along
 * unlabelled for a selector that has to have *a* creature to point at.
 */
function candidates(board: BaselineBoard, label: string): CardPlacement[] {
  return board.creatures.map((it, index) => placement(it.key, index === 0 ? label : undefined));
}

/** Seat one holds a creature, so a target that has to be theirs exists. */
function seatOne(board: BaselineBoard): PlayerSetup {
  const first = board.creatures[0];
  return first === undefined ? {} : { battlefield: [placement(first.key, FOE)] };
}

/** Two seats, as the engine's runner requires. */
function setupOf(mine: PlayerSetup, theirs: PlayerSetup): Scenario['setup'] {
  return { players: [mine, theirs] };
}

/** The printed number, or `null` when it is `*`, `1+*` or absent. */
function integer(printed: string | null | undefined): number | null {
  if (printed === undefined || printed === null) return null;
  return /^\d+$/.test(printed) ? Number(printed) : null;
}

/** Whether a keyword carries no parameter, and can therefore be asserted by name. */
function isSimpleKeyword(keyword: object): keyword is { readonly kind: string } {
  const keys = Object.keys(keyword);
  return keys.length === 1 && keys[0] === 'kind';
}

/** `first`, `second`, … — an ability index as a reader would say it. */
function ordinal(index: number): string {
  const names = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth'];
  return names[index] ?? `${String(index + 1)}th`;
}
