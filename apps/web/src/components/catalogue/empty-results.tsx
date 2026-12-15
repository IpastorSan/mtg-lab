import Image from 'next/image';

import { Card } from '@/components/ui/card';

/**
 * What the grid shows when a filter matches nothing.
 *
 * An empty screen is an invitation to act, so it says what to do next rather
 * than apologising, and it never says "Oops!". The chest is a `plate`, which is
 * the class that dissolves generated art into the page's paper instead of
 * pasting a rectangle onto it.
 *
 * It is a `Card` because it is card-shaped and the die-cut corner belongs to the
 * component that owns that decision — but a dashed one with no fill, because an
 * empty result is the outline of a card rather than a card.
 *
 * A search that could not run gets the same plate with `failed`: what broke and
 * what to do about it, announced as an alert, and no apology either.
 */
export function EmptyResults({
  title = 'Nothing in the pool matches that',
  hint = 'Widen a filter, or clear them all.',
  detail,
  failed = false,
}: {
  title?: string;
  hint?: string;
  /** A line of data under the hint — an error message, verbatim. */
  detail?: string;
  failed?: boolean;
}) {
  return (
    <Card
      data-testid={failed ? 'search-error' : 'empty-results'}
      role={failed ? 'alert' : undefined}
      className="items-center gap-1 border-dashed bg-transparent px-6 py-10 text-center"
    >
      <Image
        src="/art/empty-deck.webp"
        alt=""
        width={416}
        height={416}
        className="plate h-auto w-52"
      />
      <p className="font-display text-lg">{title}</p>
      <p className="text-muted-foreground text-sm">{hint}</p>
      {detail !== undefined && (
        <p className="text-destructive font-data max-w-prose text-xs break-words">{detail}</p>
      )}
    </Card>
  );
}
