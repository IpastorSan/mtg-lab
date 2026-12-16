import type { CSSProperties } from 'react';

import { cn } from '@/lib/utils';

/** The pilots and the advisor the art contract paints a bust for. */
export type PortraitId = 'greedy' | 'random' | 'clef' | 'policy' | 'selfplay' | 'llm' | 'advisor';

/**
 * A character's bust in an arched, metal-rimmed frame. The painting comes from
 * the art manifest (`--art-portrait-<id>`); until it lands the frame shows the
 * name's initial on the land's light. The name is the accessible label.
 */
export function Portrait({
  id,
  name,
  size,
  className,
}: {
  /** `null` for a character the art contract paints no bust for: the initial only. */
  id: PortraitId | null;
  name: string;
  /** Width as any CSS length; the height follows at 3:4. Defaults to 6rem. */
  size?: string | undefined;
  className?: string;
}) {
  const style = {
    '--portrait-art': id === null ? 'none' : `var(--art-portrait-${id}, none)`,
    ...(size === undefined ? {} : { '--portrait-size': size }),
  } as CSSProperties;
  return (
    <span role="img" aria-label={name} className={cn('portrait', className)} style={style}>
      <span aria-hidden>{name.slice(0, 1)}</span>
    </span>
  );
}
