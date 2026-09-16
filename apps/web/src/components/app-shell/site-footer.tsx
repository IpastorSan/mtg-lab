import Image from 'next/image';

/**
 * The disclaimer, on every page, because the Fan Content Policy asks for it.
 *
 * Wizards permit a fan project that uses their artwork and forbid using their
 * marks or selling the result; the price of that permission is saying plainly
 * whose the cards are. It sits under a hairline in the small-caps register, the
 * same one the column heads use, so it reads as a colophon rather than as
 * boilerplate someone was made to paste in.
 */
export function SiteFooter() {
  return (
    <footer className="text-muted-foreground mt-10 border-t px-4 py-5 text-xs">
      <div className="flex items-start gap-3">
        <Image
          src="/art/mark-512.webp"
          alt=""
          width={28}
          height={28}
          className="mt-0.5 shrink-0 opacity-70"
        />
        <p className="max-w-prose leading-body">
          Unofficial fan project. Not produced or endorsed by Wizards of the Coast. Card images and
          card text are © Wizards of the Coast; card data via Scryfall.
        </p>
      </div>
    </footer>
  );
}
