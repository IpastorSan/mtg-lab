/**
 * Colour identity, said with pigment.
 *
 * Mana pips are Wizards' trademarks and this project may not draw them (see
 * `docs/design/brief.md` § 0), so a card's colours are said with a wash of
 * pigment bleeding in from the binding edge of its tile instead. This module is
 * the one place that turns a list of colour codes into that wash.
 *
 * The pigments themselves are `--mtg-*` in `tokens.css` and are the same in all
 * five themes, because a Boros card is a Boros card whatever light you read it
 * under.
 *
 * Nothing here is ever the only signal: every caller also prints the colour's
 * name or the card's type line. Turn the washes off and the page still works.
 */

import type { CardColor } from '@mtg-lab/cards/options';

/** The theme variables a pigment-coloured control reads. */
export function pigmentVars(color: CardColor): Record<string, string> {
  const suffix = color.toLowerCase();
  return {
    '--pigment': `var(--mtg-${suffix})`,
    '--pigment-ink': `var(--mtg-${suffix}-ink)`,
    '--pigment-text': `var(--mtg-${suffix}-text)`,
  };
}

/** WUBRG, which is the order Magic prints colours in and the order we sort to. */
const ORDER: readonly CardColor[] = ['W', 'U', 'B', 'R', 'G', 'C'];

/** A card's identity in printing order, with colourless spelled out as `C`. */
export function identityOf(colorIdentity: readonly string[]): readonly CardColor[] {
  const colors = ORDER.filter((code) => colorIdentity.includes(code));
  return colors.length === 0 ? ['C'] : colors;
}

/**
 * The angle each band is brushed at. Slightly off the horizontal and slightly
 * different from its neighbours, so a two-colour edge reads as two strokes that
 * met rather than as a bar chart.
 */
const ANGLES = ['96deg', '84deg', '104deg', '88deg', '100deg'];

/**
 * The wash, as `background-image`, `background-size` and `background-position`
 * for the `identity-wash` pseudo-element.
 *
 * Each colour gets a horizontal band down the binding edge, fading out to the
 * right. The bands are taller than their share and overlap, so where two meet
 * the pigments blend instead of butting up against a line — which is both what
 * two washes do on wet paper and how you tell a Boros card from a mono-white
 * one at arm's length.
 *
 * `rgb(from ... / 0)` rather than `transparent` on purpose: interpolating to
 * `transparent` runs a gradient through transparent *black*, which greys a wash
 * out in its own middle. Fading the same colour to zero alpha does not.
 */
export function washStyle(colorIdentity: readonly string[]): Record<string, string> {
  const colors = identityOf(colorIdentity);
  const count = colors.length;
  const band = count === 1 ? '100%' : `calc(100% / ${String(count)} + 14%)`;

  const layers = colors.map((color, index) => {
    const pigment = `var(--mtg-${color.toLowerCase()})`;
    const angle = ANGLES[index % ANGLES.length] ?? '96deg';
    return `linear-gradient(${angle}, ${pigment} 0%, rgb(from ${pigment} r g b / 0.8) 52%, rgb(from ${pigment} r g b / 0) 100%)`;
  });

  return {
    '--ident-bg': layers.join(', '),
    '--ident-size': colors.map(() => `100% ${band}`).join(', '),
    '--ident-position': colors
      .map((_, index) => `0 ${count === 1 ? '0%' : `${String((index * 100) / (count - 1))}%`}`)
      .join(', '),
  };
}
