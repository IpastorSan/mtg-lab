/**
 * The deck a session left off with. The extension appends the whole deck as a
 * `deck` custom entry after every change, so restoring is "the last one on the
 * branch" — and a branch taken from an earlier point gets that point's deck.
 */
import type { Deck } from '../deck.js';
import { isDeck } from '../store.js';

/** The custom entry type a deck is persisted under. */
export const DECK_ENTRY = 'deck';

/** The shape of a session entry this module reads; pi's has more fields. */
export interface SessionEntryLike {
  readonly type: string;
  readonly customType?: string;
  readonly data?: unknown;
}

/** The last deck persisted along these entries, or `null` when there is none. */
export function latestDeck(entries: readonly SessionEntryLike[]): Deck | null {
  for (let at = entries.length - 1; at >= 0; at -= 1) {
    const entry = entries[at];
    if (entry?.type === 'custom' && entry.customType === DECK_ENTRY && isDeck(entry.data)) {
      return entry.data;
    }
  }
  return null;
}
