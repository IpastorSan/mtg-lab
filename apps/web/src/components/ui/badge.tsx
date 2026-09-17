import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Slot } from 'radix-ui';

/**
 * A badge states a fact about a card; it never asks to be clicked.
 *
 * Outline is the default, because a wall of filled pills would read as a second
 * set of filters sitting next to the real ones. Filled is reserved for colour
 * identity, where the fill *is* the meaning — and a pigment is a non-text UI
 * component, so it carries a `--border` hairline to clear 3:1 (WCAG 1.4.11)
 * whatever light the page is being read under.
 *
 * Plex Mono, because everything in here is a count, a code or a rarity: a
 * badge is a ledger entry, not a label.
 */
const badgeVariants = cva(
  'group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-sm border border-transparent px-1.5 font-data text-xs whitespace-nowrap [&>svg]:pointer-events-none [&>svg]:size-3!',
  {
    variants: {
      /* `link` and `ghost` are gone from the generated set: a badge that never
         asks to be clicked has no business looking like either. */
      variant: {
        outline: 'border-border text-muted-foreground',
        secondary: 'border-border/60 bg-secondary text-secondary-foreground',
        destructive: 'border-destructive/50 text-destructive',
        /* The pigment fill. `--pigment` and `--pigment-ink` come from the call
           site, which is the only place that knows which colour this is. */
        identity: 'border-border text-(--pigment-ink) bg-(--pigment)',
      },
    },
    defaultVariants: {
      variant: 'outline',
    },
  },
);

function Badge({
  className,
  variant = 'outline',
  asChild = false,
  ...props
}: React.ComponentProps<'span'> & VariantProps<typeof badgeVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : 'span';

  return (
    <Comp
      data-slot="badge"
      data-variant={variant}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Badge, badgeVariants };
