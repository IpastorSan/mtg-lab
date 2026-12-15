/**
 * Anchor cards: a handful of cards whose exact copy count you are sure of,
 * checked against what was imported — the exporter's `--strict` check, run on
 * this side of the seam.
 *
 * Counts are per card, not per printing ("Lyra Dawnbringer:2" holds for 1× DAR
 * + 1× FDN), so a pool card is read from `owned_by_oracle`. A card outside the
 * Standard pool has no oracle row to sum over; for those the collection file's
 * own names are summed instead, which is how the exporter counts them.
 */

import type { DatabaseSync } from 'node:sqlite';

import type { CollectionEntry } from './import.js';

/** The exit code of a failed anchor check — the exporter's, for the same failure. */
export const EXIT_ANCHOR_MISMATCH = 14;

export interface Anchor {
  readonly name: string;
  readonly expected: number;
}

export interface AnchorResult extends Anchor {
  readonly found: number;
  /** Where `found` was read: the pool, the file's names, or nowhere. */
  readonly source: 'pool' | 'file' | 'none';
  readonly status: 'ok' | 'bad';
}

/** `"Name:count"`, split on the last colon so a name may carry one. */
export function parseAnchor(text: string): Anchor {
  const colon = text.lastIndexOf(':');
  const name = text.slice(0, colon).trim();
  const countText = text.slice(colon + 1).trim();
  const expected = Number(countText);
  if (colon < 0 || name === '' || countText === '' || !Number.isInteger(expected) || expected < 0) {
    throw new Error(`anchor '${text}' is not "Name:count"`);
  }
  return { name, expected };
}

/** Compare each anchor's expected count with what was imported. */
export function checkAnchors(
  db: DatabaseSync,
  anchors: readonly Anchor[],
  entries: readonly CollectionEntry[],
): AnchorResult[] {
  const inPool = db.prepare(
    `SELECT COALESCE(SUM(o.owned_total), 0) AS n
     FROM cards c LEFT JOIN owned_by_oracle o ON o.oracle_id = c.oracle_id
     WHERE c.name = ?
     HAVING COUNT(*) > 0`,
  );
  return anchors.map((anchor) => {
    const result = (found: number, source: AnchorResult['source']): AnchorResult => ({
      ...anchor,
      found,
      source,
      status: found === anchor.expected ? 'ok' : 'bad',
    });
    const pool = inPool.get(anchor.name)?.['n'];
    if (typeof pool === 'number') return result(pool, 'pool');
    const named = entries.filter((entry) => entry.name === anchor.name);
    return named.length > 0
      ? result(
          named.reduce((sum, entry) => sum + entry.count, 0),
          'file',
        )
      : result(0, 'none');
  });
}
