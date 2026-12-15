/**
 * The pool's vector index: sqlite-vec loaded into a `node:sqlite` connection.
 *
 * `cards_vec` is a `vec0` virtual table — one 384-float vector per oracle card,
 * keyed by `oracle_id` — and exists only on a connection that has the extension
 * loaded, which is why it is created here rather than in `db/schema.ts`: every
 * other reader of the pool, the web app included, keeps working without a
 * native extension in its process. Opening a database that holds `cards_vec`
 * without sqlite-vec is fine until something touches that one table.
 *
 * Distances are L2 over unit vectors, so they order exactly as cosine distance
 * does (`‖a − b‖² = 2 − 2·cos`), and nothing has to declare a metric.
 */

import type { DatabaseSync } from 'node:sqlite';

import { getLoadablePath } from 'sqlite-vec';

import { num, str } from '../db/rows.js';
import { migrate, openPoolDb, type OpenPoolDbOptions } from '../db/schema.js';

/** The width of every vector in `cards_vec`, fixed by the embedding model. */
export const EMBEDDING_DIMENSIONS = 384;

/** One kNN hit: the card, and how far its vector is from the query's. */
export interface VecMatch {
  readonly oracleId: string;
  readonly distance: number;
}

/**
 * Load sqlite-vec into `db`, which must have been opened with
 * `allowExtension: true`, then switch extension loading off again so nothing
 * else can be loaded through the same connection.
 */
export function loadVec(db: DatabaseSync): void {
  db.loadExtension(getLoadablePath());
  db.enableLoadExtension(false);
}

/** Create `cards_vec` if it is missing. Needs `loadVec` first. */
export function migrateVec(db: DatabaseSync): void {
  db.exec(
    `CREATE VIRTUAL TABLE IF NOT EXISTS cards_vec USING vec0(
       oracle_id TEXT PRIMARY KEY,
       embedding float[${String(EMBEDDING_DIMENSIONS)}]
     )`,
  );
}

/**
 * Open the pool with sqlite-vec loaded. A writer (the default) also gets both
 * migrations; a reader gets the database as it is.
 */
export function openVecDb(path: string, options: OpenPoolDbOptions = {}): DatabaseSync {
  const db = openPoolDb(path, { ...options, allowExtension: true });
  try {
    loadVec(db);
    if (options.readOnly !== true) {
      migrate(db);
      migrateVec(db);
    }
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

/** A vector as the BLOB sqlite-vec reads: the float32s' own bytes, no copy. */
export function vectorBlob(vector: Float32Array): Uint8Array {
  return new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength);
}

/**
 * Writes to `cards_vec`, with its statements prepared once per connection
 * rather than once per card. Callers batch the writes in a transaction.
 */
export class VecWriter {
  readonly #insert;
  readonly #delete;

  constructor(db: DatabaseSync) {
    this.#insert = db.prepare('INSERT INTO cards_vec (oracle_id, embedding) VALUES (?, ?)');
    this.#delete = db.prepare('DELETE FROM cards_vec WHERE oracle_id = ?');
  }

  /** Insert or replace one card's vector: `vec0` takes no `ON CONFLICT`. */
  write(oracleId: string, vector: Float32Array): void {
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(
        `${oracleId}: vector has ${String(vector.length)} dimensions, ` +
          `cards_vec holds ${String(EMBEDDING_DIMENSIONS)}`,
      );
    }
    this.remove(oracleId);
    this.#insert.run(oracleId, vectorBlob(vector));
  }

  /** Remove one card's vector, if it has one. */
  remove(oracleId: string): void {
    this.#delete.run(oracleId);
  }
}

/** The `k` cards whose vectors are nearest `query`, nearest first. */
export function nearestCards(db: DatabaseSync, query: Float32Array, k: number): VecMatch[] {
  return db
    .prepare(
      'SELECT oracle_id, distance FROM cards_vec WHERE embedding MATCH ? ORDER BY distance LIMIT ?',
    )
    .all(vectorBlob(query), k)
    .map((row) => ({ oracleId: str(row, 'oracle_id'), distance: num(row, 'distance') }));
}
