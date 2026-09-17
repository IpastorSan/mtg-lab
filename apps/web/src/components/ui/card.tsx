import * as React from 'react';
import { cn } from 'cn';

/**
 * The one surface allowed a die-cut corner.
 *
 * `--radius-card` is 11px and only a thing that *is* a card gets it; everything
 * else in this app is a printed form field at `--radius` (3px). A card sits on
 * the paper with a `--border` hairline and no shadow at rest — a shadow at rest
 * would mean every tile in a grid of forty-eight is floating, which is not a
 * thing paper does. `interactive` is the one that lifts, and it lifts 2px.
 *
 * `papered` is not optional on an opaque surface: the grain is a fixed layer on
 * `body`, so a card that did not put it back would be the one rectangle on the
 * page where the paper stops — and at forty-eight tiles that is most of the page.
 *
 * **The leading edge is a variable, not a padding.** `--card-inset` is what each
 * slot indents by, read with a 1rem fallback so a plain Card needs to set
 * nothing. It exists because the identity wash paints *into* that edge and no
 * text may sit on the pigment (see `globals.css`), and because a padding utility
 * would win the cascade against anything the wash tried to say — a variable read
 * at the point of use cannot be overruled that way.
 *
 * The wash itself is a `::before` on this root, which is why `overflow-hidden`
 * is not optional: it is what clips the pigment to the die-cut corner. And a
 * Scryfall card image must never be one of the things it sits under (§ 0).
 */
function Card({
  className,
  interactive = false,
  ...props
}: React.ComponentProps<'div'> & { interactive?: boolean }) {
  return (
    <div
      data-slot="card"
      className={cn(
        'bg-card text-card-foreground border-border rounded-card papered relative flex flex-col overflow-hidden border',
        interactive &&
          'transition-[transform,box-shadow] duration-120 hover:-translate-y-0.5 hover:shadow-[0_2px_0_var(--border),0_8px_20px_rgb(0_0_0/0.14)] focus-within:-translate-y-0.5',
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-header"
      className={cn(
        'relative flex flex-col gap-1 pe-4 pt-3.5 ps-[var(--card-inset,1rem)]',
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-title"
      className={cn('font-display text-lg leading-tight', className)}
      {...props}
    />
  );
}

/**
 * The type line, and the hairline under it — the divider a printed card has
 * between its type and its rules text, doing the same job here.
 */
function CardDescription({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-description"
      className={cn('text-muted-foreground border-border border-b pb-1.5 text-sm', className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-content"
      className={cn('relative py-2.5 pe-4 ps-[var(--card-inset,1rem)]', className)}
      {...props}
    />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        'font-data text-muted-foreground relative mt-auto flex items-baseline justify-between gap-2 pt-1 pb-3 pe-4 ps-[var(--card-inset,1rem)] text-xs',
        className,
      )}
      {...props}
    />
  );
}

export { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter };
