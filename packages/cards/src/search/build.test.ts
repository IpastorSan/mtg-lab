import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { embedPool } from './build.js';
import type { Embedder } from './embed.js';
import { EMBEDDING_DIMENSIONS, nearestCards, openVecDb } from './vec.js';

let db: DatabaseSync;

/** Counts what it is asked to embed; every vector points along one axis. */
class FakeEmbedder implements Embedder {
  embedded: string[] = [];

  embed(texts: readonly string[]): Promise<Float32Array[]> {
    this.embedded.push(...texts);
    return Promise.resolve(
      texts.map((text) => {
        const vector = new Float32Array(EMBEDDING_DIMENSIONS);
        vector[text.length % EMBEDDING_DIMENSIONS] = 1;
        return vector;
      }),
    );
  }
}

function insertCard(oracleId: string, name: string, oracleText: string): void {
  db.prepare(
    `INSERT INTO cards (oracle_id, name, type_line, oracle_text, scryfall_id)
     VALUES (?, ?, 'Instant', ?, 'scry')`,
  ).run(oracleId, name, oracleText);
}

function vectorCount(): number {
  return Number(db.prepare('SELECT COUNT(*) AS n FROM cards_vec').get()?.['n']);
}

beforeEach(() => {
  db = openVecDb(':memory:');
  insertCard('shock', 'Shock', 'Shock deals 2 damage to any target.');
  insertCard('opt', 'Opt', 'Scry 1. Draw a card.');
});

afterEach(() => {
  db.close();
});

describe('embedPool', () => {
  it('embeds every card the first time and none the second', async () => {
    const embedder = new FakeEmbedder();

    const first = await embedPool(db, { embedder });
    expect(first).toMatchObject({ embedded: 2, unchanged: 0, removed: 0 });
    expect(vectorCount()).toBe(2);

    const second = await embedPool(db, { embedder });
    expect(second).toMatchObject({ embedded: 0, unchanged: 2, removed: 0 });
    expect(embedder.embedded).toHaveLength(2);
  });

  it('never creates an embedder when nothing changed', async () => {
    await embedPool(db, { embedder: new FakeEmbedder() });

    // No embedder passed: creating the default one would load the real model.
    const result = await embedPool(db);
    expect(result.embedded).toBe(0);
  });

  it('re-embeds a card whose text changed, and only that one', async () => {
    const embedder = new FakeEmbedder();
    await embedPool(db, { embedder });
    db.prepare(
      "UPDATE cards SET oracle_text = 'Scry 2. Draw a card.' WHERE oracle_id = 'opt'",
    ).run();

    const result = await embedPool(db, { embedder });
    expect(result).toMatchObject({ embedded: 1, unchanged: 1 });
    expect(embedder.embedded.at(-1)).toBe('Opt. Instant. Scry 2. Draw a card.');
  });

  it('re-embeds everything for another model or when forced', async () => {
    const embedder = new FakeEmbedder();
    await embedPool(db, { embedder });

    expect((await embedPool(db, { embedder, model: 'other/model' })).embedded).toBe(2);
    expect((await embedPool(db, { embedder, model: 'other/model', force: true })).embedded).toBe(2);
  });

  it('survives a rebuild of the cards table and drops cards that left it', async () => {
    const embedder = new FakeEmbedder();
    await embedPool(db, { embedder });

    // What `writePool` does: delete every card and insert the pool again.
    db.exec('DELETE FROM cards');
    insertCard('shock', 'Shock', 'Shock deals 2 damage to any target.');

    const result = await embedPool(db, { embedder });
    expect(result).toMatchObject({ embedded: 0, unchanged: 1, removed: 1 });
    expect(vectorCount()).toBe(1);
    expect(nearestCards(db, new Float32Array(EMBEDDING_DIMENSIONS), 5)).toEqual([
      expect.objectContaining({ oracleId: 'shock' }),
    ]);
  });
});
