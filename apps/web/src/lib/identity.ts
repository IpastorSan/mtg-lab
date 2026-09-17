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

import { CARD_COLORS, type CardColor } from '@mtg-lab/cards/options';

/** The theme variables a pigment-coloured control reads. */
export function pigmentVars(color: CardColor): Record<string, string> {
  const suffix = color.toLowerCase();
  return {
    '--pigment': `var(--mtg-${suffix})`,
    '--pigment-ink': `var(--mtg-${suffix}-ink)`,
  };
}

/**
 * A card's identity in printing order, with colourless spelled out as `C`.
 *
 * `CARD_COLORS` is WUBRG + C and is the package's list, not a second copy of it:
 * a filter that agreed with the pool about which colours exist but not about
 * their order would sort tiles one way and paint them another.
 */
export function identityOf(colorIdentity: readonly string[]): readonly CardColor[] {
  const colors = CARD_COLORS.filter((code) => colorIdentity.includes(code));
  return colors.length === 0 ? ['C'] : colors;
}

/** Just off the horizontal, so the bands read as brushed rather than ruled. */
const ANGLE = '96deg';

/** What one identity's style object looks like, keyed by its colours. */
const CACHE = new Map<string, Record<string, string>>();

/**
 * The wash, as one `background` shorthand for the `identity-wash` pseudo-element.
 *
 * Each colour gets a horizontal band down the binding edge, fading out to the
 * right. The bands are taller than their share and overlap, so where two meet
 * the pigments blend instead of butting up against a line — which is both what
 * two washes do on wet paper and how you tell a Boros card from a mono-white one
 * at arm's length.
 *
 * `rgb(from ... / 0)` rather than `transparent` on purpose: interpolating to
 * `transparent` runs a gradient through transparent *black*, which greys a wash
 * out in its own middle. Fading the same colour to zero alpha does not.
 *
 * Memoised because a page is forty-eight tiles drawn from at most thirty-two
 * distinct identities, and because a stable object lets React skip the `style`
 * prop when a tile re-renders.
 */
export function washStyle(colorIdentity: readonly string[]): Record<string, string> {
  const colors = identityOf(colorIdentity);
  const key = colors.join('');

  let style = CACHE.get(key);
  if (style === undefined) {
    const count = colors.length;
    const band = count === 1 ? '100%' : `calc(100% / ${String(count)} + 14%)`;

    style = {
      '--ident-bg': colors
        .map((color, index) => {
          const pigment = `var(--mtg-${color.toLowerCase()})`;
          const y = count === 1 ? '0%' : `${String((index * 100) / (count - 1))}%`;
          const fade = `linear-gradient(${ANGLE}, ${pigment} 0%, rgb(from ${pigment} r g b / 0.8) 52%, rgb(from ${pigment} r g b / 0) 100%)`;
          return `${fade} 0 ${y} / 100% ${band} no-repeat`;
        })
        .join(', '),
    };
    CACHE.set(key, style);
  }
  return style;
}
