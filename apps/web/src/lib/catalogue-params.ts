/**
 * The catalogue's state, which lives in the URL and nowhere else.
 *
 * Every control on the page is a link or a router push: the filter panel reads
 * what it should look like out of `searchParams`, and the page reads the same
 * thing to build its query. That is what makes a filtered grid something you can
 * paste to someone, reload, or step back through with the browser's own Back
 * button, and it is why there is no client-side store here.
 *
 * The codes come from `@mtg-lab/cards/options`, the labels from here: the
 * package decides what a colour identity *is*, this file decides that `C` reads
 * as "Colourless" and comes last. That subpath imports nothing, so it is safe to
 * bundle — the query module next to it is `node:sqlite` all the way down.
 */

import {
  CARD_COLORS,
  CARD_RARITIES,
  CARD_SORTS,
  CARD_TYPES,
  defaultDirection,
  defaultSort,
  effectiveSort,
} from '@mtg-lab/cards/options';
import type {
  CardColor,
  CardRarity,
  CardSortKey,
  CardType,
  SortDirection,
} from '@mtg-lab/cards/options';
import type { CardFilter } from '@mtg-lab/cards';
import type { CardFilter as SearchFilter } from '@mtg-lab/cards/search';

import { DEFAULT_VIEW, isView, VIEW_PARAM, type CardView } from '@/lib/view';

export { defaultDirection };

/** What each colour is called, in the order Magic always lists them. */
export const COLOR_LABELS: Readonly<Record<CardColor, string>> = {
  W: 'White',
  U: 'Blue',
  B: 'Black',
  R: 'Red',
  G: 'Green',
  C: 'Colourless',
};

export const COLOR_OPTIONS: readonly { readonly code: CardColor; readonly label: string }[] =
  CARD_COLORS.map((code) => ({ code, label: COLOR_LABELS[code] }));

/** Cheapest wildcard first, which is the order the package already keeps. */
export const RARITY_OPTIONS: readonly { readonly code: CardRarity; readonly label: string }[] =
  CARD_RARITIES.map((code) => ({ code, label: `${code[0]?.toUpperCase() ?? ''}${code.slice(1)}` }));

/** The card types the filter panel offers, in the order it lists them. */
export const TYPE_OPTIONS: readonly CardType[] = CARD_TYPES;

const SORT_LABELS: Readonly<Record<CardSortKey, string>> = {
  relevance: 'Best match',
  name: 'Name',
  'mana-value': 'Mana value',
  rarity: 'Rarity',
  owned: 'Copies owned',
};

export const SORT_OPTIONS: readonly { readonly key: CardSortKey; readonly label: string }[] =
  CARD_SORTS.map((key) => ({ key, label: SORT_LABELS[key] }));

export const PAGE_SIZE = 48;

export interface CatalogueParams {
  readonly text: string;
  readonly colors: readonly CardColor[];
  /** `null` at either end means "no bound", which is not the same as 0. */
  readonly manaValueMin: number | null;
  readonly manaValueMax: number | null;
  readonly types: readonly CardType[];
  readonly rarities: readonly CardRarity[];
  /** Role tags from `cards tag` (`removal-creature`…); a card needs any one of them. */
  readonly roles: readonly string[];
  readonly ownedOnly: boolean;
  readonly standardOnly: boolean;
  readonly simulatableOnly: boolean;
  readonly sort: CardSortKey;
  readonly direction: SortDirection;
  readonly page: number;
  /** Oracle id of the card whose drawer is open, if any. */
  readonly card: string | null;
  /**
   * Which grid is drawn. Nothing on the server reads it — the two grids are one
   * piece of HTML that CSS chooses between (`lib/view.ts`) — but it rides in the
   * params so every link on the page keeps the view you are looking at.
   */
  readonly view: CardView;
  /**
   * Whether each search hit shows where its place came from — its BM25 rank,
   * its vector rank and the fused score. A learning aid, so off by default, and
   * like the view it changes how the results read rather than which they are.
   */
  readonly ranks: boolean;
}

/** What `/catalogue` shows with nothing in its query string. */
export const DEFAULT_PARAMS: CatalogueParams = {
  text: '',
  colors: [],
  manaValueMin: null,
  manaValueMax: null,
  types: [],
  rarities: [],
  roles: [],
  ownedOnly: false,
  // Standard is the pool this whole project is about; the switch is there to be
  // turned off, not to be found.
  standardOnly: true,
  simulatableOnly: false,
  sort: 'name',
  direction: 'asc',
  page: 1,
  card: null,
  view: DEFAULT_VIEW,
  ranks: false,
};

