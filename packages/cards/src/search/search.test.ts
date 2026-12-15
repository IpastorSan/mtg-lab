import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrate, openPoolDb } from '../db/schema.js';
import { writePool, type PoolCard } from '../pool/build.js';
import type { Embedder } from './embed.js';
import { fuse, searchCards, toFtsAnyQuery, type SearchOptions } from './search.js';
import { EMBEDDING_DIMENSIONS, openVecDb, VecWriter } from './vec.js';

let nextGrpId = 1;

function card(over: Partial<PoolCard> & Pick<PoolCard, 'name'>): PoolCard {
  return {
    oracleId: over.name,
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
    rarityBest: 'common',
    legalStandard: true,
    isUb: false,
    imageNormal: null,
    imageArtCrop: null,
    scryfallId: `scry-${over.name}`,
    releasedAt: '2025-02-14',
    printings: [
      {
        grpId: nextGrpId++,
        setCode: 'FDN',
        collectorNumber: '1',
        rarity: 'common',
        isPrimary: true,
        artist: '',
        artId: 0,
        abilities: [],
      },
    ],
    ...over,
  };
}

const removal = { colors: ['B'], colorIdentity: ['B'] } as const;
const POOL: PoolCard[] = [
  card({ name: 'Murder', manaValue: 3, oracleText: 'Destroy target creature.', ...removal }),
  card({ name: 'Doom Blade', oracleText: 'Destroy target nonblack creature.', ...removal }),
  card({
    name: 'Mortify',
    manaValue: 3,
    colorIdentity: ['W', 'B'],
    oracleText: 'Destroy target creature or enchantment.',
  }),
  card({
    name: 'Shock',
    manaValue: 1,
    colorIdentity: ['R'],
    oracleText: 'Shock deals 2 damage to any target.',
  }),
  card({
    name: 'Divination',
    manaValue: 3,
    typeLine: 'Sorcery',
    colorIdentity: ['U'],
    oracleText: 'Draw two cards.',
  }),
  card({ name: 'Grizzly Bears', typeLine: 'Creature — Bear', colorIdentity: ['G'] }),
  card({
    name: 'Serra Angel',
    manaValue: 5,
    typeLine: 'Creature — Angel',
    colorIdentity: ['W'],
    keywords: ['Flying', 'Vigilance'],
    oracleText: 'Flying, vigilance',
  }),
  card({
    name: 'Ornithopter',
    manaValue: 0,
    typeLine: 'Artifact Creature — Thopter',
    colorIdentity: [],
    keywords: ['Flying'],
    oracleText: 'Flying',
  }),
  card({ name: 'Rotated Removal', oracleText: 'Destroy target creature.', legalStandard: false }),
  card({ name: 'Crossover Removal', oracleText: 'Destroy target creature.', isUb: true }),
];

/** A unit vector along one axis, nudged towards a second when asked. */
function axis(index: number, towards?: number): Float32Array {
  const vector = new Float32Array(EMBEDDING_DIMENSIONS);
  vector[index] = 1;
  if (towards !== undefined) vector[towards] = 0.5;
  return vector;
}

/**
 * Every card but Mortify gets a vector of its own axis, so the kNN list is
 * whatever the query vector is nearest to, and Mortify can only be found by
 * its words.
 */
function writeVectors(db: DatabaseSync): void {
  const writer = new VecWriter(db);
  const meta = db.prepare(
    "INSERT INTO card_embed_meta (oracle_id, model, text_hash) VALUES (?, 'stub', '')",
  );
  POOL.forEach((pooled, index) => {
    if (pooled.name === 'Mortify') return;
    writer.write(pooled.oracleId, axis(index));
    meta.run(pooled.oracleId);
  });
}

/** An embedder that answers every query with one vector and remembers what it was asked. */
function stubEmbedder(vector: Float32Array): Embedder & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    embed(texts) {
      asked.push(...texts);
      return Promise.resolve(texts.map(() => vector));
    },
  };
}

const SHOCK = 3;
const MURDER = 0;

let db: DatabaseSync;

beforeEach(() => {
  db = openVecDb(':memory:');
  writePool(db, POOL);
  writeVectors(db);
});

afterEach(() => {
  db.close();
});

async function names(options: SearchOptions): Promise<string[]> {
  const result = await searchCards(db, options);
  return result.hits.map((hit) => hit.card.name);
}

