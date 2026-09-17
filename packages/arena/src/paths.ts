/**
 * Where a benchmark puts its files, and what it names them.
 *
 * A run is a directory: one `game-<i>.json` per game, a `summary.json` per match,
 * a `support-report.json` saying what the decks had to lose, and a `run.json`
 * over the lot. The names are the contract — `verifyReplay` finds games by
 * `game-*.json`, and a reader finds the number they are after in `summary.json`
 * — so they live here rather than being spelled out at each call site.
 *
 * # Game files are gitignored, summaries are not
 *
 * A game file holds every event and every decision of a real game: hundreds of
 * kilobytes each, and a match is twenty of them. The summary is a few lines and
 * is the thing worth a diff, so the `game-*.json` files under
 * `data/benchmarks/` are ignored and the summary is committed next to the run
 * that produced it.
 */
import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** A name that is safe in a path and readable in a listing. */
export function slug(text: string): string {
  return text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, '-')
    .replaceAll(/^-+|-+$/gu, '');
}

/**
 * Where a benchmark writes by default: `data/benchmarks/<date>-<deck>`.
 *
 * Under `data/` because that is where the project keeps what it measured, and
 * dated because the same deck against the same opponents on two days is two
 * runs, not an edit of one.
 */
export function benchmarkDir(root: string, deck: string, date: Date = new Date()): string {
  return join(root, 'data/benchmarks', `${isoDate(date)}-${slug(deck)}`);
}

/** `YYYY-MM-DD`, in local time: the day the run happened, not UTC's. */
export function isoDate(date: Date = new Date()): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${String(date.getFullYear())}-${month}-${day}`;
}

/** The file game `index` of a match goes in. */
export function gameFile(dir: string, index: number): string {
  return join(dir, `game-${String(index)}.json`);
}

/** Write one value as the two-space JSON the rest of `data/` is written in. */
export function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** Every `game-*.json` under a directory tree, sorted. */
export function gameFilesIn(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...gameFilesIn(path));
    else if (/^game-\d+\.json$/u.test(entry.name)) found.push(path);
  }
  return found.sort();
}
