/**
 * The catalogue's state, which lives in the URL and nowhere else.
 *
 * Every control on the page is a link or a router push: the filter panel reads
 * what it should look like out of `searchParams`, and the page reads the same
 * thing to build its query. That is what makes a filtered grid something you can
 * paste to someone, reload, or step back through with the browser's own Back
 * button, and it is why there is no client-side store here.
 *
 * Only types are imported from `@mtg-lab/cards` — this module is bundled into
 * the browser and the package it queries is `node:sqlite` all the way down.
 */

import type { CardColor, CardFilter, CardSortKey, SortDirection } from '@mtg-lab/cards';

/** Colours, in the order Magic always lists them, plus colourless. */
export const COLOR_OPTIONS: readonly { readonly code: CardColor; readonly label: string }[] = [
  { code: 'W', label: 'White' },
  { code: 'U', label: 'Blue' },
  { code: 'B', label: 'Black' },
  { code: 'R', label: 'Red' },
  { code: 'G', label: 'Green' },
  { code: 'C', label: 'Colourless' },
];

export const RARITY_OPTIONS: readonly { readonly code: string; readonly label: string }[] = [
  { code: 'common', label: 'Common' },
  { code: 'uncommon', label: 'Uncommon' },
  { code: 'rare', label: 'Rare' },
  { code: 'mythic', label: 'Mythic' },
  { code: 'basic', label: 'Basic' },
];

/** The card types the filter panel offers, in the order it lists them. */
export const TYPE_OPTIONS: readonly string[] = [
  'Creature',
  'Instant',
  'Sorcery',
  'Artifact',
  'Enchantment',
  'Land',
  'Planeswalker',
  'Battle',
  'Kindred',
];

export const SORT_OPTIONS: readonly { readonly key: CardSortKey; readonly label: string }[] = [
  { key: 'relevance', label: 'Best match' },
  { key: 'name', label: 'Name' },
  { key: 'mana-value', label: 'Mana value' },
  { key: 'rarity', label: 'Rarity' },
  { key: 'owned', label: 'Copies owned' },
];

export const PAGE_SIZE = 48;

export interface CatalogueParams {
  readonly text: string;
  readonly colors: readonly CardColor[];
  /** `null` at either end means "no bound", which is not the same as 0. */
  readonly manaValueMin: number | null;
  readonly manaValueMax: number | null;
  readonly types: readonly string[];
  readonly rarities: readonly string[];
  readonly ownedOnly: boolean;
  readonly standardOnly: boolean;
  readonly simulatableOnly: boolean;
  readonly sort: CardSortKey;
  readonly direction: SortDirection;
  readonly page: number;
  /** Oracle id of the card whose drawer is open, if any. */
  readonly card: string | null;
}

/** A search box full of text is asking for the best match, not for A-to-Z. */
function defaultSort(text: string): CardSortKey {
  return text === '' ? 'name' : 'relevance';
}

/** Owned counts read best largest-first; everything else reads smallest-first. */
export function defaultDirection(sort: CardSortKey): SortDirection {
  return sort === 'owned' ? 'desc' : 'asc';
}

/** What `/catalogue` shows with nothing in its query string. */
export const DEFAULT_PARAMS: CatalogueParams = {
  text: '',
  colors: [],
  manaValueMin: null,
  manaValueMax: null,
  types: [],
  rarities: [],
  ownedOnly: false,
  // Standard is the pool this whole project is about; the switch is there to be
  // turned off, not to be found.
  standardOnly: true,
  simulatableOnly: false,
  sort: 'name',
  direction: 'asc',
  page: 1,
  card: null,
};

/** `?colors=WUB` — codes are one character, so no separator is needed. */
function parseColors(value: string): CardColor[] {
  const codes = COLOR_OPTIONS.map((option) => option.code);
  return codes.filter((code) => value.toUpperCase().includes(code));
}

function parseList(value: string, allowed: readonly string[]): string[] {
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
  const sort = SORT_OPTIONS.find((option) => option.key === sortRaw)?.key ?? defaultSort(text);
  // Relevance means bm25, which only exists while there is something to match.
  const effectiveSort = sort === 'relevance' && text === '' ? 'name' : sort;
  const dir = search.get('dir');
  const range = parseRange(search.get('mv') ?? '');

  return {
    text,
    colors: parseColors(search.get('colors') ?? ''),
    manaValueMin: range.min,
    manaValueMax: range.max,
    types: parseList(search.get('types') ?? '', TYPE_OPTIONS),
    rarities: parseList(
      search.get('rarity') ?? '',
      RARITY_OPTIONS.map((option) => option.code),
    ),
    ownedOnly: parseFlag(search.get('owned'), false),
    standardOnly: parseFlag(search.get('standard'), DEFAULT_PARAMS.standardOnly),
    simulatableOnly: parseFlag(search.get('sim'), false),
    sort: effectiveSort,
    direction: dir === 'asc' || dir === 'desc' ? dir : defaultDirection(effectiveSort),
    page: Math.max(1, Number.parseInt(search.get('page') ?? '1', 10) || 1),
    card: search.get('card'),
  };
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
  if (params.ownedOnly) search.set('owned', '1');
  if (!params.standardOnly) search.set('standard', '0');
  if (params.simulatableOnly) search.set('sim', '1');
  if (params.sort !== defaultSort(params.text)) search.set('sort', params.sort);
  if (params.direction !== defaultDirection(params.sort)) search.set('dir', params.direction);
  if (params.page > 1) search.set('page', String(params.page));
  if (params.card !== null) search.set('card', params.card);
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
 * first page, because page 7 of a different filter is not where you were.
 */
export function withParams(
  params: CatalogueParams,
  changes: Partial<CatalogueParams>,
): CatalogueParams {
  const resetsPage = Object.keys(changes).some((key) => key !== 'page' && key !== 'card');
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
    ownedOnly: params.ownedOnly,
    standardOnly: params.standardOnly,
    ...(params.simulatableOnly ? { oracleIds: simulatable } : {}),
  };
}
