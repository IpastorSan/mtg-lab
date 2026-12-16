import type { CardColor } from '@mtg-lab/cards/options';

import type { GemColor } from '@/lib/codex/game';
import { cn } from '@/lib/utils';

/**
 * A colour's faceted sigil — pearl hexagon, sapphire oval, onyx shield, ruby
 * trillion, emerald step-cut; none of them a circle, because the colours' real
 * symbols are mana symbols this project may not draw (brief § 0). The painted
 * sigil comes from the art manifest; the CSS cut under it is the fallback.
 * Size it with `--gem-size`.
 *
 * Decorative by default: every caller prints the colour's or the land's name
 * beside it or on the control it sits in. Give `label` when it stands alone.
 */
export function Gem({
  color,
  label,
  className,
}: {
  color: GemColor;
  label?: string;
  className?: string;
}) {
  return (
    <span
      className={cn('gem', `gem-${color.toLowerCase()}`, className)}
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    />
  );
}

/**
 * Any card colour's mark beside its name: the gem sigil for the five colours,
 * and for colourless, which has no gem, the torn chip of pigment. Decorative;
 * the caller prints the name.
 */
export function ColorSigil({ color, className }: { color: CardColor; className?: string }) {
  return color === 'C' ? (
    <span aria-hidden className="identity-chip" />
  ) : (
    <Gem color={color} className={className} />
  );
}
