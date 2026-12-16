import Image from 'next/image';
import Link from 'next/link';
import { Suspense } from 'react';

import { SearchInput } from '@/components/catalogue/search-input';
import { SectionNav } from '@/components/app-shell/section-nav';
import { Input } from '@/components/ui/input';

/**
 * The painted top bar: the name, the tab plaques, the card search.
 *
 * It is opaque — the land's bar colour edged in its metal (`.topbar`) — because
 * text sits on it, and nothing may read on the backdrop. The land picker used to
 * live here as five buttons; it is now the gem pill in the lower-right corner
 * (`land-picker.tsx`), which leaves the bar to navigation.
 */
export function SiteHeader() {
  return (
    <header className="topbar sticky top-0 z-40">
      {/* Wraps below `md`, where the search box cannot share a row with the tabs. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 md:h-14 md:flex-nowrap md:py-0">
        <Link
          href="/catalogue"
          className="font-display flex items-center gap-2 text-lg tracking-wide"
        >
          <Image src="/art/mark.webp" alt="" width={22} height={22} className="mark" />
          mtg-lab
        </Link>

        <SectionNav />

        <div className="flex w-full items-center md:ml-auto md:w-auto">
          {/* `useSearchParams` needs a boundary; the skeleton is the same input. */}
          <Suspense
            fallback={<Input disabled placeholder="Search cards" className="w-full md:w-56" />}
          >
            <SearchInput />
          </Suspense>
        </div>
      </div>
    </header>
  );
}
