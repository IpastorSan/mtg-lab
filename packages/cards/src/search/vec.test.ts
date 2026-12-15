import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EMBEDDING_DIMENSIONS, nearestCards, openVecDb, vectorBlob, VecWriter } from './vec.js';

let db: DatabaseSync;
let vectors: VecWriter;

beforeEach(() => {
  db = openVecDb(':memory:');
  vectors = new VecWriter(db);
});

afterEach(() => {
  db.close();
});

/** A unit vector along one axis. */
function axis(index: number): Float32Array {
  const vector = new Float32Array(EMBEDDING_DIMENSIONS);
  vector[index] = 1;
  return vector;
}

describe('cards_vec', () => {
  it('returns the nearer of two vectors first', () => {
    vectors.write('far', axis(1));
    vectors.write('near', axis(0));

    const query = axis(0);
    query[1] = 0.1;

    const hits = nearestCards(db, query, 5);
    expect(hits.map((hit) => hit.oracleId)).toEqual(['near', 'far']);
    expect(hits[0]?.distance).toBeLessThan(hits[1]?.distance ?? 0);
  });

  it('answers the raw kNN query a node:sqlite caller writes', () => {
    vectors.write('only', axis(3));

    const rows = db
      .prepare(
        'SELECT oracle_id, distance FROM cards_vec WHERE embedding MATCH ? ORDER BY distance LIMIT 5',
      )
      .all(vectorBlob(axis(3)));
    expect(rows).toEqual([{ oracle_id: 'only', distance: 0 }]);
  });

  it('replaces a vector written twice instead of failing on the key', () => {
    vectors.write('card', axis(0));
    vectors.write('card', axis(2));

    expect(nearestCards(db, axis(2), 5)).toEqual([{ oracleId: 'card', distance: 0 }]);
  });

  it('deletes a vector', () => {
    vectors.write('card', axis(0));
    vectors.remove('card');

    expect(nearestCards(db, axis(0), 5)).toEqual([]);
  });

  it('refuses a vector of the wrong width', () => {
    expect(() => {
      vectors.write('card', new Float32Array(3));
    }).toThrow(/3 dimensions/);
  });

  it('switches extension loading off once sqlite-vec is in', () => {
    expect(() => {
      db.loadExtension('/nonexistent');
    }).toThrow(/not allowed/i);
  });
});
