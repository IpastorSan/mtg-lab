'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';

const SECTIONS = [
  { href: '/camp', label: 'Camp' },
  { href: '/catalogue', label: 'Catalogue' },
  { href: '/decks', label: 'Decks' },
  { href: '/chat', label: 'Chat' },
  { href: '/benchmarks', label: 'Arena' },
  { href: '/replays', label: 'Replays' },
] as const;

/**
 * The app's sections, as tab plaques hanging from the top bar. The current one
 * glows and carries a set stone under it (`.plaque` in `app/codex.css`) — two
 * signals, so the current section survives with colour removed.
 *
 * The benchmarks are the Arena, the game's name for the place pilots are
 * measured; the route stays `/benchmarks` so every link and run path keeps
 * working. It sits before Replays because that is the way a reader goes: from
 * how a deck did to the game that shows why. Camp, the home page, comes first.
 */
export function SectionNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Sections" className="flex flex-wrap items-center gap-1.5">
      {SECTIONS.map(({ href, label }) => {
        const current = pathname === href || pathname.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? 'page' : undefined}
            className="plaque"
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
