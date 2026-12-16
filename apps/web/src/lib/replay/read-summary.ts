import { readCached } from '../file-cache';
import { parseGameFile, summarize, type GameSummary } from './game-file';

/**
 * One game file's summary, or why it could not be read, parsed again only once
 * the file changes. Server-side only (it reads the disk), but not marked so:
 * the benchmark readers' unit tests call it.
 */
export function gameSummaryOf(file: string): GameSummary | string {
  return readCached(file, 'game-summary', (value) => summarize(parseGameFile(value)));
}
