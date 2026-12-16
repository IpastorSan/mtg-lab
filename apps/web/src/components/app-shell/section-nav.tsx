'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

import { cn } from '@/lib/utils';

const SECTIONS = [
  { href: '/catalogue', label: 'Catalogue' },
  { href: '/decks', label: 'Decks' },
  { href: '/replays', label: 'Replays' },
] as const;

/**
 * The app's sections, as a rulebook's running head: the current one carries a
 * 2px `--primary` underline and goes to `--foreground`, the others stay muted —
 * two signals, so the current section survives with colour removed.
 *
 * Benchmarks is named and dead until MTG-31: naming it is how the catalogue
 * reads as one view of a bigger thing, and a link that goes nowhere is worse
 * than a word that says it is not ready.
 */
export function SectionNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Sections" className="flex items-center gap-4 self-stretch">
      {SECTIONS.map(({ href, label }) => {
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? 'page' : undefined}
            className={cn(
              'eyebrow flex items-center border-b-2 py-2.5 transition-colors',
              current
                ? 'text-foreground border-primary'
                : 'hover:text-foreground border-transparent hover:border-border',
            )}
          >
            {label}
          </Link>
        );
      })}
      <span
        aria-disabled="true"
        title="Not built yet"
        className="eyebrow flex cursor-not-allowed items-baseline gap-1.5 border-b-2 border-transparent py-2.5"
      >
        Benchmarks
        <span className="font-data text-[10px] opacity-70">soon</span>
      </span>
    </nav>
  );
}
