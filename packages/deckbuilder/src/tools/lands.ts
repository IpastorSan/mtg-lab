/**
 * `deck_suggest_lands`: a basic-land split for the deck's pips. It proposes and
 * does not edit — the model makes the change with `deck_add`/`deck_remove`, so
 * the user sees each one.
 *
 * The non-basic lands already in the deck stay. The basics that fill the rest
 * of the land count are split in proportion to the coloured pips, by largest
 * remainder so they sum exactly. Choosing dual lands is left for later.
 */
import {
  averageManaValue,
  BASIC_TYPES,
  cardOf,
  colorPips,
  colorSources,
  COLORS,
  isBasicLand,
  isLand,
  type Color,
  type Deck,
  type DeckEntry,
} from '../deck.js';
import { frontFaceName, type CardFacts, type CardPool } from '../pool.js';
import type { ToolContext } from './context.js';
import { failure, ok, type ToolOutput } from './result.js';
import { suggestLandCount } from './stats.js';

/** The basic land that makes each colour: `BASIC_TYPES` turned round. */
export const BASIC_LANDS = Object.fromEntries(
  Object.entries(BASIC_TYPES).map(([name, color]) => [color, name]),
) as Readonly<Record<Color, string>>;

/** The colour a basic land makes, by its basic land type, so a snow basic counts too. */
function basicColor(card: CardFacts): Color | undefined {
  return frontFaceName(card.typeLine)
    .split(/\s+/)
    .map((word) => BASIC_TYPES[word])
    .find((color) => color !== undefined);
}

export interface BasicCount {
  readonly color: Color;
  readonly name: string;
  readonly count: number;
  /** Copies of this basic the deck plays now. */
  readonly current: number;
}

export interface LandSuggestion {
  /** The land count the split is for. */
  readonly lands: number;
  /** Whether {@link lands} came from `suggestLandCount` rather than the caller. */
  readonly suggested: boolean;
  /** Non-basic lands kept as they are. */
  readonly nonbasic: number;
  /** One row per colour with pips, and per basic the deck plays now. */
  readonly basics: readonly BasicCount[];
  readonly pips: Readonly<Record<Color, number>>;
  /** Sources per colour with the split in place of the deck's basics. */
  readonly sources: Readonly<Record<Color, number>>;
}

/**
 * `count` basics split by `pips`: each colour gets the floor of its share,
 * and what is left goes to the largest remainders, ties to the colour with
 * more pips, then in WUBRG order.
 */
export function splitBasics(
  count: number,
  pips: Readonly<Record<Color, number>>,
): Record<Color, number> {
  const split: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const total = COLORS.reduce((sum, color) => sum + pips[color], 0);
  if (total === 0 || count <= 0) return split;
  const quotas = COLORS.map((color) => ({ color, quota: (count * pips[color]) / total }));
  for (const { color, quota } of quotas) split[color] = Math.floor(quota);
  const left = count - COLORS.reduce((sum, color) => sum + split[color], 0);
  quotas
    .filter(({ quota }) => quota > 0)
    .sort(
      (a, b) =>
        b.quota - Math.floor(b.quota) - (a.quota - Math.floor(a.quota)) ||
        pips[b.color] - pips[a.color],
    )
    .slice(0, left)
    .forEach(({ color }) => (split[color] += 1));
  return split;
}

/**
 * The split for `lands` lands, or for {@link suggestLandCount}'s count when
 * none is given, or `null` when the deck has no coloured pips to split by.
 */
export function suggestLands(deck: Deck, pool: CardPool, lands?: number): LandSuggestion | null {
  const pips = colorPips(deck, pool);
  if (COLORS.every((color) => pips[color] === 0)) return null;
  const target = lands ?? suggestLandCount(averageManaValue(deck, pool));

  const current: Record<Color, number> = { W: 0, U: 0, B: 0, R: 0, G: 0 };
  const nonbasic: DeckEntry[] = [];
  for (const entry of deck.main) {
    const card = cardOf(entry, pool);
    if (card === undefined || !isLand(card)) continue;
    if (!isBasicLand(card)) nonbasic.push(entry);
    else {
      const color = basicColor(card);
      if (color !== undefined) current[color] += entry.count;
    }
  }
  const kept = nonbasic.reduce((sum, entry) => sum + entry.count, 0);
  const split = splitBasics(target - kept, pips);
  const sources = colorSources({ ...deck, main: nonbasic }, pool);
  for (const color of COLORS) sources[color] += split[color];

  return {
    lands: target,
    suggested: lands === undefined,
    nonbasic: kept,
    basics: COLORS.filter((color) => split[color] > 0 || current[color] > 0).map((color) => ({
      color,
      name: BASIC_LANDS[color],
      count: split[color],
      current: current[color],
    })),
    pips,
    sources,
  };
}

function change(row: BasicCount): string {
  const delta = row.count - row.current;
  if (delta === 0) return `now ${String(row.current)}, no change`;
  return `now ${String(row.current)}, ${delta > 0 ? '+' : '−'}${String(Math.abs(delta))}`;
}

export function formatLands(suggestion: LandSuggestion): string {
  const why = suggestion.suggested ? ', the count deck_stats suggests' : '';
  const basics = suggestion.lands - suggestion.nonbasic;
  const head =
    basics <= 0
      ? `${String(suggestion.lands)} lands${why}: the ${String(suggestion.nonbasic)} non-basic lands already fill them, so no basics.`
      : `${String(suggestion.lands)} lands${why}, keeping the ${String(suggestion.nonbasic)} non-basic: ${String(basics)} basics split by pips`;
  const colored = COLORS.filter((color) => suggestion.pips[color] > 0);
  return [
    head,
    ...suggestion.basics.map((row) => `  ${String(row.count)} ${row.name} (${change(row)})`),
    `Sources then: ${colored
      .map(
        (color) =>
          `${color} ${String(suggestion.sources[color])} for ${String(suggestion.pips[color])} pips`,
      )
      .join(', ')}`,
    'Make the change with deck_add and deck_remove.',
  ].join('\n');
}

export interface SuggestLandsParams {
  /** The land count to split for; defaults to the suggested one. */
  readonly lands?: number;
}

export function deckSuggestLands(
  ctx: ToolContext,
  deck: Deck | null,
  params: SuggestLandsParams,
): ToolOutput<LandSuggestion> {
  if (deck === null) return failure('No deck is open. Add cards with deck_add first.');
  const { lands } = params;
  if (lands !== undefined && (!Number.isInteger(lands) || lands < 0 || lands > 60)) {
    return failure(`lands must be a whole number from 0 to 60, not ${String(lands)}`);
  }
  const suggestion = suggestLands(deck, ctx.pool, lands);
  if (suggestion === null) {
    return failure('The deck has no coloured pips yet, so there is nothing to split basics by.');
  }
  return ok(formatLands(suggestion), suggestion);
}
