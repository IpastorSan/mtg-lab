'use client';

import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from 'cn';
import { Toggle as TogglePrimitive } from 'radix-ui';

/**
 * shadcn's Toggle, and the place the signature element does its work at chip
 * scale.
 *
 * The `identity` variant is the colour filter: a pill on a hairline, an 18px
 * chip of pigment torn along the paper grain, and the colour's **name** beside
 * it. Pressed, the pill fills with `--pigment` and the label inverts to
 * `--pigment-ink` — which is what makes the state legible with colour removed,
 * since the text/ground relationship flips rather than merely shifting hue. The
 * `--border` outline survives the fill so the pigment keeps its 3:1 against the
 * page (WCAG 1.4.11).
 *
 * `aria-pressed` is Radix's, on the real button, and nothing here touches it.
 */
const toggleVariants = cva(
  "group/toggle inline-flex items-center justify-center gap-1.5 rounded-sm font-display text-sm tracking-caps whitespace-nowrap transition-[background-color,border-color,color] duration-120 disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default:
          'border border-transparent bg-transparent text-muted-foreground hover:bg-secondary hover:text-foreground aria-pressed:border-border aria-pressed:bg-secondary aria-pressed:text-foreground data-[state=on]:border-border data-[state=on]:bg-secondary data-[state=on]:text-foreground',
        outline:
          'border border-border bg-transparent text-foreground hover:bg-secondary aria-pressed:bg-secondary data-[state=on]:bg-secondary',
        identity:
          'rounded-full border border-border bg-transparent text-foreground hover:bg-secondary data-[state=on]:bg-(--pigment) data-[state=on]:text-(--pigment-ink) data-[state=on]:outline data-[state=on]:outline-border data-[state=on]:-outline-offset-1',
      },
      size: {
        default: 'h-8 min-w-8 px-2.5',
        sm: "h-7 min-w-7 px-2.5 text-xs [&_svg:not([class*='size-'])]:size-3.5",
        lg: 'h-9 min-w-9 px-3',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
);

function Toggle({
  className,
  variant = 'default',
  size = 'default',
  ...props
}: React.ComponentProps<typeof TogglePrimitive.Root> & VariantProps<typeof toggleVariants>) {
  return (
    <TogglePrimitive.Root
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Toggle, toggleVariants };
