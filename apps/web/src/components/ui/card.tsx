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
 * The identity wash (see `globals.css`) is a `::before` on this root, which is
 * why `overflow-hidden` is not optional: it is what clips the pigment to the
 * die-cut corner. `relative` on the root plus static content above it keeps the
 * wash underneath everything — and a Scryfall card image must never be one of
 * the things it sits under (brief § 0).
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
        'bg-card text-card-foreground border-border rounded-card relative flex flex-col overflow-hidden border',
        interactive &&
          'hover:shadow-[0_2px_0_var(--border),0_8px_20px_rgb(0_0_0/0.14)] transition-[transform,box-shadow] duration-120 hover:-translate-y-0.5 focus-within:-translate-y-0.5',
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
      className={cn('relative flex flex-col gap-1 px-4 pt-3.5', className)}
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
    <div data-slot="card-content" className={cn('relative px-4 py-2.5', className)} {...props} />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return (
    <div
      data-slot="card-footer"
      className={cn(
        'font-data text-muted-foreground relative mt-auto flex items-baseline justify-between gap-2 px-4 pt-1 pb-3 text-xs',
        className,
      )}
      {...props}
    />
  );
}

export { Card, CardHeader, CardTitle, CardDescription, CardContent, CardFooter };
