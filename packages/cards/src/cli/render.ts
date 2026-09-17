/** Turning what the library returns into the lines the CLI prints. */

/** How many names a list shows before it says how many it left out. */
const PREVIEW_LIMIT = 20;

/** A label column against a right-aligned value column, as wide as it needs. */
export function table(rows: readonly (readonly [string, string])[]): string {
  const width = Math.max(...rows.map(([, value]) => value.length));
  return rows.map(([label, value]) => `  ${value.padStart(width)}  ${label}`).join('\n');
}

/**
 * A part of a whole, as a percentage — `—` when there is no whole, because a
 * report that says `NaN%` or `0.0%` for "nothing to divide" reads as a fact.
 */
export function percent(part: number, whole: number): string {
  return whole === 0 ? '—' : `${((100 * part) / whole).toFixed(1)}%`;
}

/** `heading (n)` and the first few entries, so a long list stays readable. */
export function preview(heading: string, items: readonly string[], limit = PREVIEW_LIMIT): string {
  const shown = items.slice(0, limit);
  const lines = [`${heading} (${String(items.length)})`, ...shown.map((item) => `  ${item}`)];
  if (items.length > shown.length) {
    lines.push(`  … and ${String(items.length - shown.length)} more`);
  }
  return lines.join('\n');
}
