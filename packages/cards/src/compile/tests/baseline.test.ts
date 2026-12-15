/**
 * The baseline generator, on cards small enough to check by eye.
 *
 * Every scenario it writes is an assertion the engine will play, so the thing
 * worth testing here is not the JSON but the *decisions*: how much mana a cost
 * is worth, which target a selector gets, and — the one that matters most — when
 * a scenario is refused rather than guessed at. A generator that writes a
 * scenario it cannot support turns its own bug into a card's failing test.
 */

import { describe, expect, it } from 'vitest';

import type { CardDef } from '@mtg-lab/engine-client';

import { baselineBoard, baselineScenarios } from './baseline.js';
import type { Scenario, Step } from './scenario.js';

function card(over: Partial<CardDef> & { name: string }): CardDef {
  return {
    key: `test:${over.name.toLowerCase().replaceAll(' ', '-')}`,
    printed: {
      manaValue: 0,
      typeLine: 'Creature — Bear',
      types: ['creature'],
      oracleText: '',
    },
    abilities: [],
    support: { status: 'supported' },
    meta: { compilerVersion: 'fastpath', schemaVersion: 2, sourceHash: 'x' },
    ...over,
  };
}

const FOREST = card({
  name: 'Forest',
  printed: {
    manaValue: 0,
    typeLine: 'Basic Land — Forest',
    types: ['land'],
    subtypes: ['Forest'],
    supertypes: ['basic'],
    oracleText: '({T}: Add {G}.)',
  },
});

const MOUNTAIN = card({
  name: 'Mountain',
  printed: {
    manaValue: 0,
    typeLine: 'Basic Land — Mountain',
    types: ['land'],
    subtypes: ['Mountain'],
    supertypes: ['basic'],
    oracleText: '({T}: Add {R}.)',
  },
});

const BEAR = card({
  name: 'Grizzly Bears',
  printed: {
    manaValue: 2,
    typeLine: 'Creature — Bear',
    types: ['creature'],
    oracleText: '',
    manaCost: '{1}{G}',
    colors: ['G'],
    power: '2',
    toughness: '2',
  },
});

const BOARD = baselineBoard([FOREST, MOUNTAIN, BEAR]);

describe('baselineBoard', () => {
  it('reads the basics off their subtypes, one per colour', () => {
    expect([...baselineBoard([FOREST, MOUNTAIN]).lands]).toEqual([
      ['G', FOREST.key],
      ['R', MOUNTAIN.key],
    ]);
  });

  it('keeps a creature to point an effect at', () => {
    expect(baselineBoard([FOREST, BEAR]).creatures.map((it) => it.key)).toEqual([BEAR.key]);
  });

  it('does not offer a creature with a `*` for power, which no expectation can hold', () => {
    const star = card({
      name: 'Star',
      printed: {
        manaValue: 1,
        typeLine: 'Creature — Elemental',
        types: ['creature'],
        oracleText: '',
        power: '*',
        toughness: '*',
      },
    });
    expect(baselineBoard([star]).creatures).toEqual([]);
  });
});

