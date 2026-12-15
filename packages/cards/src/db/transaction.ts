import type { DatabaseSync } from 'node:sqlite';

/** Run `write` in one transaction, rolled back if it throws. */
export function inTransaction(db: DatabaseSync, write: () => void): void {
  db.exec('BEGIN');
  try {
    write();
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
