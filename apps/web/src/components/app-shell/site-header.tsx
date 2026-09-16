import Link from 'next/link';
import { Suspense } from 'react';

import { SearchInput } from '@/components/catalogue/search-input';
import { ThemeSwitcher } from '@/components/app-shell/theme-switcher';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';

/**
 * One bar across the top: where you are, what you are searching, which theme.
 *
 * Decks and Benchmarks are listed but dead. They are the other two halves of
 * the app (MTG-41, MTG-31) and naming them here is how the catalogue reads as
 * one view of a bigger thing rather than as the whole product — but a link that
 * goes nowhere is worse than one that says it is not ready yet.
 */
export function SiteHeader() {
  return (
    <header className="bg-background/95 supports-[backdrop-filter]:bg-background/75 sticky top-0 z-40 border-b backdrop-blur">
      {/* Wraps to two rows below `md`, where the search box and the three
          sections cannot share one. */}
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-2 md:h-14 md:flex-nowrap md:py-0">
        <Link href="/catalogue" className="text-sm font-semibold tracking-tight">
          mtg-lab
        </Link>

        <nav aria-label="Sections" className="flex items-center gap-1">
          <Link
            href="/catalogue"
            className="hover:bg-accent rounded-md px-3 py-1.5 text-sm font-medium"
          >
            Catalogue
          </Link>
          {['Decks', 'Benchmarks'].map((section) => (
            <span
              key={section}
              aria-disabled="true"
              title="Not built yet"
              className="text-muted-foreground/60 flex cursor-not-allowed items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium"
            >
              {section}
              <Badge variant="secondary" className="px-1 text-[10px]">
                soon
              </Badge>
            </span>
          ))}
        </nav>

        <div className="flex w-full items-center gap-2 md:ml-auto md:w-auto">
          {/* `useSearchParams` needs a boundary; the skeleton is the same input. */}
          <Suspense
            fallback={<Input disabled placeholder="Search cards" className="w-full md:w-64" />}
          >
            <SearchInput />
          </Suspense>
          <ThemeSwitcher />
        </div>
      </div>
    </header>
  );
}
