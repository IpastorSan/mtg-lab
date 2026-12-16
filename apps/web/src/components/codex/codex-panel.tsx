import type { ComponentProps, ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * One of a screen's framed panels, for a route that lays out its own panels
 * over the land instead of sitting in the shell's one hero frame (its root
 * carries `data-shell="open"`, which steps that frame back; `codex.css`).
 *
 * The panel is a `panel`-weight `Frame` — the land's nine-slice border, or the
 * metal hairline and studs without it — around the flat page colour, and its
 * `title` hangs on a plaque across the top edge. The title is whatever the
 * caller makes it: a heading, or the button that folds the panel on a phone.
 */
export function CodexPanel({
  as: Element = 'section',
  title,
  className,
  children,
  ...props
}: Omit<ComponentProps<'section'>, 'title'> & {
  as?: 'section' | 'main' | 'aside';
  title?: ReactNode;
}) {
  return (
    <Element className={cn('frame frame-panel codex-panel', className)} {...props}>
      {title}
      {children}
    </Element>
  );
}

/** The plaque a panel's title is hung on. */
export function PanelTitle({
  as: Heading = 'h2',
  className,
  ...props
}: ComponentProps<'h2'> & { as?: 'h1' | 'h2' }) {
  return <Heading className={cn('plaque codex-panel-title', className)} {...props} />;
}

/**
 * The row a screen's panels sit in, and the root that opts the route out of
 * the shell's hero frame: `data-shell="open"` has to be on the frame's direct
 * child for `.frame-hero:has(> [data-shell='open'])` to step it back, so every
 * route that lays out its own panels uses this rather than repeating it.
 */
export function CodexScreen({
  as: Element = 'div',
  className,
  ...props
}: ComponentProps<'div'> & { as?: 'div' | 'main' }) {
  return (
    <Element
      data-shell="open"
      className={cn(
        'codex-open flex flex-col gap-8 py-2 lg:flex-row lg:items-start lg:gap-6',
        className,
      )}
      {...props}
    />
  );
}
