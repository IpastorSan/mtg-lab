/**
 * `deck_stats`: the numbers a deck is tuned by — the curve, coloured pips
 * against the lands that pay them, the type breakdown, what the cards do (from
 * the pool's role tags, when `cards tag` has run) and how many lands the curve
 * wants. Every count comes from the same `deck.ts` helpers the web deck panel
 * draws, so the two never disagree about a deck.
 */
import { cardTags, hasCardTags } from '@mtg-lab/cards';

import {
  averageManaValue,
  cardOf,
  colorPips,
  colorSources,
  COLORS,
  curve,
  isBasicLand,
  isLand,
  landCount,
  totalCards,
  type Color,
  type Deck,
} from '../deck.js';
import type { CardFacts, CardPool } from '../pool.js';
import type { ToolContext } from './context.js';
import { failure, ok, type ToolOutput } from './result.js';
import { curveLines, deckView } from './view.js';

/** The curve stops at 6+, as the web deck panel's does. */
export const STATS_CURVE_TOP = 6;

/** The deck size a land count is suggested for. */
const LANDS_FOR_SIXTY = 24;
/** The average mana value {@link LANDS_FOR_SIXTY} suits. */
const PIVOT_MANA_VALUE = 3;
/** Lands per mana value of average, either side of the pivot. */
const LANDS_PER_MANA_VALUE = 2;
const FEWEST_LANDS = 20;
const MOST_LANDS = 27;

/**
 * Lands a 60-card deck wants for its average mana value.
 *
 * The heuristic: 24 lands — 40% of sixty, the usual Standard count, and what
 * most of the starter decks play — at an average mana value of 3; two lands
 * more or fewer for each mana value the average sits above or below that
 * (Frank Karsten's land-count regression for 60-card decks puts the slope near
 * 1.9); rounded, and held to 20–27, past which the curve wants a closer look
 * than an average gives. A 17 + adjustment rule is the 40-card Limited
 * version of the same idea, which is why the base here is 24.
 *
 * It reads only the average: cheap card draw, ramp and modal lands all lower
 * the real need a little, and are left to the builder.
 */
export function suggestLandCount(average: number): number {
  const raw = LANDS_FOR_SIXTY + LANDS_PER_MANA_VALUE * (average - PIVOT_MANA_VALUE);
  return Math.min(MOST_LANDS, Math.max(FEWEST_LANDS, Math.round(raw)));
}

export interface ColorStat {
  readonly color: Color;
  /** Coloured mana symbols in the main deck's costs, copies counted. */
  readonly pips: number;
  /** This colour's part of all coloured pips, 0–1. */
  readonly share: number;
  /** Lands that can make this colour, copies counted. */
  readonly sources: number;
}

export interface RoleCount {
  readonly role: string;
  /** Copies in the main deck playing the role. */
  readonly count: number;
  /** `3 Savannah Lions`, in deck order. */
  readonly cards: readonly string[];
}

export interface DeckStats {
  readonly name: string;
  readonly slug: string;
  readonly main: number;
  readonly lands: number;
  /** Non-land cards by mana value; the last bucket holds {@link STATS_CURVE_TOP} and up. */
  readonly curve: readonly number[];
  readonly averageManaValue: number;
  /** Colours with a pip or a source, in WUBRG order. */
  readonly colors: readonly ColorStat[];
  readonly types: readonly { readonly type: string; readonly count: number }[];
  /** Role counts from the pool's tags; `null` when the pool has none. */
  readonly roles: readonly RoleCount[] | null;
  /** {@link suggestLandCount} for this curve. */
  readonly suggestedLands: number;
}

/**
 * Which of a card's tags count as roles. Speed and archetype tags
 * (`speed:fast`, `archetype:aggro`) are not roles. A land counts only for
 * `utility-land`, and a basic land for nothing: the tagger calls basics
 * "ramp" and "utility-land", and a land that taps for mana is neither.
 */
function roleTags(tags: readonly string[], card: CardFacts): string[] {
  if (isBasicLand(card)) return [];
  const land = isLand(card);
  return tags.filter((tag) => !tag.includes(':') && (!land || tag === 'utility-land'));
}

