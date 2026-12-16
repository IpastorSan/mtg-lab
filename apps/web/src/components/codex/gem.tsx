import type { CSSProperties } from 'react';

import { GEM_NAMES, type GemColor } from '@/lib/codex/game';
import { cn } from '@/lib/utils';

/**
 * A colour's faceted sigil — pearl, sapphire, onyx, ruby, emerald, each its own
 * cut and none of them a circle, because the colours' real symbols are mana
 * symbols this project may not draw (brief § 0). The painted sigil comes from
 * the art manifest; the CSS cut under it is the fallback.
 *
 * Decorative by default: every caller prints the colour's or the land's name
 * beside it or on the control it sits in. Give `label` when it stands alone.
 */
export function Gem({
  color,
  size,
  label,
  className,
}: {
  color: GemColor;
  /** Any CSS length; defaults to 1.5rem. */
  size?: string;
  label?: string;
  className?: string;
}) {
  const style = size === undefined ? undefined : ({ '--gem-size': size } as CSSProperties);
  return (
    <span
      className={cn('gem', `gem-${color.toLowerCase()}`, className)}
      data-gem={GEM_NAMES[color]}
      style={style}
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    />
  );
}
