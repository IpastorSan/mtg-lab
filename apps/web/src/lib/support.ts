import 'server-only';

/**
 * Which cards the engine can actually play.
 *
 * `data/cards/support.json` is written by the card compiler (MTG-36) and is `{}`
 * until it runs, so the catalogue treats "simulatable" as a filter that only
 * appears once there is something to filter by. Its exact shape is not settled
 * yet — a list of oracle ids and a map keyed by them both read the same here.
 */

import { readFileSync } from 'node:fs';

import { repoFile } from './repo';

const SUPPORT_PATH = 'data/cards/support.json';

/** Read once per process: the file is written by a build, not by the app. */
let cached: readonly string[] | null = null;

/** The oracle ids the engine supports. Empty when nothing has been compiled. */
export function simulatableOracleIds(): readonly string[] {
  cached ??= read();
  return cached;
}

function read(): readonly string[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(repoFile(SUPPORT_PATH), 'utf8'));
  } catch {
    // No file yet, or half-written by a compiler run: an empty list hides the
    // filter, which is the right answer either way.
    return [];
  }

  if (Array.isArray(parsed)) return parsed.filter((id) => typeof id === 'string');
  if (typeof parsed === 'object' && parsed !== null) return Object.keys(parsed);
  return [];
}
