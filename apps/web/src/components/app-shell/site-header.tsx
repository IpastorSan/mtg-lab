import Image from 'next/image';
import Link from 'next/link';
import { Suspense } from 'react';

import { SearchInput } from '@/components/catalogue/search-input';
import { ThemeSwitcher } from '@/components/app-shell/theme-switcher';
import { Input } from '@/components/ui/input';

/**
 * One bar across the top: where you are, what you are searching, which light.
 *
 * The three sections are a rulebook's running head, not a segmented control —
 * a hairline under the whole row, the current one carrying a 2px `--primary`
 * underline and going to `--foreground` while the others stay muted. That is
 * two signals, so the current section is still obvious with colour removed.
 *
 * There is no theme wash behind this bar. It was built and looked at, and at
 * the 7% the brief suggested a 56px strip of a 1024×576 plate is a smudge you
 * cannot name — for five images nobody would otherwise download. The lands in
 * the corner already say which light you are in, in words. See § 10 of the
 * brief.
 *
 * Decks and Benchmarks are named and dead. They are the other two halves of the
 * app (MTG-41, MTG-31), and naming them is how the catalogue reads as one view
 * of a bigger thing — but a link that goes nowhere is worse than a word that
 * says it is not ready.
 */
const SOON = ['Decks', 'Benchmarks'];

export function SiteHeader() {
  return (
    <header className="bg-background/95 supports-[backdrop-filter]:bg-background/80 sticky top-0 z-40 border-b backdrop-blur">
      {/* Wraps below `md`, where the search box and the five lands cannot share
          a row with the sections. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 md:h-14 md:flex-nowrap md:py-0">
        <Link
          href="/catalogue"
          className="font-display tracking-caps flex items-center gap-2 text-sm"
        >
          <Image src="/art/mark-512.webp" alt="" width={22} height={22} className="mark" />
          mtg-lab
        </Link>

        <nav aria-label="Sections" className="flex items-center gap-4 self-stretch">
          <Link
            href="/catalogue"
            aria-current="page"
            className="font-display tracking-caps text-foreground border-primary flex items-center border-b-2 py-2.5 text-xs"
          >
            Catalogue
          </Link>
          {SOON.map((section) => (
            <span
              key={section}
              aria-disabled="true"
              title="Not built yet"
              className="font-display tracking-caps text-muted-foreground flex cursor-not-allowed items-baseline gap-1.5 border-b-2 border-transparent py-2.5 text-xs"
            >
              {section}
              <span className="font-data text-[10px] opacity-70">soon</span>
            </span>
          ))}
        </nav>

        <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 md:ml-auto md:w-auto md:flex-nowrap">
          {/* `useSearchParams` needs a boundary; the skeleton is the same input. */}
          <Suspense
            fallback={<Input disabled placeholder="Search cards" className="w-full md:w-56" />}
          >
            <SearchInput />
          </Suspense>
          <ThemeSwitcher />
        </div>
      </div>
    </header>
  );
}
