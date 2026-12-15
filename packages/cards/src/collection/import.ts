/**
 * Loading the owned collection — the exporter's `collect`/`enrich` output —
 * into `owned`.
 *
 * The file is a snapshot of the whole collection, so an import replaces the
 * table rather than adding to it: a printing that left the collection since the
 * last export must not linger. Rows for printings outside the Standard pool are
 * kept, not dropped (see the note on the schema), and reported as unknown so the
 * caller can see how much of the collection the pool does not cover.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { writeMeta } from '../db/schema.js';

/** One owned printing. `name` is there when the exporter wrote one. */
export interface CollectionEntry {
  readonly grpId: number;
  readonly count: number;
  readonly name?: string;
}

export interface ImportResult {
  /** Printings in the file. */
  readonly rows: number;
  readonly totalCopies: number;
  /** grp_ids with no `printings` row — cards outside the Standard pool. */
  readonly unknownGrpIds: readonly number[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0;
}

/**
 * The entries of a collection file, in either shape the exporter writes:
 * `{ meta, cards: [...] }` or a bare array of `{ grp_id, count, ... }`.
 * Anything else throws, naming the first bad entry.
 */
export function parseCollection(json: unknown): CollectionEntry[] {
  const cards = isRecord(json) ? json['cards'] : json;
  if (!Array.isArray(cards)) {
    throw new Error('expected { meta, cards: [...] } or an array of { grp_id, count }');
  }
  return cards.map((card: unknown, index) => {
    if (!isRecord(card) || !isCount(card['grp_id']) || !isCount(card['count'])) {
      throw new Error(`entry ${String(index)} has no integer grp_id and count`);
    }
    const name = card['name'];
    return {
      grpId: card['grp_id'],
      count: card['count'],
      ...(typeof name === 'string' && name !== '' ? { name } : {}),
    };
  });
}

/** The entries of a collection file on disk. */
export function readCollectionFile(file: string): CollectionEntry[] {
  return parseCollection(JSON.parse(readFileSync(file, 'utf8')) as unknown);
}

/**
 * Replace `owned` with `entries` in one transaction, `provenance` going into
 * `meta` with them, and say which printings the pool has never heard of.
 */
export function writeCollection(
  db: DatabaseSync,
  entries: readonly CollectionEntry[],
  provenance: Readonly<Record<string, string>> = {},
): ImportResult {
  const insert = db.prepare(
    `INSERT INTO owned (grp_id, count) VALUES (?, ?)
     ON CONFLICT(grp_id) DO UPDATE SET count = excluded.count`,
  );
  db.exec('BEGIN');
  try {
    db.exec('DELETE FROM owned');
    for (const entry of entries) insert.run(entry.grpId, entry.count);
    for (const [key, value] of Object.entries(provenance)) writeMeta(db, key, value);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const unknownGrpIds = db
    .prepare(
      `SELECT w.grp_id FROM owned w
       WHERE NOT EXISTS (SELECT 1 FROM printings p WHERE p.grp_id = w.grp_id)
       ORDER BY w.grp_id`,
    )
    .all()
    .map((row) => Number(row['grp_id']));

  return {
    rows: entries.length,
    totalCopies: entries.reduce((sum, entry) => sum + entry.count, 0),
    unknownGrpIds,
  };
}

/** Read `file` and import it, recording which file and when in `meta`. */
export function importCollection(db: DatabaseSync, file: string): ImportResult {
  return writeCollection(db, readCollectionFile(file), {
    collection_file: resolve(file),
    collection_imported_at: new Date().toISOString(),
  });
}