describe('baselineScenarios', () => {
  it('casts for exactly the mana the card prints', () => {
    const { scenarios } = baselineScenarios(BEAR, BOARD);
    const cast = scenarios.find((scenario) => scenario.name.includes('is cast'));
    expect(cast).toBeDefined();

    // `{1}{G}` is two mana, so two Forests — not one per symbol and not a
    // battlefield of spare lands.
    const battlefield = cast?.setup.players[0]?.battlefield ?? [];
    expect(battlefield.filter((placed) => placed.card === FOREST.key)).toHaveLength(2);
    expect(cast?.expect).toContainEqual({ kind: 'zone', card: 'card', zone: 'battlefield' });
  });

  it('names the card under test by label, so a duplicated key cannot confuse it', () => {
    const { scenarios } = baselineScenarios(BEAR, BOARD);
    for (const scenario of scenarios) {
      const steps: readonly Step[] = scenario.steps ?? [];
      for (const step of steps) {
        if (step.kind === 'cast' || step.kind === 'activate' || step.kind === 'playLand') {
          expect(step.card).toBe('card');
        }
      }
    }
  });

  it('asserts the printed power and toughness, and the keywords on the card', () => {
    const keywords = card({
      name: 'Serra Angel',
      printed: {
        manaValue: 5,
        typeLine: 'Creature — Angel',
        types: ['creature'],
        oracleText: 'Flying\nVigilance',
        manaCost: '{3}{W}{W}',
        colors: ['W'],
        power: '4',
        toughness: '4',
      },
      abilities: [
        { kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } },
        { kind: 'keyword', text: 'Vigilance', keyword: { kind: 'vigilance' } },
      ],
    });
    const { scenarios } = baselineScenarios(keywords, BOARD);
    const characteristics = scenarios.find((scenario) => scenario.name.includes('characteristics'));
    expect(characteristics?.expect).toEqual([
      { kind: 'pt', card: 'card', power: 4, toughness: 4 },
      { kind: 'hasKeyword', card: 'card', keyword: { kind: 'flying' } },
      { kind: 'hasKeyword', card: 'card', keyword: { kind: 'vigilance' } },
    ]);
  });

  it('refuses a cast rather than inventing mana the index does not have', () => {
    // A white card with no Plains on the board: the scenario cannot be written,
    // and saying so is the only honest answer.
    const white = card({
      name: 'Savannah Lions',
      printed: {
        manaValue: 1,
        typeLine: 'Creature — Cat',
        types: ['creature'],
        oracleText: '',
        manaCost: '{W}',
        colors: ['W'],
        power: '2',
        toughness: '1',
      },
    });
    const { scenarios, skipped } = baselineScenarios(white, BOARD);
    expect(scenarios.some((scenario) => scenario.name.includes('is cast'))).toBe(false);
    expect(skipped.map((it) => it.what)).toContain('cast');
    expect(skipped.find((it) => it.what === 'cast')?.why).toContain('W');
  });

  it('points a targeted spell at a player, and an aura at a creature', () => {
    const shock = card({
      name: 'Shock',
      printed: {
        manaValue: 1,
        typeLine: 'Instant',
        types: ['instant'],
        oracleText: 'Shock deals 2 damage to any target.',
        manaCost: '{R}',
        colors: ['R'],
      },
      abilities: [
        {
          kind: 'spell',
          text: 'Shock deals 2 damage to any target.',
          targets: [{ kind: 'any' }],
          effects: [
            {
              kind: 'dealDamage',
              target: { kind: 'target', index: 0 },
              amount: { kind: 'const', value: 2 },
            },
          ],
        },
      ],
    });
    const aura = card({
      name: 'Pacifism',
      printed: {
        manaValue: 2,
        typeLine: 'Enchantment — Aura',
        types: ['enchantment'],
        subtypes: ['Aura'],
        oracleText: "Enchant creature\nEnchanted creature can't attack or block.",
        manaCost: '{1}{G}',
        colors: ['G'],
      },
      abilities: [
        {
          kind: 'keyword',
          text: 'Enchant creature',
          keyword: { kind: 'enchant', selector: { types: ['creature'] } },
        },
      ],
    });

    const shockStep = baselineScenarios(shock, BOARD).scenarios[0]?.steps?.[0];
    expect(shockStep).toMatchObject({ kind: 'cast', targets: ['player:1'] });

    const auraStep = baselineScenarios(aura, BOARD).scenarios[0]?.steps?.[0];
    expect(auraStep).toMatchObject({ kind: 'cast', targets: ['mine'] });
  });

  it('plays the first mode of a modal spell the board can give a target', () => {
    const abrade = card({
      name: 'Abrade',
      printed: {
        manaValue: 2,
        typeLine: 'Instant',
        types: ['instant'],
        oracleText: 'Choose one —\n• Destroy target artifact.\n• Deal 3 damage to target creature.',
        manaCost: '{1}{R}',
        colors: ['R'],
      },
      abilities: [
        {
          kind: 'spell',
          text: 'Choose one —',
          effects: [],
          modal: {
            min: 1,
            max: 1,
            modes: [
              {
                text: 'Destroy target artifact.',
                targets: [{ kind: 'object', selector: { types: ['artifact'] } }],
                effects: [{ kind: 'destroy', target: { kind: 'target', index: 0 } }],
              },
              {
                text: 'Deal 3 damage to target creature.',
                targets: [{ kind: 'object', selector: { types: ['creature'] } }],
                effects: [
                  {
                    kind: 'dealDamage',
                    target: { kind: 'target', index: 0 },
                    amount: { kind: 'const', value: 3 },
                  },
                ],
              },
            ],
          },
        },
      ],
    });

    const step = baselineScenarios(abrade, BOARD).scenarios[0]?.steps?.[0];
    expect(step).toMatchObject({ kind: 'cast', modes: [1], targets: ['foe'] });
  });

  it('skips an activated ability whose cost a scenario cannot pay', () => {
    const sac = card({
      name: 'Bake into a Pie',
      printed: {
        manaValue: 4,
        typeLine: 'Instant',
        types: ['instant'],
        oracleText: 'Destroy target creature.',
        manaCost: '{2}{G}{G}',
        colors: ['G'],
      },
      abilities: [
        {
          kind: 'activated',
          text: 'Sacrifice this: draw a card.',
          costs: [{ kind: 'sacrifice', what: { kind: 'self' } }],
          effects: [],
        },
      ],
    });
    const { skipped } = baselineScenarios(sac, BOARD);
    expect(skipped.find((it) => it.what === 'activated[0]')?.why).toContain('sacrifice');
  });

  it('plays a land from hand and nothing else for a vanilla basic', () => {
    const { scenarios } = baselineScenarios(FOREST, BOARD);
    expect(scenarios).toHaveLength(1);
    expect(scenarios[0]?.name).toBe('Forest is played from hand');
    expect(scenarios[0]?.steps).toEqual([{ kind: 'playLand', card: 'card' }]);
    expect(scenarios[0]?.expect).toEqual([
      { kind: 'zone', card: 'card', zone: 'battlefield' },
      { kind: 'tapped', card: 'card', tapped: false },
    ]);
  });

  it('says why a card has no scenario rather than writing a vacuous one', () => {
    const nothing = card({
      name: 'Mox Amber',
      printed: {
        manaValue: 0,
        typeLine: 'Artifact',
        types: ['artifact'],
        oracleText: '',
      },
    });
    const { scenarios, skipped } = baselineScenarios(nothing, BOARD);
    expect(scenarios).toEqual([]);
    expect(skipped.map((it) => it.what)).toContain('characteristics');
  });
});

