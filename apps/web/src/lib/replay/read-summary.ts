import { readCached } from '../file-cache';
import { parseGameFile, summarize, type GameSummary } from './game-file';

/**
 * Reading game files off disk, shared by the replay list and the benchmark
 * pages. Server-side only, but not marked so: the benchmark readers' unit
 * tests call it.
 *
 * The two patterns are what a run's games are addressed by. Both readers take
 * them from here, because a benchmark page links every game it lists into the
 * replay viewer, and a path one accepts and the other refuses is a dead link.
 */

/** What a game file is called: `game-<i>.json`. */
export const GAME_FILE = /^game-(\d+)\.json$/;

/** A directory or file name a URL may name: no dots first, no separators. */
export const PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** One game file's summary, or why it could not be read, parsed again only once it changes. */
export function gameSummaryOf(file: string): GameSummary | string {
  const summary = readCached(file, 'game-summary', (value) => summarize(parseGameFile(value)));
  return summary ?? `${file} does not exist`;
}
