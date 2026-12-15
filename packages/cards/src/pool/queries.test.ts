import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrate, openPoolDb } from '../db/schema.js';
import { writePool } from './build.js';
import type { PoolCard, PoolPrinting } from './build.js';
import {
  cardFaces,
  cardsByNamePrefix,
  cardTags,
  facetCounts,
  getCard,
  hasCardTags,
  listCardFacts,
  listCards,
  toFtsQuery,
} from './queries.js';
import type { CardColor } from './queries.js';

function printing(grpId: number, over: Partial<PoolPrinting> = {}): PoolPrinting {
  return {
    grpId,
    setCode: 'DFT',
    collectorNumber: String(grpId),
    rarity: 'rare',
    isPrimary: true,
    artist: 'Rebecca Guay',
    artId: grpId,
    abilities: [],
    ...over,
  };
}

function card(over: Partial<PoolCard> & Pick<PoolCard, 'name'>): PoolCard {
  return {
    oracleId: `oracle-${over.name}`,
    manaCost: '{1}{B}',
    manaValue: 2,
    typeLine: 'Instant',
    types: ['Instant'],
    subtypes: [],
    supertypes: [],
    colors: ['B'],
    colorIdentity: ['B'],
    power: null,
    toughness: null,
    loyalty: null,
    oracleText: '',
    keywords: [],
    layout: 'normal',
    rarityBest: 'rare',
    legalStandard: true,
    isUb: false,
    imageNormal: `https://cards.scryfall.io/normal/front/${over.name}.jpg`,
    imageArtCrop: null,
    scryfallId: `scry-${over.name}`,
    releasedAt: '2025-02-14',
    printings: [printing(1)],
    ...over,
  };
}

const murder = card({
  name: 'Murder',
  oracleText: 'Destroy target creature.',
  printings: [printing(100), printing(101, { setCode: 'FDN', isPrimary: false })],
});

const shock = card({
  name: 'Shock',
  manaCost: '{R}',
  manaValue: 1,
  colorIdentity: ['R'],
  rarityBest: 'common',
  oracleText: 'Shock deals 2 damage to any target. Put a counter on nothing.',
  printings: [printing(200, { setCode: 'M19', rarity: 'common' })],
});

const plains = card({
  name: 'Plains',
  manaCost: '',
  manaValue: 0,
  typeLine: 'Basic Land — Plains',
  colorIdentity: [],
  rarityBest: 'basic',
  legalStandard: true,
  printings: [printing(300, { rarity: 'basic' })],
});

const relic = card({
  name: 'Ancient Relic',
  manaCost: '{2}',
  manaValue: 2,
  typeLine: 'Artifact',
  colorIdentity: [],
  rarityBest: 'mythic',
  legalStandard: false,
  oracleText: 'Counter target spell.',
  printings: [printing(400, { rarity: 'mythic', artist: 'John Avon' })],
});

const fable = card({
  name: 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
  manaCost: '{2}{R} // ',
  typeLine: 'Enchantment — Saga // Enchantment Creature — Goblin Shaman',
  colorIdentity: ['R'],
  layout: 'transform',
  oracleText: 'Create a 2/2 red Goblin.\n//\n{1}, {T}: Copy target creature.',
  printings: [printing(500, { setCode: 'NEO' })],
});

const POOL = [murder, shock, plains, relic, fable];

let db: DatabaseSync;

beforeEach(() => {
  db = openPoolDb(':memory:');
  migrate(db);
  writePool(db, POOL);
});

afterEach(() => {
  db.close();
});

function names(options: Parameters<typeof listCards>[1] = {}): string[] {
  return listCards(db, options).cards.map((found) => found.name);
}

