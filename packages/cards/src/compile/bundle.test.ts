import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CardDef } from '@mtg-lab/engine-client';

import { migrate, openPoolDb } from '../db/schema.js';
import { buildBundle, sourceHash } from './bundle.js';
import { CompiledCorpus } from './corpus.js';
import { seedPool } from './compile.fixtures.js';
import { PoolCardSource, type CompileInput } from './source.js';
import { canonicalJson } from './text.js';

describe('canonicalJson', () => {
  it('does not depend on the order keys were written in', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 2, c: 3 }] })).toBe(
      canonicalJson({ a: [{ c: 3, d: 2 }], b: 1 }),
    );
  });

  it('drops undefined rather than writing it', () => {
    expect(canonicalJson({ a: 1, b: undefined })).toBe('{"a":1}');
  });
});

describe('buildBundle', () => {
  let db: DatabaseSync;
  let source: PoolCardSource;

  beforeEach(() => {
    db = openPoolDb(':memory:');
    migrate(db);
    seedPool(db);
    source = new PoolCardSource(db);
  });

  afterEach(() => {
    db.close();
  });

  function input(name: string): CompileInput {
    const found = source.get(name);
    if (found === null) throw new Error(`fixture ${name} is missing`);
    return found;
  }

  it('splits the oracle text into lines with the reminder text gone', () => {
    expect(buildBundle(input('Serra Angel')).lines).toEqual(['Flying', 'Vigilance']);
  });

  it('gives a basic land no lines at all, because all it prints is reminder text', () => {
    expect(buildBundle(input('Plains')).lines).toEqual([]);
  });

  it('hashes the same card the same way twice', () => {
    expect(buildBundle(input('Serra Angel')).sourceHash).toBe(
      buildBundle(input('Serra Angel')).sourceHash,
    );
  });

  it('hashes the same whatever the corpus holds, because few-shots are not in it', () => {
    const bare = buildBundle(input('Serra Angel'), new CompiledCorpus([]));
    const seeded = buildBundle(input('Serra Angel'), new CompiledCorpus([serraLike()]));
    expect(seeded.fewShots).not.toEqual(bare.fewShots);
    expect(seeded.sourceHash).toBe(bare.sourceHash);
  });

  it('hashes differently when a single fact about the card moves', () => {
    const before = sourceHash(input('Serra Angel'));
    const after = sourceHash({ ...input('Serra Angel'), oracleText: 'Flying' });
    expect(after).not.toBe(before);
  });

  it('offers neighbours that share a keyword', () => {
    const corpus = new CompiledCorpus([serraLike()]);
    expect(buildBundle(input('Cloudkin Seer'), corpus).fewShots.map((card) => card.name)).toEqual([
      'Storm Crow',
    ]);
  });
});

/** A compiled flier, for the corpus to offer as a neighbour. */
function serraLike(): CardDef {
  return {
    key: 'oracle-storm-crow',
    name: 'Storm Crow',
    printed: {
      manaValue: 2,
      typeLine: 'Creature — Bird',
      types: ['creature'],
      oracleText: 'Flying',
    },
    abilities: [{ kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } }],
    support: { status: 'supported' },
    meta: { compilerVersion: 'handwritten', schemaVersion: 2, sourceHash: '' },
  };
}
