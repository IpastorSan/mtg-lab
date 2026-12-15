/**
 * The open deck as retrieval reads it: its colours, which narrow a search the
 * way the builder would, and a few lines of summary — colours, curve, roles,
 * strategy — that Clef reads beside the ask, so "removal" in a mono-black
 * aggro deck and in a blue-white control deck are different asks.
 */
import type { Color } from '../deck.js';
import type { DeckStats } from '../tools/stats.js';

export interface DeckContext {
  /** Colours the deck has coloured pips in, WUBRG order. */
  readonly colors: readonly Color[];
  /** The deck in words, for a classifier's `state`. */
  readonly summary: string;
}

const ROLES_SHOWN = 6;

/** The context a deck's stats give; `strategy` is the deck's own note, if any. */
export function deckContext(stats: DeckStats, strategy = ''): DeckContext {
  const colors = stats.colors.filter((color) => color.pips > 0).map((color) => color.color);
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
