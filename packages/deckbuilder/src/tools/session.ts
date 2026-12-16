/**
 * What a session persists beside its deck: the last `simulate_deck` result.
 * The deck itself is read by `../session.ts`, re-exported here so the
 * extension finds both in one place.
 */
import { latestEntry, type SessionEntryLike } from '../session.js';
import type { Simulation } from './simulate.js';

export { DECK_ENTRY, latestDeck, type SessionEntryLike } from '../session.js';

/** The custom entry type a `simulate_deck` result is persisted under. */
export const SIMULATION_ENTRY = 'simulation';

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
  return latestEntry(entries, SIMULATION_ENTRY, isSimulation);
}
