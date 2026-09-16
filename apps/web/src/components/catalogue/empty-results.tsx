import Image from 'next/image';

/**
 * What the grid shows when a filter matches nothing.
 *
 * An empty screen is an invitation to act, so it says what to do next rather
 * than apologising, and it never says "Oops!". The chest is a `plate`, which is
 * the class that dissolves generated art into the page's paper instead of
 * pasting a rectangle onto it.
 */
export function EmptyResults() {
  return (
    <div
      data-testid="empty-results"
      className="border-border rounded-card flex flex-col items-center gap-1 border border-dashed px-6 py-10 text-center"
    >
      <Image
        src="/art/empty-deck.webp"
        alt=""
        width={800}
        height={800}
        className="plate h-auto w-52"
      />
      <p className="font-display text-lg">Nothing in the pool matches that</p>
      <p className="text-muted-foreground text-sm">Widen a filter, or clear them all.</p>
    </div>
  );
}
