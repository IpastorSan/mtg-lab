/**
 * The deck a session left off with. The extension appends the whole deck as a
 * `deck` custom entry after every change, so restoring is "the last one on the
 * branch" — and a branch taken from an earlier point gets that point's deck.
 */
import type { Deck } from '../deck.js';
import { isDeck } from '../store.js';
import type { Simulation } from './simulate.js';

/** The custom entry type a deck is persisted under. */
export const DECK_ENTRY = 'deck';

/** The custom entry type a `simulate_deck` result is persisted under. */
export const SIMULATION_ENTRY = 'simulation';

/** The shape of a session entry this module reads; pi's has more fields. */
export interface SessionEntryLike {
  readonly type: string;
  readonly customType?: string;
  readonly data?: unknown;
}

/** The data of the last `customType` entry along these entries that passes `is`. */
function latest<T>(
  entries: readonly SessionEntryLike[],
  customType: string,
  is: (data: unknown) => data is T,
): T | null {
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry?.type === 'custom' && entry.customType === customType && is(entry.data)) {
      return entry.data;
    }
  }
  return null;
}

/** The last deck persisted along these entries, or `null` when there is none. */
export function latestDeck(entries: readonly SessionEntryLike[]): Deck | null {
  return latest(entries, DECK_ENTRY, isDeck);
}

/** Enough of a simulation's shape to show it; the entry is only ever written by the tool. */
function isSimulation(data: unknown): data is Simulation {
  if (data === null || typeof data !== 'object') return false;
  const sim = data as Partial<Record<keyof Simulation, unknown>>;
  return (
    typeof sim.fingerprint === 'string' &&
    Array.isArray(sim.matchups) &&
    Array.isArray(sim.mostLost) &&
    sim.total !== null &&
    typeof sim.total === 'object'
  );
}

/** The last simulation persisted along these entries, or `null` when there is none. */
export function latestSimulation(entries: readonly SessionEntryLike[]): Simulation | null {
  return latest(entries, SIMULATION_ENTRY, isSimulation);
}
