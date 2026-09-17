/**
 * Reading a `node:sqlite` row without trusting it.
 *
 * Every column comes back as `unknown`, so every reader of the pool needs the
 * same four coercions — and there is more than one reader now: the catalogue's
 * queries and the compiler's card source both read the `cards` table. Two copies
 * of these would be two things to fix the day a column changes encoding, and
 * only one of them would have a test over it.
 *
 * Nothing here throws. A column that is missing or the wrong type reads as its
 * empty value, because the pool is derived data rebuilt in a second and a
 * half-written row is worth re-deriving rather than crashing a page over.
 */

/** One row, as `node:sqlite` hands it over. */
export type Row = Record<string, unknown>;

/** A text column; `''` when it is absent or not text. */
export function str(row: Row, key: string): string {
  const value = row[key];
  return typeof value === 'string' ? value : '';
}

/** A text column that means something by being empty; `null` when it is. */
export function nullableStr(row: Row, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value !== '' ? value : null;
}

/** A numeric column, coerced; `0` when it is absent. */
export function num(row: Row, key: string): number {
  const value = row[key];
  return typeof value === 'number' ? value : Number(value ?? 0);
}

/** A JSON-array-of-strings column, as a list. Anything else is empty. */
export function strings(row: Row, key: string): string[] {
  try {
    const parsed: unknown = JSON.parse(str(row, key) || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}