/** `?colors=WUB` — codes are one character, so no separator is needed. */
function parseColors(value: string): CardColor[] {
  return CARD_COLORS.filter((code) => value.toUpperCase().includes(code));
}

function parseList<T extends string>(value: string, allowed: readonly T[]): T[] {
  const wanted = new Set(value.split(',').map((item) => item.trim().toLowerCase()));
  return allowed.filter((item) => wanted.has(item.toLowerCase()));
}

/** `?mv=2-5`, `?mv=-5` and `?mv=2-` are all ranges; anything else is no range. */
function parseRange(value: string): { min: number | null; max: number | null } {
  const [rawMin = '', rawMax = ''] = value.split('-', 2);
  const bound = (raw: string): number | null => {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
  };
  return { min: bound(rawMin), max: bound(rawMax) };
}

/** Role tags are slugs; anything else in `?roles=` was not written by this app. */
function parseRoles(value: string): string[] {
  return [...new Set(value.split(','))].filter((role) => /^[a-z0-9-]+$/.test(role));
}

function parseFlag(value: string | null, fallback: boolean): boolean {
  if (value === null) return fallback;
  return value !== '0' && value !== 'false';
}

/**
 * Just enough of `URLSearchParams` to read. Next's `useSearchParams` hands back
 * a read-only view of it, and a page hands over a plain object it built one.
 */
export interface ReadableSearchParams {
  get(name: string): string | null;
}

/** Anything the query string does not say is taken from `DEFAULT_PARAMS`. */
export function parseCatalogueParams(search: ReadableSearchParams): CatalogueParams {
  const text = (search.get('q') ?? '').trim();
  const sortRaw = search.get('sort');
  const sort = effectiveSort(CARD_SORTS.find((key) => key === sortRaw) ?? defaultSort(text), text);
  const dir = search.get('dir');
  const range = parseRange(search.get('mv') ?? '');

  return {
    text,
    colors: parseColors(search.get('colors') ?? ''),
    manaValueMin: range.min,
    manaValueMax: range.max,
    types: parseList(search.get('types') ?? '', CARD_TYPES),
    rarities: parseList(search.get('rarity') ?? '', CARD_RARITIES),
    roles: parseRoles(search.get('roles') ?? ''),
    ownedOnly: parseFlag(search.get('owned'), false),
    standardOnly: parseFlag(search.get('standard'), DEFAULT_PARAMS.standardOnly),
    simulatableOnly: parseFlag(search.get('sim'), false),
    sort,
    direction: dir === 'asc' || dir === 'desc' ? dir : defaultDirection(sort),
    page: Math.max(1, Number.parseInt(search.get('page') ?? '1', 10) || 1),
    card: search.get('card'),
    view: viewOf(search) ?? DEFAULT_VIEW,
    ranks: parseFlag(search.get('ranks'), false),
  };
}

/**
 * The view the URL asks for, or `null` when it asks for nothing — which is not
 * the same as asking for text: a URL with no `view` leaves the answer to the
 * remembered choice, and only the client knows that one.
 */
export function viewOf(search: ReadableSearchParams): CardView | null {
  const value = search.get(VIEW_PARAM);
  return isView(value) ? value : null;
}

/**
 * Back to a query string, writing only what differs from the defaults so the URL
 * stays short enough to read and to paste.
 */
export function toSearchParams(params: CatalogueParams): URLSearchParams {
  const search = new URLSearchParams();
  if (params.text !== '') search.set('q', params.text);
  if (params.colors.length > 0) search.set('colors', params.colors.join(''));
  if (params.manaValueMin !== null || params.manaValueMax !== null) {
    search.set('mv', `${params.manaValueMin ?? ''}-${params.manaValueMax ?? ''}`);
  }
  if (params.types.length > 0) search.set('types', params.types.join(','));
  if (params.rarities.length > 0) search.set('rarity', params.rarities.join(','));
  if (params.roles.length > 0) search.set('roles', params.roles.join(','));
  if (params.ownedOnly) search.set('owned', '1');
  if (!params.standardOnly) search.set('standard', '0');
  if (params.simulatableOnly) search.set('sim', '1');
  if (params.sort !== defaultSort(params.text)) search.set('sort', params.sort);
  if (params.direction !== defaultDirection(params.sort)) search.set('dir', params.direction);
  if (params.page > 1) search.set('page', String(params.page));
  if (params.card !== null) search.set('card', params.card);
  if (params.view !== DEFAULT_VIEW) search.set(VIEW_PARAM, params.view);
  if (params.ranks) search.set('ranks', '1');
  return search;
}