describe('the questions a resolution asks', () => {
  const SELF = { kind: 'controller' } as const;
  const ONE = { kind: 'const', value: 1 } as const;
  function sorcery(name: string, effects: unknown[]): CardDef {
    return card({
      name,
      printed: {
        manaValue: 1,
        typeLine: 'Sorcery',
        types: ['sorcery'],
        oracleText: name,
        manaCost: '{R}',
        colors: ['R'],
      },
      abilities: [{ kind: 'spell', text: name, effects } as CardDef['abilities'][number]],
    });
  }

  it('keeps a scry in order and declines a may, and says so in the name', () => {
    const spell = sorcery('Scry and maybe', [
      { kind: 'scry', player: SELF, amount: ONE },
      {
        kind: 'may',
        prompt: 'Gain 1 life?',
        effects: [{ kind: 'gainLife', player: SELF, amount: ONE }],
      },
    ]);
    const [cast] = baselineScenarios(spell, BOARD).scenarios;

    // Both seats pass so the spell starts resolving, then each question in turn.
    expect(cast?.steps).toEqual([
      { kind: 'cast', card: 'card' },
      { kind: 'pass' },
      { kind: 'pass' },
      { kind: 'decide', decision: 'arrangeCards' },
      { kind: 'decide', decision: 'yesNo', yes: false },
      { kind: 'resolveStack' },
    ]);
    expect(cast?.name).toBe(
      'Scry and maybe is cast for its printed cost and resolves ' +
        '(assuming scry keeps the order, nothing to the bottom; every "may" is declined)',
    );
  });

  it('leaves a spell that asks nothing exactly as it was', () => {
    const [cast] = baselineScenarios(
      sorcery('Quiet', [{ kind: 'gainLife', player: SELF, amount: ONE }]),
      BOARD,
    ).scenarios;
    expect(cast?.steps).toEqual([{ kind: 'cast', card: 'card' }, { kind: 'resolveStack' }]);
    expect(cast?.name).toBe('Quiet is cast for its printed cost and resolves');
  });

  it('skips a question it cannot count in advance', () => {
    const spell = sorcery('Scry twice', [
      { kind: 'repeat', times: ONE, effects: [{ kind: 'surveil', player: SELF, amount: ONE }] },
    ]);
    const { scenarios, skipped } = baselineScenarios(spell, BOARD);
    expect(scenarios).toEqual([]);
    expect(skipped).toContainEqual({
      what: 'cast',
      why: 'a question is asked under `repeat`, and how often depends on the game',
    });
  });
});