function countRoles(
  deck: Deck,
  pool: CardPool,
  tags: ReadonlyMap<string, readonly string[]>,
): RoleCount[] {
  const roles = new Map<string, { count: number; cards: string[] }>();
  for (const entry of deck.main) {
    const card = cardOf(entry, pool);
    if (card === undefined) continue;
    for (const role of roleTags(tags.get(card.oracleId) ?? [], card)) {
      const seen = roles.get(role) ?? { count: 0, cards: [] };
      seen.count += entry.count;
      seen.cards.push(`${String(entry.count)} ${card.name}`);
      roles.set(role, seen);
    }
  }
  return [...roles]
    .map(([role, { count, cards }]) => ({ role, count, cards }))
    .sort((a, b) => b.count - a.count || a.role.localeCompare(b.role));
}

/**
 * The stats of a deck. `tags` is every main-deck card's tags by oracle id, or
 * `null` when the pool carries none, which leaves `roles` null rather than
 * claiming the deck plays no roles.
 */
export function deckStats(
  deck: Deck,
  pool: CardPool,
  tags: ReadonlyMap<string, readonly string[]> | null,
): DeckStats {
  const pips = colorPips(deck, pool);
  const sources = colorSources(deck, pool);
  const totalPips = COLORS.reduce((total, color) => total + pips[color], 0);
  const average = averageManaValue(deck, pool);
  return {
    name: deck.name,
    slug: deck.slug,
    main: totalCards(deck),
    lands: landCount(deck, pool),
    curve: curve(deck, pool, STATS_CURVE_TOP),
    averageManaValue: average,
    colors: COLORS.filter((color) => pips[color] > 0 || sources[color] > 0).map((color) => ({
      color,
      pips: pips[color],
      share: totalPips === 0 ? 0 : pips[color] / totalPips,
      sources: sources[color],
    })),
    types: deckView(deck, pool).groups.map(({ type, count }) => ({ type, count })),
    roles: tags === null ? null : countRoles(deck, pool, tags),
    suggestedLands: suggestLandCount(average),
  };
}

function percent(share: number): string {
  return `${String(Math.round(share * 100))}%`;
}

function colorLines(colors: readonly ColorStat[]): string[] {
  if (colors.length === 0) return ['Colours: no coloured pips or sources yet'];
  const pad = (text: string | number, width: number): string => String(text).padStart(width);
  return [
    'Colours  pips  share  sources',
    ...colors.map(
      (stat) =>
        `  ${stat.color}     ${pad(stat.pips, 4)}  ${pad(percent(stat.share), 5)}  ${pad(stat.sources, 7)}`,
    ),
  ];
}

function roleLines(roles: readonly RoleCount[] | null): string[] {
  if (roles === null) return ['Roles: the pool has no role tags (run `pnpm cards tag`)'];
  if (roles.length === 0) return ['Roles: no tagged roles among these cards'];
  return [
    'Roles (from card tags)',
    ...roles.map((role) => `  ${role.role} ${String(role.count)}: ${role.cards.join(', ')}`),
  ];
}

export function formatStats(stats: DeckStats): string {
  const average = stats.averageManaValue.toFixed(2);
  return [
    `${stats.name} (${stats.slug}) — ${String(stats.main)} cards: ${String(stats.main - stats.lands)} spells, ${String(stats.lands)} lands`,
    ...curveLines(stats.curve, undefined, `Curve (average mana value ${average})`),
    ...colorLines(stats.colors),
    `Types: ${stats.types.map(({ type, count }) => `${type} ${String(count)}`).join(', ')}`,
    ...roleLines(stats.roles),
    `Lands: ${String(stats.lands)} in the deck; ${String(stats.suggestedLands)} suggested for sixty cards at average mana value ${average}`,
  ].join('\n');
}

/** The stats of a deck, with the role tags the pool holds for its cards. */
export function statsOf(ctx: Pick<ToolContext, 'db' | 'pool'>, deck: Deck): DeckStats {
  const ids = deck.main.flatMap((entry) => (entry.oracleId === null ? [] : [entry.oracleId]));
  const tags = hasCardTags(ctx.db) ? cardTags(ctx.db, ids) : null;
  return deckStats(deck, ctx.pool, tags);
}

export function deckStatsTool(ctx: ToolContext, deck: Deck | null): ToolOutput<DeckStats> {
  if (deck === null || deck.main.length === 0) {
    return failure('No cards to count yet. Add some with deck_add.');
  }
  const stats = statsOf(ctx, deck);
  return ok(formatStats(stats), stats);
}
