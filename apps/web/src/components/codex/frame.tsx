import type { ComponentProps, ElementType } from 'react';

import { cn } from '@/lib/utils';

export type FrameWeight = 'hero' | 'panel' | 'hairline';

type FrameProps<T extends ElementType> = {
  /** Hero for the page's main panel and headers, panel for cards, hairline for dense lists. */
  weight?: FrameWeight;
  /** Fill with `--card` instead of `--background`, for a frame inside a frame. */
  card?: boolean;
  as?: T;
} & Omit<ComponentProps<T>, 'as'>;

/**
 * A framed panel: the land's painted nine-slice border around a calm, flat
 * interior, or a metal hairline with corner studs where that art has not
 * landed. All of it is CSS (`.frame` in `app/codex.css`), reading the
 * variables the art manifest defines, so a Frame works the same in a server or
 * a client tree and never asks for a file the manifest does not list.
 *
 * Ornament stops at the border: whatever is put inside sits on a solid panel
 * colour, which is what keeps every text pair at 4.5:1.
 */
export function Frame<T extends ElementType = 'div'>({
  weight = 'panel',
  card = false,
  as,
  className,
  ...props
}: FrameProps<T>) {
  const Component: ElementType = as ?? 'div';
  return (
    <Component
      data-frame={weight}
      className={cn('frame', `frame-${weight}`, card && 'frame-card', className)}
      {...props}
    />
  );
}
