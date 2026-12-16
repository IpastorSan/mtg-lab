/**
 * "New since last visit": which runs, built decks and reviewed games appeared
 * after this browser's previous visit to Camp.
 *
 * The rule, in full:
 *
 * - **What is new.** Every item carries the time its file says it was written:
 *   a run its newest `summary.json`'s mtime, a built deck its own `updatedAt`,
 *   a reviewed game its `game-<i>.annotations.json`'s mtime. An item is new
 *   when that time is later than the visit's cutoff.
 * - **What a visit is.** The browser keeps `{ since, last }` under
 *   {@link VISIT_KEY}: `last` is when Camp was last drawn, `since` the cutoff of
 *   the visit in progress. A Camp view more than {@link VISIT_GAP_MS} after
 *   `last` starts a new visit whose cutoff is that `last`; a view within the
 *   gap keeps the cutoff, so a reload does not empty the list.
 * - **The first visit** has no cutoff (`since: null`): Camp says welcome and
 *   shows the newest few items as the latest on disk, and every visit after it
 *   lists what is new.
 *
 * Times are the server's clock (`now` comes with the page), the clock that
 * wrote the files, so a browser whose clock is off still compares like with
 * like. Pure: the storage itself is the caller's.
 */

import { parseJson } from '../storage';

/** The `localStorage` key the visit is kept under. */
export const VISIT_KEY = 'mtg-lab.camp.visit';

/** Thirty minutes away from Camp ends a visit. */
export const VISIT_GAP_MS = 30 * 60 * 1000;

/** What the browser remembers of its visits. */
export interface Visit {
  /** The cutoff of the visit in progress, ms since the epoch; `null` on the first visit. */
  readonly since: number | null;
  /** When Camp was last drawn, ms since the epoch. */
  readonly last: number;
}

/** One thing on disk the list can name. */
export interface NewsItem {
  readonly kind: 'run' | 'deck' | 'review';
  /** Unique across kinds. */
  readonly key: string;
  readonly title: string;
  readonly detail: string;
  readonly href: string;
  /** When its file says it was written, ms since the epoch. */
  readonly at: number;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function parseVisit(raw: string | null): Visit | null {
  const value = parseJson(raw);
  if (typeof value !== 'object' || value === null) return null;
  const { since, last } = value as Record<string, unknown>;
  if (!finite(last) || (since !== null && !finite(since))) return null;
  return { since, last };
}

/**
 * The visit this Camp view belongs to, from what was stored — nothing, or
 * anything unreadable, is a first visit — and so what to store now.
 */
export function resolveVisit(stored: string | null, now: number): Visit {
  const previous = parseVisit(stored);
  if (previous === null) return { since: null, last: now };
  const since = now - previous.last > VISIT_GAP_MS ? previous.last : previous.since;
  return { since, last: Math.max(now, previous.last) };
}

/** The items written after `since`, in the order given (the server sends them newest first). */
export function newSince(items: readonly NewsItem[], since: number): NewsItem[] {
  return items.filter((item) => item.at > since);
}
