/**
 * The browser's `localStorage`, for what the app remembers per browser: the
 * milestones seen, the Camp visit, the sound switch. A browser that refuses
 * storage still works — it reads nothing and forgets everything — so none of
 * these throw.
 */

/** The stored value, or `null` when storage is refused or the key is empty. */
export function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Write a value; storage being refused only means it is not remembered. */
export function writeStored(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Nothing to do: a browser that keeps nothing starts over each time.
  }
}

/** A stored JSON value, or `null` for nothing or anything that does not parse. Pure. */
export function parseJson(raw: string | null): unknown {
  if (raw === null) return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}