describe('listCards', () => {
  it('sorts by name and reports the page it actually returned', () => {
    const page = listCards(db, { pageSize: 2, page: 2 });

    expect(page.cards.map((found) => found.name)).toEqual(['Murder', 'Plains']);
    expect(page).toMatchObject({ total: 5, page: 2, pageSize: 2, pageCount: 3 });
  });

  it('clamps a page past the end rather than returning nothing', () => {
    expect(listCards(db, { pageSize: 2, page: 99 }).page).toBe(3);
  });

  it('matches a card that shares any selected colour, and colourless on its own', () => {
    expect(names({ filter: { colors: ['R'] } })).toEqual([
      'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      'Shock',
    ]);
    expect(names({ filter: { colors: ['C'] } })).toEqual(['Ancient Relic', 'Plains']);
    expect(names({ filter: { colors: ['B', 'C'] } })).toEqual([
      'Ancient Relic',
      'Murder',
      'Plains',
    ]);
  });

  it('matches a subset of the selected colours, colourless only when C is selected', () => {
    const subset = (colors: CardColor[]) => names({ filter: { colors, colorMatch: 'subset' } });
    expect(subset(['R'])).toEqual([
      'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      'Shock',
    ]);
    expect(subset(['B', 'R', 'C'])).toEqual([
      'Ancient Relic',
      'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      'Murder',
      'Plains',
      'Shock',
    ]);
    expect(subset(['C'])).toEqual(['Ancient Relic', 'Plains']);
  });

  it('matches subtypes and keywords case-insensitively, and leaves out Universes Beyond', () => {
    db.prepare(
      `UPDATE cards SET subtypes = '["Goblin","Shaman"]', keywords = '["Haste"]', is_ub = 1
       WHERE name LIKE 'Fable%'`,
    ).run();
    const fableName = 'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki';
    expect(names({ filter: { subtypes: ['goblin'] } })).toEqual([fableName]);
    expect(names({ filter: { keywords: ['HASTE', 'Flying'] } })).toEqual([fableName]);
    expect(names({ filter: { excludeUb: true } })).not.toContain(fableName);
  });

  it('filters by mana value range', () => {
    expect(names({ filter: { manaValueMin: 1, manaValueMax: 1 } })).toEqual(['Shock']);
    expect(names({ filter: { manaValueMax: 0 } })).toEqual(['Plains']);
  });

  it('matches a type on any face of the card', () => {
    // The Saga's back face is a creature; the type line carries both.
    expect(names({ filter: { types: ['Creature'] } })).toEqual([
      'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
    ]);
    expect(names({ filter: { types: ['Artifact', 'Land'] } })).toEqual(['Ancient Relic', 'Plains']);
  });

  it('filters by wildcard rarity and by Standard legality', () => {
    expect(names({ filter: { rarities: ['common', 'basic'] } })).toEqual(['Plains', 'Shock']);
    expect(names({ filter: { standardOnly: true } })).not.toContain('Ancient Relic');
  });

  it('adds up every printing a card is owned in', () => {
    db.prepare('INSERT INTO owned (grp_id, count) VALUES (100, 2), (101, 1), (200, 4)').run();

    expect(listCards(db, { filter: { ownedOnly: true }, sort: 'owned' }).cards).toMatchObject([
      { name: 'Shock', owned: 4 },
      { name: 'Murder', owned: 3 },
    ]);
  });

  it('restricts to the oracle ids it is given, and to nothing when given none', () => {
    expect(names({ filter: { oracleIds: [shock.oracleId] } })).toEqual(['Shock']);
    expect(names({ filter: { oracleIds: [] } })).toEqual([]);
  });

  it('ranks a name match above a body-text match', () => {
    expect(names({ filter: { text: 'shock' } })).toEqual(['Shock']);
    expect(names({ filter: { text: 'counter' } })).toEqual(['Ancient Relic', 'Shock']);
  });

  it('searches on a prefix of the last word', () => {
    expect(names({ filter: { text: 'mur' } })).toEqual(['Murder']);
  });

  it('treats punctuation as text rather than as FTS syntax', () => {
    expect(names({ filter: { text: 'mirror-breaker' } })).toEqual([
      'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
    ]);
    expect(names({ filter: { text: '"(*' } })).toHaveLength(5);
  });

  it('orders rarity by what a wildcard costs, not alphabetically', () => {
    expect(names({ sort: 'rarity' })).toEqual([
      'Plains',
      'Shock',
      'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      'Murder',
      'Ancient Relic',
    ]);
    expect(names({ sort: 'rarity', direction: 'desc' })[0]).toBe('Ancient Relic');
  });
});

describe('toFtsQuery', () => {
  it('quotes every term and lets the last one match a prefix', () => {
    expect(toFtsQuery("Pia's Revolution")).toBe('"pia" "s" "revolution"*');
  });

  it('is empty when there is nothing to search for', () => {
    expect(toFtsQuery('  ,. ')).toBe('');
  });
});

describe('cardTags', () => {
  it('reads the asked cards’ tags, sorted, across sources, and says whether there are any', () => {
    expect(hasCardTags(db)).toBe(false);
    const insert = db.prepare(
      'INSERT INTO card_tags (oracle_id, tag, source, confidence) VALUES (?, ?, ?, ?)',
    );
    insert.run(shock.oracleId, 'removal-creature', 'clef', 0.9);
    insert.run(shock.oracleId, 'removal-creature', 'manual', null);
    insert.run(shock.oracleId, 'removal-noncreature', 'clef', 0.8);
    insert.run(plains.oracleId, 'ramp', 'clef', 0.7);
    expect(hasCardTags(db)).toBe(true);
    expect(cardTags(db, [shock.oracleId, murder.oracleId])).toEqual(
      new Map([[shock.oracleId, ['removal-creature', 'removal-noncreature']]]),
    );
    expect(cardTags(db, [])).toEqual(new Map());
  });
});