/**
 * What a server page receives, as something parseable. Repeated keys collapse to
 * the first value — nothing here is multi-valued, and `?colors=W&colors=U` is a
 * hand-written URL rather than one this app produced.
 */
export function searchParamsOf(
  record: Readonly<Record<string, string | string[] | undefined>>,
): URLSearchParams {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(record)) {
    const first = Array.isArray(value) ? value[0] : value;
    if (first !== undefined) search.set(key, first);
  }
  return search;
}

/** The link a control on the catalogue points at. */
export function catalogueHref(params: CatalogueParams): string {
  const search = toSearchParams(params).toString();
  return search === '' ? '/catalogue' : `/catalogue?${search}`;
}

/**
 * Change part of the state. Anything but the page number takes you back to the
 * first page, because page 7 of a different filter is not where you were — but
 * page 7 of the *same* filter, read as art instead of as text, is exactly where
 * you were, so the view is exempt along with the open drawer and the ranks.
 */
const KEEPS_PAGE: ReadonlySet<string> = new Set(['page', 'card', 'view', 'ranks']);

export function withParams(
  params: CatalogueParams,
  changes: Partial<CatalogueParams>,
): CatalogueParams {
  const resetsPage = Object.keys(changes).some((key) => !KEEPS_PAGE.has(key));
  return {
    ...params,
    ...changes,
    ...(resetsPage && changes.page === undefined ? { page: 1 } : {}),
  };
}

/** Toggle one value of a multi-select filter. */
export function toggle<T>(values: readonly T[], value: T): T[] {
  return values.includes(value) ? values.filter((item) => item !== value) : [...values, value];
}

/** True when anything at all has been narrowed — what "Clear" is enabled by. */
export function isFiltered(params: CatalogueParams): boolean {
  return (
    params.text !== '' ||
    params.colors.length > 0 ||
    params.types.length > 0 ||
    params.rarities.length > 0 ||
    params.roles.length > 0 ||
    params.manaValueMin !== null ||
    params.manaValueMax !== null ||
    params.ownedOnly ||
    params.simulatableOnly ||
    !params.standardOnly
  );
}

/** The state of the page as a query for `@mtg-lab/cards`. */
export function toCardFilter(params: CatalogueParams, simulatable: readonly string[]): CardFilter {
  return {
    text: params.text,
    colors: params.colors,
    ...(params.manaValueMin !== null ? { manaValueMin: params.manaValueMin } : {}),
    ...(params.manaValueMax !== null ? { manaValueMax: params.manaValueMax } : {}),
    types: params.types,
    rarities: params.rarities,
    ...(params.roles.length > 0 ? { tags: params.roles } : {}),
    ownedOnly: params.ownedOnly,
    standardOnly: params.standardOnly,
    ...(params.simulatableOnly ? { oracleIds: simulatable } : {}),
  };
}

/**
 * The same state in the search's vocabulary, which is the deck builder's: so a
 * colour pill keeps meaning "shares this colour" rather than "fits a deck of
 * it", and Universes Beyond is let in, because the catalogue shows the whole
 * pool and only the benchmark leaves it out.
 */
export function toSearchFilter(
  params: CatalogueParams,
  simulatable: readonly string[],
): SearchFilter {
  return {
    colors: params.colors,
    colorMatch: 'any',
    ...(params.manaValueMin !== null ? { minManaValue: params.manaValueMin } : {}),
    ...(params.manaValueMax !== null ? { maxManaValue: params.manaValueMax } : {}),
    types: params.types,
    rarity: params.rarities,
    ...(params.roles.length > 0 ? { roles: params.roles } : {}),
    ownedOnly: params.ownedOnly,
    legalStandard: params.standardOnly,
    excludeUb: false,
    ...(params.simulatableOnly ? { oracleIds: simulatable } : {}),
  };
}
