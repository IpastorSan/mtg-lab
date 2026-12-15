import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrate, openPoolDb, readMeta } from '../db/schema.js';
import { writePool, type PoolCard, type PoolPrinting } from '../pool/build.js';
import { countOwnedCards } from '../pool/queries.js';
import { checkAnchors, parseAnchor } from './anchors.js';
import { importCollection, parseCollection, readCollectionFile } from './import.js';

function printing(grpId: number, setCode: string): PoolPrinting {
  return {
    grpId,
    setCode,
    collectorNumber: String(grpId),
    rarity: 'mythic',
    isPrimary: true,
    artist: '',
    artId: grpId,
    abilities: [],
  };
}

function card(name: string, printings: PoolPrinting[]): PoolCard {
  return {
    oracleId: `oracle-${name}`,
    name,
    manaCost: '',
    manaValue: 0,
    typeLine: 'Creature',
    types: ['Creature'],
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
    rarityBest: 'mythic',
    legalStandard: true,
    isUb: false,
    imageNormal: null,
    imageArtCrop: null,
    scryfallId: `scry-${name}`,
    releasedAt: '2025-02-14',
    printings,
  };
}

/** The exporter's `examples/enriched.sample.json`, trimmed to what the import reads. */
const SAMPLE = {
  meta: { unique_cards: 5, total_copies: 6 },
  cards: [
    { grp_id: 94135, name: 'Lyra Dawnbringer', set: 'FDN', count: 1 },
    { grp_id: 67156, name: 'Lyra Dawnbringer', set: 'DAR', count: 1 },
    { grp_id: 68096, name: 'Vivien Reid', set: 'M19', count: 2 },
    { grp_id: 9135, name: 'Mind Stone', set: 'WTH', count: 1 },
    { grp_id: 68499, name: 'Dream Eater', set: 'GRN', count: 1 },
  ],
};

let db: DatabaseSync;
let dir: string;

function writeFixture(json: unknown): string {
  const file = join(dir, 'collection.json');
  writeFileSync(file, JSON.stringify(json));
  return file;
}

beforeEach(() => {
  db = openPoolDb(':memory:');
  migrate(db);
  writePool(db, [
    card('Lyra Dawnbringer', [printing(67156, 'DAR'), printing(94135, 'FDN')]),
    card('Vivien Reid', [printing(68096, 'M19')]),
    card('Omniscience', [printing(93874, 'FDN')]),
  ]);
  dir = mkdtempSync(join(tmpdir(), 'mtg-lab-collection-'));
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('importCollection', () => {
  it('imports the exporter shape and reports printings the pool lacks', () => {
    const file = writeFixture(SAMPLE);
    const result = importCollection(db, file);

    expect(result).toEqual({ rows: 5, totalCopies: 6, unknownGrpIds: [9135, 68499] });
    expect(readMeta(db, 'collection_file')).toBe(file);
    expect(readMeta(db, 'collection_imported_at')).toMatch(/^\d{4}-\d\d-\d\dT/);
    expect(countOwnedCards(db)).toBe(2);
  });

  it('takes a bare array too', () => {
    const result = importCollection(db, writeFixture([{ grp_id: 68096, count: 3 }]));
    expect(result).toEqual({ rows: 1, totalCopies: 3, unknownGrpIds: [] });
  });

  it('sums copies across printings in owned_by_oracle', () => {
    importCollection(db, writeFixture(SAMPLE));
    const rows = db
      .prepare('SELECT oracle_id, owned_total FROM owned_by_oracle ORDER BY oracle_id')
      .all()
      .map((row) => [row['oracle_id'], row['owned_total']]);
    expect(rows).toEqual([
      ['oracle-Lyra Dawnbringer', 2],
      ['oracle-Vivien Reid', 2],
    ]);
  });

  it('replaces the previous snapshot rather than adding to it', () => {
    importCollection(db, writeFixture(SAMPLE));
    importCollection(db, writeFixture([{ grp_id: 94135, count: 1 }]));
    const total = db.prepare('SELECT SUM(count) AS n FROM owned').get()?.['n'];
    expect(total).toBe(1);
  });

  it('refuses a grp_id listed twice and keeps the previous snapshot', () => {
    importCollection(db, writeFixture([{ grp_id: 94135, count: 1 }]));
    const twice = writeFixture([
      { grp_id: 68096, count: 1 },
      { grp_id: 68096, count: 2 },
    ]);
    expect(() => importCollection(db, twice)).toThrow();
    const rows = db.prepare('SELECT grp_id, count FROM owned').all();
    expect(rows).toEqual([{ grp_id: 94135, count: 1 }]);
  });

  it('refuses an entry without an integer grp_id and count', () => {
    expect(() => parseCollection({ cards: [{ grp_id: 1, count: 1 }, { grp_id: 'x' }] })).toThrow(
      'entry 1',
    );
    expect(() => parseCollection({ meta: {} })).toThrow('expected');
  });
});

describe('checkAnchors', () => {
  function check(...anchors: string[]): ReturnType<typeof checkAnchors> {
    const file = writeFixture(SAMPLE);
    importCollection(db, file);
    return checkAnchors(db, anchors.map(parseAnchor), readCollectionFile(file));
  }

  it('passes when every count matches, in the pool or by name in the file', () => {
    expect(check('Lyra Dawnbringer:2', 'Dream Eater:1')).toEqual([
      { name: 'Lyra Dawnbringer', expected: 2, found: 2, source: 'pool', status: 'ok' },
      { name: 'Dream Eater', expected: 1, found: 1, source: 'file', status: 'ok' },
    ]);
  });

  it('fails a wrong count, an unowned pool card and an unheard-of name', () => {
    expect(check('Vivien Reid:1', 'Omniscience:1', 'Nobody:1')).toEqual([
      { name: 'Vivien Reid', expected: 1, found: 2, source: 'pool', status: 'bad' },
      { name: 'Omniscience', expected: 1, found: 0, source: 'pool', status: 'bad' },
      { name: 'Nobody', expected: 1, found: 0, source: 'none', status: 'bad' },
    ]);
  });
});

describe('parseAnchor', () => {
  it('splits on the last colon', () => {
    expect(parseAnchor('Circle of Power: Reprise:3')).toEqual({
      name: 'Circle of Power: Reprise',
      expected: 3,
    });
  });

  it.each(['Lyra', 'Lyra:', ':2', 'Lyra:two', 'Lyra:-1'])('rejects %s', (text) => {
    expect(() => parseAnchor(text)).toThrow('is not "Name:count"');
  });
});
