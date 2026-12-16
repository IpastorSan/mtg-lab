import Image from 'next/image';

/**
 * The disclaimer, on every page, because the Fan Content Policy asks for it.
 *
 * Wizards permit a fan project that uses their artwork and forbid using their
 * marks or selling the result; the price of that permission is saying plainly
 * whose the cards are. The second sentence is ours to say: the observatories,
 * gems and frames around the cards are generated, and are not Magic art.
 *
 * It sits on the bar colour like the top bar does, so it reads at 4.5:1 rather
 * than over the backdrop, and leaves room at the bottom for the land picker on
 * narrow screens, where the pill would otherwise cover its last line.
 */
export function SiteFooter() {
  return (
    <footer className="colophon mt-6 px-4 pt-5 pb-20 text-xs md:pb-5">
      <div className="flex items-start gap-3">
        <Image
          src="/art/mark.webp"
          alt=""
          width={28}
          height={28}
          className="mark mt-0.5 shrink-0"
        />
        <p className="max-w-prose leading-body">
          Unofficial fan project. Not produced or endorsed by Wizards of the Coast. Card images and
          card text are © Wizards of the Coast; card data via Scryfall. UI art is AI-generated and
          is not Magic art.
        </p>
      </div>
    </footer>
  );
}
