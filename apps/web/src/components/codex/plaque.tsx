import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/**
 * A bevelled metal plate carrying a label: a section title hung on a frame, or
 * (as `className="plaque"` on a link) a tab in the top bar. `current` marks the
 * chosen one with a glow and a set stone underneath — two signals, so it reads
 * without colour.
 */
export function Plaque({
  current = false,
  className,
  ...props
}: ComponentProps<'span'> & { current?: boolean }) {
  return (
    <span data-current={current ? '' : undefined} className={cn('plaque', className)} {...props} />
  );
}
