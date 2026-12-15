/**
 * The open deck as retrieval reads it: its colours, which narrow a search the
 * way the builder would, and a few lines of summary — colours, curve, roles,
 * strategy — that Clef reads beside the ask, so "removal" in a mono-black
 * aggro deck and in a blue-white control deck are different asks.
 */
import { deckColors, type Color, type Deck } from '../deck.js';
import type { ToolContext } from '../tools/context.js';
import { statsOf } from '../tools/stats.js';

export interface DeckContext {
  /** Colours the deck has coloured pips in, WUBRG order. */
  readonly colors: readonly Color[];
  /** The deck in words, for a classifier's `state`. */
  readonly summary: string;
}

const ROLES_SHOWN = 6;

/** The context an open deck gives, or `null` for an empty one, which says nothing. */
export function deckContextOf(
  ctx: Pick<ToolContext, 'db' | 'pool'>,
  deck: Deck,
): DeckContext | null {
  if (deck.main.length === 0) return null;
  const stats = statsOf(ctx, deck);
  const colors = deckColors(deck, ctx.pool);
  const strategy = deck.strategy;
  const curve = stats.curve
    .map((count, manaValue) =>
      count === 0
        ? null
        : `${String(count)}×${String(manaValue)}${manaValue === stats.curve.length - 1 ? '+' : ''}`,
    )
    .filter((part) => part !== null)
    .join(' ');
  const roles = (stats.roles ?? [])
    .slice(0, ROLES_SHOWN)
    .map((role) => `${role.role} ${String(role.count)}`)
    .join(', ');
  const summary = [
    `Deck being built: ${String(stats.main)} cards, ${colors.length === 0 ? 'no colours yet' : `colours ${colors.join('')}`}.`,
    ...(strategy.trim() === '' ? [] : [`Strategy: ${strategy.trim()}`]),
    ...(curve === '' ? [] : [`Curve (copies × mana value): ${curve}.`]),
    ...(roles === '' ? [] : [`Roles so far: ${roles}.`]),
  ].join('\n');
  return { colors, summary };
}
