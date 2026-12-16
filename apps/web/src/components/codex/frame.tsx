import type { ComponentProps } from 'react';

import { cn } from '@/lib/utils';

/**
 * A framed panel: the land's painted nine-slice border around a calm, flat
 * interior, or a metal hairline with corner studs where that art has not
 * landed. All of it is CSS (`.frame` in `app/codex.css`), reading the
 * variables the art manifest defines, so a Frame works the same in a server or
 * a client tree and never asks for a file the manifest does not list.
 *
 * Ornament stops at the border: whatever is put inside sits on a solid panel
 * colour, which is what keeps every text pair at 4.5:1. `hero` is for the
 * page's main panel and headers, `panel` for cards, `hairline` for dense lists.
 */
export function Frame({
  weight = 'panel',
  className,
  ...props
}: ComponentProps<'div'> & { weight?: 'hero' | 'panel' | 'hairline' }) {
  return <div className={cn('frame', `frame-${weight}`, className)} {...props} />;
}
