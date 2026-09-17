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
 */
export function EmptyResults() {
  return (
    <Card
      data-testid="empty-results"
      className="items-center gap-1 border-dashed bg-transparent px-6 py-10 text-center"
    >
      <Image
        src="/art/empty-deck.webp"
        alt=""
        width={416}
        height={416}
        className="plate h-auto w-52"
      />
      <p className="font-display text-lg">Nothing in the pool matches that</p>
      <p className="text-muted-foreground text-sm">Widen a filter, or clear them all.</p>
    </Card>
  );
}