describe('cardsByNamePrefix', () => {
  const byPrefix = (text: string) =>
    cardsByNamePrefix(db, text, 5).map((id) => POOL.find((c) => c.oracleId === id)?.name);

  it('matches names by word prefix, legal cards first', () => {
    expect(byPrefix('mirror-br')).toEqual([fable.name]);
    expect(byPrefix('m')).toEqual(['Murder', fable.name]);
  });

  it('finds a card that is not Standard-legal too', () => {
    expect(byPrefix('a')).toEqual(['Ancient Relic']);
    expect(byPrefix('relic')).toEqual(['Ancient Relic']);
  });

  it('matches names only, not rules text', () => {
    expect(byPrefix('destroy')).toEqual([]);
    expect(byPrefix(' ')).toEqual([]);
  });
});

describe('getCard', () => {
  it('returns null for an oracle id the pool does not have', () => {
    expect(getCard(db, 'nope')).toBeNull();
  });

  it('credits every printing, primary first, with what is owned of it', () => {
    db.prepare('INSERT INTO owned (grp_id, count) VALUES (101, 2)').run();

    const detail = getCard(db, murder.oracleId);

    expect(detail?.printings).toEqual([
      expect.objectContaining({
        setCode: 'DFT',
        isPrimary: true,
        artist: 'Rebecca Guay',
        owned: 0,
      }),
      expect.objectContaining({ setCode: 'FDN', isPrimary: false, owned: 2 }),
    ]);
    expect(detail?.owned).toBe(2);
  });
});

describe('cardFaces', () => {
  it('leaves a single-faced card as one face on its own image', () => {
    const detail = getCard(db, shock.oracleId);

    expect(detail?.faces).toEqual([
      {
        name: 'Shock',
        manaCost: '{R}',
        typeLine: 'Instant',
        oracleText: shock.oracleText,
        image: shock.imageNormal,
      },
    ]);
  });

  it('splits a transform card and asks Scryfall for the back image', () => {
    const detail = getCard(db, fable.oracleId);

    expect(detail?.faces.map((face) => face.name)).toEqual([
      'Fable of the Mirror-Breaker',
      'Reflection of Kiki-Jiki',
    ]);
    expect(detail?.faces[1]).toMatchObject({
      manaCost: '',
      typeLine: 'Enchantment Creature — Goblin Shaman',
      oracleText: '{1}, {T}: Copy target creature.',
      image: `https://api.scryfall.com/cards/${fable.scryfallId}?format=image&version=normal&face=back`,
    });
  });

  it('keeps both halves of a one-image layout on the one image', () => {
    const adventure = {
      ...fable,
      layout: 'adventure',
      name: 'Bonecrusher Giant // Stomp',
      imageNormal: 'https://cards.scryfall.io/normal/front/bonecrusher.jpg',
    };

    expect(
      cardFaces({ ...adventure, colorIdentity: [], owned: 0 }).map((face) => face.image),
    ).toEqual([adventure.imageNormal, adventure.imageNormal]);
  });
});

describe('facetCounts', () => {
  it('counts the pool per filter option', () => {
    db.prepare('INSERT INTO owned (grp_id, count) VALUES (200, 4)').run();

    const facets = facetCounts(db);

    expect(facets).toMatchObject({ total: 5, standard: 4, owned: 1, manaValueMax: 2 });
    expect(facets.colors).toContainEqual({ value: 'R', cards: 2 });
    expect(facets.colors).toContainEqual({ value: 'C', cards: 2 });
    expect(facets.rarities).toContainEqual({ value: 'mythic', cards: 1 });
    expect(facets.types).toContainEqual({ value: 'Land', cards: 1 });
    expect(facets.roles).toEqual([]);
  });

  it('counts roles, most common first, and leaves prefixed tags out', () => {
    const tag = db.prepare('INSERT INTO card_tags (oracle_id, tag, source) VALUES (?, ?, ?)');
    tag.run('oracle-Murder', 'removal-creature', 'clef');
    tag.run('oracle-Murder', 'removal-creature', 'manual');
    tag.run('oracle-Shock', 'removal-creature', 'clef');
    tag.run('oracle-Shock', 'speed:instant', 'clef');
    tag.run('oracle-Plains', 'ramp', 'clef');

    expect(facetCounts(db).roles).toEqual([
      { value: 'removal-creature', cards: 2 },
      { value: 'ramp', cards: 1 },
    ]);
  });
});

describe('listCardFacts', () => {
  it('lists every card with its legality and its printings, primary first', () => {
    const facts = listCardFacts(db);

    expect(facts.map((found) => found.name)).toEqual([
      'Ancient Relic',
      'Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      'Murder',
      'Plains',
      'Shock',
    ]);
    expect(facts.find((found) => found.name === 'Murder')).toEqual({
      oracleId: 'oracle-Murder',
      name: 'Murder',
      manaCost: '{1}{B}',
      manaValue: 2,
      typeLine: 'Instant',
      oracleText: 'Destroy target creature.',
      legalStandard: true,
      isUb: false,
      printings: [
        { set: 'DFT', collectorNumber: '100' },
        { set: 'FDN', collectorNumber: '101' },
      ],
    });
    expect(facts.find((found) => found.name === 'Ancient Relic')?.legalStandard).toBe(false);
  });
});
