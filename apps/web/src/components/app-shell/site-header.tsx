import Image from 'next/image';
import Link from 'next/link';
import { Suspense } from 'react';

import { SearchInput } from '@/components/catalogue/search-input';
import { SectionNav } from '@/components/app-shell/section-nav';
import { ThemeSwitcher } from '@/components/app-shell/theme-switcher';
import { Input } from '@/components/ui/input';

/**
 * One bar across the top: where you are, what you are searching, which light.
 *
 * The sections are a rulebook's running head, not a segmented control
 * (`section-nav.tsx`, which needs the pathname and so runs on the client).
 *
 * There is no theme wash behind this bar. It was built and looked at, and at
 * the 7% the brief suggested a 56px strip of a 1024×576 plate is a smudge you
 * cannot name — for five images nobody would otherwise download. The lands in
 * the corner already say which light you are in, in words. See § 10 of the
 * brief.
 */
export function SiteHeader() {
  return (
    <header className="bg-background/95 supports-[backdrop-filter]:bg-background/80 sticky top-0 z-40 border-b backdrop-blur">
      {/* Wraps below `md`, where the search box and the five lands cannot share
          a row with the sections. */}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2 md:h-14 md:flex-nowrap md:py-0">
        <Link href="/catalogue" className="eyebrow text-foreground flex items-center gap-2 text-sm">
          <Image src="/art/mark.webp" alt="" width={22} height={22} className="mark" />
          mtg-lab
        </Link>

        <SectionNav />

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
