/**
 * What the pool database holds, as queries rather than as printed output.
 *
 * `cards stats` renders this, but the numbers are not a CLI concern: deck
 * validation, `cards coverage` and the deck builder all need the same per-set,
 * legality and collection-coverage counts, so they live next to the build that
 * produced them.
 */

import type { DatabaseSync } from 'node:sqlite';

import { readMeta } from '../db/schema.js';
import { countOwnedCards } from './queries.js';

export interface SetCount {
  readonly setCode: string;
  readonly cards: number;
}

export interface OwnedStats {
  /** Distinct printings held in at least one copy. */
  readonly printings: number;
  readonly copies: number;
  /** Copies of printings in the pool — `copies` less the cards outside Standard. */
  readonly poolCopies: number;
  /** Oracle cards of which at least one printing is owned. */
  readonly cardsCovered: number;
  /** The file the collection was imported from, and when. */
  readonly file: string | null;
  readonly importedAt: string | null;
}

export interface PoolStats {
  readonly schemaVersion: string | null;
  readonly builtAt: string | null;
  /** The MTGA card database the pool was built from. */
  readonly mtgaDb: string | null;
  readonly cards: number;
  readonly printings: number;
  readonly abilities: number;
  readonly legalStandard: number;
  readonly universesBeyond: number;
  readonly sets: readonly SetCount[];
  /** Pool cards with no Arena printing, by name. */
  readonly unmatched: readonly string[];
  readonly owned: OwnedStats;
}

function count(db: DatabaseSync, sql: string): number {
  const value = db.prepare(sql).get()?.['n'];
  return typeof value === 'number' ? value : 0;
}

/** Every number `cards stats` prints, read out of an already-open database. */
export function readPoolStats(db: DatabaseSync): PoolStats {
  return {
    schemaVersion: readMeta(db, 'schema_version'),
    builtAt: readMeta(db, 'built_at'),
    mtgaDb: readMeta(db, 'mtga_db'),
    cards: count(db, 'SELECT COUNT(*) AS n FROM cards'),
    printings: count(db, 'SELECT COUNT(*) AS n FROM printings'),
    abilities: count(db, 'SELECT COUNT(*) AS n FROM abilities'),
    legalStandard: count(db, 'SELECT COUNT(*) AS n FROM cards WHERE legal_standard = 1'),
    universesBeyond: count(db, 'SELECT COUNT(*) AS n FROM cards WHERE is_ub = 1'),
    sets: db
      .prepare(
        `SELECT set_code, COUNT(DISTINCT oracle_id) AS n
         FROM printings GROUP BY set_code ORDER BY n DESC, set_code`,
      )
      .all()
      .map((row) => ({ setCode: String(row['set_code']), cards: Number(row['n']) })),
    unmatched: db
      .prepare(
        `SELECT name FROM cards
         WHERE oracle_id NOT IN (SELECT oracle_id FROM printings)
         ORDER BY name`,
      )
      .all()
      .map((row) => String(row['name'])),
    owned: {
      printings: count(db, 'SELECT COUNT(*) AS n FROM owned WHERE count > 0'),
      copies: count(db, 'SELECT COALESCE(SUM(count), 0) AS n FROM owned'),
      poolCopies: count(
        db,
        `SELECT COALESCE(SUM(w.count), 0) AS n
         FROM owned w JOIN printings p ON p.grp_id = w.grp_id`,
      ),
      cardsCovered: countOwnedCards(db),
      file: readMeta(db, 'collection_file'),
      importedAt: readMeta(db, 'collection_imported_at'),
    },
  };
}
