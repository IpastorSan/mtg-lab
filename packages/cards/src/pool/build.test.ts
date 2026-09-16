import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrate, openPoolDb, readMeta } from '../db/schema.js';
import type { MtgaCard } from '../mtga/db.js';
import type { ScryfallCard } from '../scryfall/types.js';
import { joinPool, writePool } from './build.js';

function scryfall(card: Partial<ScryfallCard> & Pick<ScryfallCard, 'name'>): ScryfallCard {
  return {
    id: `scry-${card.name}`,
    oracle_id: `oracle-${card.name}`,
    set: 'dft',
    set_type: 'expansion',
    collector_number: '1',
    rarity: 'rare',
    layout: 'normal',
    cmc: 1,
    color_identity: [],
    keywords: [],
    legalities: { standard: 'legal' },
    games: ['arena', 'paper'],
    digital: false,
    promo: false,
    released_at: '2025-02-14',
    ...card,
  };
}

function mtga(card: Partial<MtgaCard> & Pick<MtgaCard, 'grpId' | 'name'>): MtgaCard {
  return {
    set: 'DFT',
    collectorNumber: '1',
    rarity: 4,
    isPrimary: true,
    isDigitalOnly: false,
    isRebalanced: false,
    manaCost: '{1}',
    manaValue: 1,
    power: '',
    toughness: '',
    typeLine: 'Instant',
    types: ['Instant'],
    subtypes: [],
    supertypes: [],
    colors: ['B'],
    colorIdentity: ['B'],
    oracleText: '',
    flavorText: '',
    artist: 'Someone',
    artId: 1,
    abilities: [],
    ...card,
  };
}

const murder = scryfall({
  name: 'Murder',
  arena_id: 100,
  oracle_text: 'Destroy target creature.',
  keywords: ['Lifelink'],
});
const shock = scryfall({ name: 'Shock', oracle_text: 'Shock deals 2 damage to any target.' });
const paperOnly = scryfall({ name: 'Paper Only', oracle_text: 'Does nothing here.' });

describe('joinPool', () => {
  it('matches a printing by arena id even when the names differ', () => {
    // MTGA renames nothing, but the arena id is the authoritative key: trust it
    // over a name that has been retranslated or reprinted differently.
    const rows = [mtga({ grpId: 100, name: 'Not The Same Name' })];

    const [card] = joinPool([murder], rows);

    expect(card?.printings.map((printing) => printing.grpId)).toEqual([100]);
  });

  it('falls back to the exact English name', () => {
    const rows = [
      mtga({ grpId: 200, name: 'Shock', set: 'M19', rarity: 2 }),
      mtga({ grpId: 201, name: 'Shock', set: 'FDN', rarity: 2, isPrimary: false }),
    ];

    const [card] = joinPool([shock], rows);

    expect(card?.printings.map((printing) => printing.setCode)).toEqual(['M19', 'FDN']);
    expect(card?.rarityBest).toBe('common');
  });

  it('leaves a pool card with no Arena printing unmatched', () => {
    const cards = joinPool([paperOnly], [mtga({ grpId: 300, name: 'Something Else' })]);

    expect(cards).toHaveLength(1);
    expect(cards[0]?.printings).toEqual([]);
  });

  it('skips rebalanced and digital-only printings', () => {
    const rows = [
      mtga({ grpId: 400, name: 'Shock', isRebalanced: true }),
      mtga({ grpId: 401, name: 'Shock', isDigitalOnly: true }),
    ];

    expect(joinPool([shock], rows)[0]?.printings).toEqual([]);
  });

  it('matches a double-faced card by its front face', () => {
    const dfc = scryfall({
      name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      layout: 'transform',
      card_faces: [
        { name: 'Fable of the Mirror-Breaker', oracle_text: 'Create a 2/2 red Goblin' },
        { name: 'Reflection of Kiki-Jiki', oracle_text: '{1}, {T}: Copy' },
      ],
    });

    const [card] = joinPool([dfc], [mtga({ grpId: 500, name: 'Fable of the Mirror-Breaker' })]);

    expect(card?.printings.map((printing) => printing.grpId)).toEqual([500]);
    expect(card?.oracleText).toContain('Create a 2/2 red Goblin');
  });

  it('takes the type split from the primary printing and the cheapest rarity of any', () => {
    const rows = [
      mtga({ grpId: 600, name: 'Murder', rarity: 3, isPrimary: false }),
      mtga({
        grpId: 601,
        name: 'Murder',
        rarity: 5,
        types: ['Instant'],
        supertypes: [],
        subtypes: ['Arcane'],
      }),
    ];

    const [card] = joinPool([murder], rows);

    expect(card?.rarityBest).toBe('uncommon');
    expect(card?.subtypes).toEqual(['Arcane']);
  });
});

describe('writePool', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = openPoolDb(':memory:');
    migrate(db);
  });

  afterEach(() => {
    db.close();
  });

  const rows = [
    mtga({
      grpId: 100,
      name: 'Murder',
      abilities: [
        {
          id: 7,
          textId: 70,
          text: 'Destroy target creature.',
          category: 4,
          subCategory: 0,
          tags: [3],
        },
      ],
    }),
    mtga({ grpId: 200, name: 'Shock', set: 'M19' }),
  ];

  it('writes cards, printings and abilities, and the provenance it was given', () => {
    const counts = writePool(db, joinPool([murder, shock, paperOnly], rows), { built_at: 'now' });

    expect(counts).toEqual({ cards: 3, printings: 2, abilities: 1 });
    expect(readMeta(db, 'built_at')).toBe('now');
  });

  it('indexes the oracle text for search', () => {
    writePool(db, joinPool([murder, shock, paperOnly], rows));

    const names = db
      .prepare("SELECT name FROM cards_fts WHERE cards_fts MATCH 'destroy target creature'")
      .all()
      .map((row) => String(row['name']));

    expect(names).toEqual(['Murder']);
  });

  it('replaces the pool on a rebuild and keeps the collection', () => {
    writePool(db, joinPool([murder, shock, paperOnly], rows));
    db.prepare('INSERT INTO owned (grp_id, count) VALUES (100, 4)').run();

    const counts = writePool(db, joinPool([murder], rows));

    expect(counts).toEqual({ cards: 1, printings: 1, abilities: 1 });
    expect(db.prepare('SELECT count FROM owned WHERE grp_id = 100').get()?.['count']).toBe(4);
  });
});
