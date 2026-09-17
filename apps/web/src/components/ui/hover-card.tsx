'use client';

import * as React from 'react';
import { cn } from 'cn';
import { HoverCard as HoverCardPrimitive } from 'radix-ui';

/**
 * A popover, so it is opaque, so it re-applies the paper grain (`papered`) the
 * way the Sheet and the Select list do. A `--border` hairline instead of the
 * generated ring and shadow: this page has one shadow, and it belongs to a card
 * tile being lifted, not to a tooltip.
 *
 * Radix's open/close delays, portal and side flipping are as generated.
 *
 * One rule for the trigger, which holds for every `asChild` in this directory:
 * the element you hand it must be composed in a client component. A Slot takes
 * exactly one real element, and a child that came through the RSC payload may
 * arrive deferred instead — see `catalogue/card-tile-link.tsx`, which is that
 * bug and its fix.
 */
function HoverCard({ ...props }: React.ComponentProps<typeof HoverCardPrimitive.Root>) {
  return <HoverCardPrimitive.Root data-slot="hover-card" {...props} />;
}

function HoverCardTrigger({ ...props }: React.ComponentProps<typeof HoverCardPrimitive.Trigger>) {
  return <HoverCardPrimitive.Trigger data-slot="hover-card-trigger" {...props} />;
}

function HoverCardContent({
  className,
  align = 'center',
  sideOffset = 6,
  ...props
}: React.ComponentProps<typeof HoverCardPrimitive.Content>) {
  return (
    <HoverCardPrimitive.Portal data-slot="hover-card-portal">
      <HoverCardPrimitive.Content
        data-slot="hover-card-content"
        align={align}
        sideOffset={sideOffset}
        className={cn(
          'bg-popover text-popover-foreground border-border papered data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 z-50 w-64 origin-(--radix-hover-card-content-transform-origin) rounded-sm border p-2.5 text-sm duration-100',
          className,
        )}
        {...props}
      />
    </HoverCardPrimitive.Portal>
  );
}

export { HoverCard, HoverCardTrigger, HoverCardContent };