describe('searchCards', () => {
  it('ranks a card both retrievers found above one only either of them found', async () => {
    // Nearest Shock, then Murder; Mortify has no vector, so only its words count.
    const embedder = stubEmbedder(axis(SHOCK, MURDER));
    const result = await searchCards(db, { query: 'destroy creature', embedder });

    expect(result.mode).toBe('hybrid');
    const [first, ...rest] = result.hits;
    expect(first).toMatchObject({ card: { name: 'Murder' }, vecRank: 2 });
    expect(first?.ftsRank).toBeDefined();
    expect(rest.find((hit) => hit.card.name === 'Shock')).toMatchObject({ vecRank: 1 });
    expect(rest.find((hit) => hit.card.name === 'Shock')?.ftsRank).toBeUndefined();
    expect(rest.find((hit) => hit.card.name === 'Mortify')?.vecRank).toBeUndefined();
    expect(embedder.asked).toHaveLength(1);
    expect(embedder.asked[0]).toMatch(/destroy creature$/);
  });

  it('narrows both retrievers to the filter, legal and non-UB by default', async () => {
    const embedder = stubEmbedder(axis(SHOCK));
    const found = await names({
      query: 'destroy target creature',
      filter: { colors: ['B'], maxManaValue: 2 },
      embedder,
    });

    // Shock is nearest but red; the rotated and UB removal are black but out.
    expect(found.sort()).toEqual(['Doom Blade', 'Ornithopter']);
  });

  it("takes the pool's own filter as it is, defaults and all left to the caller", async () => {
    const embedder = stubEmbedder(axis(SHOCK));
    // `any`: Mortify shares black, which a mono-black deck's filter refuses.
    const found = await names({
      query: 'destroy target creature',
      poolFilter: { colors: ['B'], colorMatch: 'any', standardOnly: true },
      embedder,
    });
    const deck = await names({
      query: 'destroy target creature',
      filter: { colors: ['B'] },
      embedder,
    });

    expect(found).not.toContain('Shock');
    expect(found).toContain('Mortify');
    expect(deck).not.toContain('Mortify');
  });

  it('lists the filter by mana value, then name, when there is no query', async () => {
    const embedder = stubEmbedder(axis(0));
    const result = await searchCards(db, { filter: { colors: ['W', 'B'] }, embedder });

    expect(result.mode).toBe('filter');
    expect(result.hits.map((hit) => hit.card.name)).toEqual([
      'Ornithopter',
      'Doom Blade',
      'Mortify',
      'Murder',
      'Serra Angel',
    ]);
    expect(embedder.asked).toEqual([]);
    expect(
      await names({ filter: { colors: ['W', 'B'], colorless: false, maxManaValue: 0 } }),
    ).toEqual([]);
  });

  it('hides unowned cards when asked, and says how many copies of the rest', async () => {
    const murderPrinting = POOL[MURDER]?.printings[0]?.grpId ?? 0;
    db.prepare('INSERT INTO owned (grp_id, count) VALUES (?, 3)').run(murderPrinting);
    const embedder = stubEmbedder(axis(SHOCK));

    const result = await searchCards(db, {
      query: 'creature',
      filter: { ownedOnly: true },
      embedder,
    });
    expect(result.hits).toMatchObject([{ card: { name: 'Murder' }, owned: 3 }]);
  });

  it('runs on words alone, without loading a model, when the pool has no vectors', async () => {
    const plain = openPoolDb(':memory:');
    try {
      migrate(plain);
      writePool(plain, POOL);
      const embedder: Embedder = {
        embed: () => Promise.reject(new Error('the model should not be loaded')),
      };

      const result = await searchCards(plain, { query: 'draw cards', embedder });
      expect(result.mode).toBe('text');
      expect(result.hits.map((hit) => hit.card.name)).toEqual(['Divination']);
    } finally {
      plain.close();
    }
  });

  it('keeps cards with any of the roles, or with all of them when asked', async () => {
    const tag = db.prepare(
      "INSERT INTO card_tags (oracle_id, tag, source, confidence) VALUES (?, ?, 'clef', 0.9)",
    );
    tag.run('Murder', 'removal-creature');
    tag.run('Mortify', 'removal-creature');
    tag.run('Mortify', 'removal-noncreature');
    tag.run('Divination', 'card-advantage');

    const roles = ['removal-noncreature', 'card-advantage'];
    expect(await names({ filter: { roles } })).toEqual(['Divination', 'Mortify']);
    expect(await names({ filter: { roles: ['removal-creature'], maxManaValue: 2 } })).toEqual([]);
    expect(
      await names({
        filter: { roles: ['removal-creature', 'removal-noncreature'], rolesMatch: 'all' },
      }),
    ).toEqual(['Mortify']);
    const embedder = stubEmbedder(axis(SHOCK));
    expect(
      await names({ query: 'destroy', embedder, filter: { roles: ['removal-creature'] } }),
    ).toEqual(expect.arrayContaining(['Murder', 'Mortify']));
    expect(await names({ query: 'destroy', embedder, filter: { roles: ['sweeper'] } })).toEqual([]);
  });

  it('stops at the limit', async () => {
    expect(
      await names({ query: 'creature', limit: 2, embedder: stubEmbedder(axis(0)) }),
    ).toHaveLength(2);
  });
});

describe('fuse', () => {
  it('scores Σ weight / (60 + rank) and lets the weights favour one list', () => {
    expect(fuse(['a', 'b'], ['b'], {})).toEqual([
      { oracleId: 'b', score: 1 / 62 + 1 / 61, ftsRank: 2, vecRank: 1 },
      { oracleId: 'a', score: 1 / 61, ftsRank: 1 },
    ]);
    expect(fuse(['a'], ['b'], { text: 0.5 }).map((entry) => entry.oracleId)).toEqual(['b', 'a']);
  });
});

describe('toFtsAnyQuery', () => {
  it('ORs the words that say something, quoted, finding singulars from plurals', () => {
    expect(toFtsAnyQuery('a cheap instant that destroys creatures')).toBe(
      '"cheap" OR "instant" OR "destroy"* OR "creature"*',
    );
    expect(toFtsAnyQuery('the "(*')).toBe('');
  });
});
