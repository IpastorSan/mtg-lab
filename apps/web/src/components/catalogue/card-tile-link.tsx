'use client';

import Link from 'next/link';

import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';

/**
 * The link a tile is, and the hover card it opens.
 *
 * They are composed *here*, on the client, and not in the server component that
 * fills them: `HoverCardTrigger asChild` is a Radix `Slot`, and a Slot insists
 * on a single real React element. Written in a server component, that element
 * reaches the Slot through the RSC payload, which Next's dev renderer is free to
 * send as a deferred reference — and then the Slot throws "Primitive.a failed to
 * slot onto its children" and the route 500s. It depends on where the payload is
 * chunked, so it flips on a one-character edit anywhere on the page and never
 * shows up in a production build. An element this module made cannot be
 * deferred, which ends it. The rule, for the next Slot: never hand one a child
 * composed in a server component.
 *
 * The tile's contents stay on the server and arrive as `children` and `preview`.
 * A deferred child is only a problem for a Slot, and neither `Link` nor
 * `HoverCardContent` is one; forty-eight hover cards already hydrate on this
 * page, so this wraps them rather than adding to them.
 */
export function CardTileLink({
  href,
  name,
  wash,
  preview,
  children,
}: {
  href: string;
  name: string;
  wash: Record<string, string>;
  preview: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <HoverCard openDelay={260} closeDelay={80}>
      <HoverCardTrigger asChild>
        <Link
          href={href}
          scroll={false}
          style={wash}
          data-testid="card-tile"
          data-card-name={name}
          className="block h-full rounded-card"
        >
          {children}
        </Link>
      </HoverCardTrigger>

      {/* The printed card, once, on demand: hotlinked from Scryfall at full
          fidelity, never cropped and never touched by the theme. */}
      <HoverCardContent side="right" align="start" className="w-64 p-1.5">
        {preview}
      </HoverCardContent>
    </HoverCard>
  );
}
