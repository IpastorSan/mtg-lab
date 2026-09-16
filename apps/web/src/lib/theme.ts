/**
 * The app's theme, which lives on `<html data-theme>` rather than in React.
 *
 * There are five of them, one per basic land, instead of a light and a dark one:
 * the pool is already organised by colour, and "dark mode" would say nothing
 * about the thing on the screen. The palettes themselves arrive with the brand
 * pass (MTG-38 defines them, MTG-39 applies them) — until then every theme
 * renders the same vanilla shadcn neutrals, and this module is the switch they
 * will plug into.
 *
 * It is a store rather than component state because the attribute and
 * `localStorage` are outside React: `useSyncExternalStore` can read them without
 * an effect that sets state on mount, and any other component that wants the
 * theme reads the same value.
 */

export const THEMES = [
  { value: 'plains', label: 'Plains' },
  { value: 'island', label: 'Island' },
  { value: 'swamp', label: 'Swamp' },
  { value: 'mountain', label: 'Mountain' },
  { value: 'forest', label: 'Forest' },
] as const;

export type Theme = (typeof THEMES)[number]['value'];

/** What the server renders, so hydration has something to agree with. */
export const DEFAULT_THEME: Theme = 'plains';

const STORAGE_KEY = 'mtg-lab.theme';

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
  current ??= stored() ?? DEFAULT_THEME;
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
