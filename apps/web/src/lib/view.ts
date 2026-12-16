/**
 * Which grid the catalogue draws: the text tiles, or the card art.
 *
 * It is the theme's sibling and works the same way — `<html data-view>` carries
 * it, a script in `<head>` resolves it before the first paint, and CSS is what
 * actually swaps the two grids. Nothing re-renders to change view, which is why
 * there is no flash on a cold load and no wait on a click.
 *
 * The one difference from the theme is where the answer comes from. A filtered
 * catalogue is a link you can paste, so `?view=` wins whenever the URL says
 * anything; `localStorage` only answers when it does not. Both live here, and
 * `lib/catalogue-params.ts` carries the parameter through every link on the page
 * so the choice survives a filter, a page step and a drawer.
 */

/** The two grids, in the order the switcher lists them. */
export const VIEWS = [
  { value: 'text', label: 'Text' },
  { value: 'art', label: 'Art' },
] as const;

export type CardView = (typeof VIEWS)[number]['value'];

/**
 * Art: in the Planar Codex the catalogue is a wall of cards, so a first visit
 * shows the cards themselves (decided 2026-12-16). Text stays one click away and
 * is remembered once chosen. The v1 pass had text first, to spare Scryfall's CDN
 * forty-eight requests a page (`docs/design/pass.md`); the images stay lazy, and
 * Scryfall's guidelines allow hotlinking them unmodified.
 */
export const DEFAULT_VIEW: CardView =
  // Dot access on purpose: Next inlines `process.env.NEXT_PUBLIC_*` into the
  // client bundle only when it is written out like this. The e2e server sets it
  // to `text` (`playwright.config.ts`); nothing else should.
  process.env.NEXT_PUBLIC_MTG_LAB_DEFAULT_VIEW === 'text' ? 'text' : 'art';

/** The URL parameter, and the key the choice is remembered under. */
export const VIEW_PARAM = 'view';
export const VIEW_STORAGE_KEY = 'mtg-lab.view';

export function isView(value: string | null | undefined): value is CardView {
  return VIEWS.some((view) => view.value === value);
}

/**
 * The resolution rule, inlined into `<head>` next to the theme's and run before
 * the first paint: the URL first, the remembered choice second, `DEFAULT_VIEW` last.
 *
 * Deliberately tiny and deliberately silent, like the theme's — a browser that
 * refuses storage still gets a grid. It is also the only copy of the rule:
 * `getView` reads back what this wrote rather than deriving it again.
 */
export const VIEW_BOOTSTRAP = `try{var a=${JSON.stringify(
  VIEWS.map((view) => view.value),
)};var v=new URLSearchParams(location.search).get(${JSON.stringify(
  VIEW_PARAM,
)});if(a.indexOf(v)<0)v=localStorage.getItem(${JSON.stringify(
  VIEW_STORAGE_KEY,
)});document.documentElement.dataset.view=a.indexOf(v)<0?${JSON.stringify(
  DEFAULT_VIEW,
)}:v}catch(e){}`;

const listeners = new Set<() => void>();

export function subscribeToView(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whatever the bootstrap resolved, read off the element it wrote it to — every
 * time, with nothing cached beside it. The attribute *is* the state here, a
 * snapshot is a string and compares by value, and a cache next to it could only
 * ever be a second answer to the same question.
 */
export function getView(): CardView {
  const written = document.documentElement.dataset['view'];
  return isView(written) ? written : DEFAULT_VIEW;
}

export function getServerView(): CardView {
  return DEFAULT_VIEW;
}

/**
 * Draw this view. The attribute is written here rather than in an effect
 * because it *is* the render: everything the switch does is CSS keyed off it,
 * and a paint that waited for React would be the flash this module exists to
 * avoid.
 */
export function applyView(view: CardView): void {
  if (getView() === view) return;
  document.documentElement.dataset['view'] = view;
  for (const listener of listeners) listener();
}

/**
 * Draw this view, and remember it for next time.
 *
 * Only a click on the switcher does both. Following a link that says `?view=art`
 * draws art and nothing more: a URL is a request for this page, a remembered
 * view is somebody's preference, and one shared link should not overwrite the
 * other.
 */
export function chooseView(view: CardView): void {
  applyView(view);
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // Not being able to remember the choice is not a reason to refuse it.
  }
}
