/**
 * The app's theme, which lives on `<html data-theme>` rather than in React.
 *
 * There are five of them, one per basic land, instead of a light and a dark one:
 * the pool is already organised by colour, and "dark mode" would say nothing
 * about the thing on the screen. They are one sheet of paper under five lights,
 * ordered by how much of it there is — Plains, Island, Mountain, Forest, Swamp —
 * and the palettes are in `src/app/tokens.css`, copied from the design brief.
 *
 * It is a store rather than component state because the attribute and
 * `localStorage` are outside React: `useSyncExternalStore` can read them without
 * an effect that sets state on mount, and any other component that wants the
 * theme reads the same value.
 */

/** Land order, W-U-B-R-G, which is the order Magic lists colours in. */
export const THEMES = [
  { value: 'plains', label: 'Plains', pigment: 'var(--mtg-w)', ink: 'var(--mtg-w-ink)' },
  { value: 'island', label: 'Island', pigment: 'var(--mtg-u)', ink: 'var(--mtg-u-ink)' },
  { value: 'swamp', label: 'Swamp', pigment: 'var(--mtg-b)', ink: 'var(--mtg-b-ink)' },
  { value: 'mountain', label: 'Mountain', pigment: 'var(--mtg-r)', ink: 'var(--mtg-r-ink)' },
  { value: 'forest', label: 'Forest', pigment: 'var(--mtg-g)', ink: 'var(--mtg-g-ink)' },
] as const;

export type Theme = (typeof THEMES)[number]['value'];

/** What the server renders, so hydration has something to agree with. */
export const DEFAULT_THEME: Theme = 'plains';

/** Where a visitor whose OS says dark lands before they have chosen anything. */
const DARK_THEME: Theme = 'swamp';

const STORAGE_KEY = 'mtg-lab.theme';

/**
 * The same resolution, inlined into `<head>` and run before the first paint.
 *
 * Without it the server's `plains` is what paints, and a visitor who chose Swamp
 * watches the page go bright and then dark again. It is deliberately tiny and
 * deliberately silent: a browser that refuses storage still gets a theme.
 */
export const THEME_BOOTSTRAP = `try{var t=localStorage.getItem(${JSON.stringify(STORAGE_KEY)});if(!t)t=matchMedia('(prefers-color-scheme: dark)').matches?${JSON.stringify(DARK_THEME)}:${JSON.stringify(DEFAULT_THEME)};document.documentElement.dataset.theme=t}catch(e){}`;

const listeners = new Set<() => void>();
/** Cached so `getSnapshot` returns the same value until something changes it. */
let current: Theme | null = null;

function isTheme(value: string | null): value is Theme {
  return THEMES.some((theme) => theme.value === value);
}

export function subscribeToTheme(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** A browser can refuse storage outright; a themeless page is not a failure. */
function stored(): Theme | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    return isTheme(value) ? value : null;
  } catch {
    return null;
  }
}

export function getTheme(): Theme {
  current ??=
    stored() ??
    (window.matchMedia('(prefers-color-scheme: dark)').matches ? DARK_THEME : DEFAULT_THEME);
  return current;
}

export function getServerTheme(): Theme {
  return DEFAULT_THEME;
}

export function setTheme(theme: Theme): void {
  current = theme;
  try {
    window.localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // Not being able to remember the choice is not a reason to refuse it.
  }
  for (const listener of listeners) listener();
}
