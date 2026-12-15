/**
 * A small in-memory pool for the tests: written into `:memory:` SQLite through
 * the pipeline's own `writePool`, then read back through `openPool`, so the
 * tests cover the same path the real `data/cards.sqlite` takes.
 */
import type { DatabaseSync } from 'node:sqlite';

import { migrate, openPoolDb, writePool, type PoolCard } from '@mtg-lab/cards';

import type { CardPool } from './pool.js';
import { openPool } from './pool.js';

let grpId = 1000;

export interface FixtureCard extends Partial<PoolCard> {
  readonly name: string;
  readonly set?: string;
  readonly number?: string;
}

/** A pool card with test defaults: a common FDN instant with no text, unless told otherwise. */
export function fixtureCard({ set = 'FDN', number, ...over }: FixtureCard): PoolCard {
  grpId += 1;
  return {
    oracleId: `oracle-${over.name.toLowerCase().replace(/[^a-z]+/g, '-')}`,
    manaCost: '',
    manaValue: 0,
    typeLine: 'Instant',
    types: [],
    subtypes: [],
    supertypes: [],
    colors: [],
    colorIdentity: [],
    power: null,
    toughness: null,
    loyalty: null,
    oracleText: '',
    keywords: [],
    layout: 'normal',
    rarityBest: 'common',
    legalStandard: true,
    isUb: false,
    imageNormal: null,
    imageArtCrop: null,
    scryfallId: `scry-${over.name}`,
    releasedAt: '2025-01-01',
    printings: [
      {
        grpId,
        setCode: set,
        collectorNumber: number ?? String(grpId),
        rarity: 'common',
        isPrimary: true,
        artist: '',
        artId: grpId,
        abilities: [],
      },
    ],
    ...over,
  };
}

export const FIXTURE_CARDS: readonly PoolCard[] = [
  fixtureCard({ name: 'Shock', manaCost: '{R}', manaValue: 1, number: '88' }),
  fixtureCard({ name: 'Murder', manaCost: '{1}{B}{B}', manaValue: 3, number: '65' }),
  fixtureCard({
    name: "Healer's Hawk",
    manaCost: '{W}',
    manaValue: 1,
    typeLine: 'Creature — Bird',
  }),
  fixtureCard({
    name: 'Boros Recruit',
    manaCost: '{R/W}',
    manaValue: 1,
    typeLine: 'Creature — Goblin Soldier',
  }),
  fixtureCard({
    name: 'Serra Angel',
    manaCost: '{3}{W}{W}',
    manaValue: 5,
    typeLine: 'Creature — Angel',
  }),
  fixtureCard({
    name: 'Colossal Dreadmaw',
    manaCost: '{4}{G}{G}{G}{G}',
    manaValue: 8,
    typeLine: 'Creature — Dinosaur',
  }),
  fixtureCard({
    name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
    manaCost: '{2}{R} // ',
    manaValue: 3,
    typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
    layout: 'transform',
    set: 'NEO',
    number: '141',
  }),
  fixtureCard({ name: 'Plains', typeLine: 'Basic Land — Plains', number: '272' }),
  fixtureCard({
    name: 'Mountain',
    typeLine: 'Basic Land — Mountain',
    oracleText: '({T}: Add {R}.)',
    number: '279',
  }),
  fixtureCard({
    name: 'Blossoming Sands',
    typeLine: 'Land',
    oracleText:
      'Blossoming Sands enters tapped.\nWhen Blossoming Sands enters, you gain 1 life.\n{T}: Add {G} or {W}.',
    number: '257',
  }),
  fixtureCard({
    name: 'Cascading Cataracts',
    typeLine: 'Indestructible Land',
    oracleText:
      'Indestructible\n{T}: Add {C}.\n{5}, {T}: Add five mana in any combination of colors.',
    number: '240',
  }),
  fixtureCard({
    name: 'Command Tower',
    typeLine: 'Land',
    oracleText: '{T}: Add one mana of any color in your commander’s color identity.',
    number: '351',
  }),
  fixtureCard({
    name: 'Relentless Rats',
    manaCost: '{1}{B}{B}',
    manaValue: 3,
    typeLine: 'Creature — Rat',
    oracleText: 'A deck can have any number of cards named Relentless Rats.',
  }),
  fixtureCard({ name: 'Ancient Relic', manaCost: '{2}', manaValue: 2, legalStandard: false }),
  fixtureCard({
    name: 'Cloud, Midgar Mercenary',
    manaCost: '{W}{W}',
    manaValue: 2,
    typeLine: 'Legendary Creature — Human Soldier Mercenary',
    isUb: true,
    set: 'FIN',
    number: '10',
  }),
];

/** These cards in a fresh `:memory:` database, left open for the caller. */
export function poolDbOf(cards: readonly PoolCard[]): DatabaseSync {
  const db = openPoolDb(':memory:');
  migrate(db);
  writePool(db, cards);
  return db;
}

/** The fixture cards in a fresh `:memory:` database, left open for the caller. */
export function fixtureDb(): DatabaseSync {
  return poolDbOf(FIXTURE_CARDS);
}

/** The fixture pool, freshly written. */
export function fixturePool(): CardPool {
  const db = fixtureDb();
  try {
    return openPool(db);
  } finally {
    db.close();
  }
}

/** A fixture card's oracle id and name, as an edit takes it. */
export function ref(name: string): { oracleId: string; name: string } {
  const found = FIXTURE_CARDS.find((fixture) => fixture.name === name);
  if (found === undefined) throw new Error(`no fixture card named ${name}`);
  return { oracleId: found.oracleId, name: found.name };
}