describe('lands, mana and counterspells', () => {
  const ELF = card({
    name: 'Elf',
    printed: {
      manaValue: 1,
      typeLine: 'Creature — Elf',
      types: ['creature'],
      oracleText: '',
      manaCost: '{G}',
      colors: ['G'],
      power: '1',
      toughness: '1',
    },
  });
  const HERALD = card({
    name: 'Herald',
    printed: { ...ELF.printed, oracleText: 'When this creature enters, scry 1.' },
    abilities: [{ kind: 'triggered', text: 'When this creature enters, scry 1.' } as never],
  });
  const PROBED = baselineBoard([FOREST, MOUNTAIN, BEAR, HERALD, ELF]);

  /** "This land enters tapped. {T}: Add {G} or {R}." — optionally conditional. */
  function tapland(condition?: object): CardDef {
    return card({
      name: 'Gate',
      printed: {
        manaValue: 0,
        typeLine: 'Land — Gate',
        types: ['land'],
        oracleText: 'This land enters tapped.\n{T}: Add {G} or {R}.',
      },
      abilities: [
        {
          kind: 'static',
          text: 'This land enters tapped.',
          effect: { kind: 'entersTapped', affects: { kind: 'object', object: { kind: 'self' } } },
          ...(condition === undefined ? {} : { condition }),
        } as CardDef['abilities'][number],
        {
          kind: 'activated',
          text: '{T}: Add {G} or {R}.',
          costs: [{ kind: 'tap' }],
          effects: [{ kind: 'addMana', mana: '{G/R}', player: { kind: 'controller' } }],
          isManaAbility: true,
        },
      ],
    });
  }

  /** "Counter target <selector>." with an optional "unless its controller pays". */
  function counterspell(selector: object, unlessPays?: object[]): CardDef {
    return card({
      name: 'Scatter',
      printed: {
        manaValue: 2,
        typeLine: 'Instant',
        types: ['instant'],
        oracleText: 'Counter target creature spell.',
        manaCost: '{1}{G}',
        colors: ['G'],
      },
      abilities: [
        {
          kind: 'spell',
          text: 'Counter target creature spell.',
          targets: [{ kind: 'object', selector: { zone: 'stack', ...selector } }],
          effects: [
            {
              kind: 'counter',
              target: { kind: 'target', index: 0 },
              ...(unlessPays === undefined ? {} : { unlessPays }),
            },
          ],
        } as CardDef['abilities'][number],
      ],
    });
  }

  it('takes as a probe the first one-mana creature that asks nothing as it arrives', () => {
    expect([...PROBED.probes]).toEqual([['G', ELF.key]]);
  });

  it('expects a land that enters tapped to be tapped, and says so in the name', () => {
    const [played] = baselineScenarios(tapland(), PROBED).scenarios;
    expect(played?.name).toBe('Gate is played from hand and enters tapped');
    expect(played?.expect).toContainEqual({ kind: 'tapped', card: 'card', tapped: true });
  });

  it('asserts neither when a condition decides whether it enters tapped', () => {
    const [played] = baselineScenarios(tapland({ kind: 'never' }), PROBED).scenarios;
    expect(played?.expect).toEqual([{ kind: 'zone', card: 'card', zone: 'battlefield' }]);
  });

  it('spends each colour of a hybrid mana ability, and skips one it has no spell for', () => {
    const { scenarios, skipped } = baselineScenarios(tapland(), PROBED);
    const green = scenarios.find((it) => it.name === 'Gate pays {G} with its mana ability');
    expect(green?.setup.players[0]).toEqual({
      hand: [{ card: ELF.key, label: 'spell' }],
      battlefield: [{ card: 'test:gate', label: 'card' }],
    });
    expect(green?.steps).toEqual([{ kind: 'cast', card: 'spell' }, { kind: 'resolveStack' }]);
    expect(green?.expect).toContainEqual({ kind: 'tapped', card: 'card', tapped: true });
    expect(skipped.find((it) => it.what === 'mana[R]')?.why).toContain('{R}');
  });

  it("counters the opponent's creature spell, cast first and left on the stack", () => {
    const [counter] = baselineScenarios(counterspell({ types: ['creature'] }), PROBED).scenarios;
    expect(counter?.setup.active).toBe(1);
    expect(counter?.setup.players[1]?.hand).toEqual([{ card: ELF.key, label: 'spell' }]);
    expect(counter?.steps).toEqual([
      { kind: 'cast', card: 'spell' },
      { kind: 'cast', card: 'card', targets: ['spell'] },
      { kind: 'resolveStack' },
    ]);
    expect(counter?.expect).toEqual([
      { kind: 'zone', card: 'spell', zone: 'graveyard' },
      { kind: 'zone', card: 'card', zone: 'graveyard' },
      { kind: 'stackEmpty' },
    ]);
  });

  it('points "counter target spell" at the same creature spell', () => {
    const [counter] = baselineScenarios(counterspell({}), PROBED).scenarios;
    expect(counter?.steps?.[1]).toEqual({ kind: 'cast', card: 'card', targets: ['spell'] });
  });

  it('skips a spell target the probe does not meet, or a counter the opponent may pay off', () => {
    const noncreature = baselineScenarios(counterspell({ types: ['instant'] }), PROBED);
    expect(noncreature.skipped.find((it) => it.what === 'cast')?.why).toContain('creature spell');
    const taxing = baselineScenarios(counterspell({}, [{ kind: 'mana', mana: '{3}' }]), PROBED);
    expect(taxing.skipped.find((it) => it.what === 'cast')?.why).toContain('whether to pay');
    const ability = baselineScenarios(
      card({
        name: 'Mage',
        abilities: [
          {
            kind: 'activated',
            text: '{T}: Counter target spell.',
            costs: [{ kind: 'tap' }],
            targets: [{ kind: 'object', selector: { zone: 'stack' } }],
            effects: [{ kind: 'counter', target: { kind: 'target', index: 0 } }],
          },
        ],
      }),
      PROBED,
    );
    expect(ability.skipped.find((it) => it.what === 'activated[0]')?.why).toContain('spell');
    const unprobed = baselineScenarios(counterspell({}), BOARD);
    expect(unprobed.skipped.find((it) => it.what === 'cast')?.why).toContain('one-mana creature');
  });
});

/** The generated scenario a name matches, for the tests above. */
export type { Scenario };
