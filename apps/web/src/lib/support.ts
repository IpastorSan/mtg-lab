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

/** The oracle ids the engine supports. Empty when nothing has been compiled. */
export function simulatableOracleIds(): readonly string[] {
  let raw: string;
  try {
    raw = readFileSync(repoFile(SUPPORT_PATH), 'utf8');
  } catch {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (Array.isArray(parsed)) return parsed.filter((id) => typeof id === 'string');
  if (typeof parsed === 'object' && parsed !== null) return Object.keys(parsed);
  return [];
}
