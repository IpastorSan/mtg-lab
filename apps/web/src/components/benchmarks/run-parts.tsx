import Link from 'next/link';
import type { ReactNode } from 'react';

import type { Matchup } from '@/lib/benchmarks/read';
import { percent, winRate } from '@/lib/benchmarks/report';
import { costText } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

import { RecordCell } from './record-bar';

/** A run's day, as the page says it: `16 Dec 2026`. */
export function dayOf(iso: string | null): string {
  if (iso === null) return 'undated';
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleDateString('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        timeZone: 'UTC',
      });
}

/** `/benchmarks/<segments>`. */
export function benchmarkHref(segments: readonly string[]): string {
  return `/benchmarks/${segments.join('/')}`;
}

/** The page head every benchmark view shares: where it is, what it is, its facts in a line. */
export function RunHeader({
  back,
  eyebrow,
  title,
  facts,
}: {
  back: { href: string; label: string };
  eyebrow: string;
  title: string;
  facts: readonly ReactNode[];
}) {
  return (
    <header className="space-y-2">
      <nav className="text-sm">
        <Link href={back.href} className="text-muted-foreground hover:text-foreground">
          ‹ {back.label}
        </Link>
      </nav>
      <p className="eyebrow">{eyebrow}</p>
      <h1 className="text-2xl">{title}</h1>
      <p className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {facts.map((fact, index) => (
          <span key={index}>{fact}</span>
        ))}
      </p>
    </header>
  );
}

/** A number in the data face, inside a sentence. */
export function Num({ children }: { children: ReactNode }) {
  return <span className="font-data text-foreground">{children}</span>;
}

/**
 * What a reader must know before trusting the numbers below it. A marginal
 * note on a hairline, as a rulebook prints its errata — not an alert box.
 */
export function RunNote({
  title,
  testId,
  children,
}: {
  title: string;
  testId: string;
  children: ReactNode;
}) {
  return (
    <aside
      data-testid={testId}
      className="border-foreground max-w-3xl space-y-1 border-s-2 ps-4 text-sm"
    >
      <p className="font-display text-base">{title}</p>
      <div className="text-muted-foreground">{children}</div>
    </aside>
  );
}

/** The text in the gap of a section's type-line rule. */
export function SectionHead({ title, meta }: { title: string; meta?: ReactNode }) {
  return (
    <h2 className="typeline eyebrow">
      <span>{title}</span>
      {meta !== undefined && <span className="font-data order-last">{meta}</span>}
    </h2>
  );
}

const TH = 'eyebrow py-1.5 font-normal';

/**
 * Matchups as rows: who, the record as a bar with its counts, the rate, the
 * turns, and what the decks played without. A comparison names both decks;
 * a deck run names only the opponent, since the deck is the page's subject.
 */
export function MatchupTable({
  matchups,
  showDeck,
}: {
  matchups: readonly Matchup[];
  showDeck: boolean;
}) {
  const turnLimit = matchups.some((it) => it.turnLimitDraws !== null);
  const dropped = matchups.some((it) => it.dropped !== null);
  const cost = matchups.some((it) => it.costUsd > 0);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-foreground border-b">
            {showDeck && <th className={cn(TH, 'text-left')}>Deck</th>}
            <th className={cn(TH, 'text-left')}>Opponent</th>
            <th className={cn(TH, 'text-right')}>Games</th>
            <th className={cn(TH, 'ps-4 text-left')}>Won · drawn · lost</th>
            <th className={cn(TH, 'text-right')}>Win rate</th>
            <th className={cn(TH, 'text-right')}>Mean turns</th>
            {turnLimit && <th className={cn(TH, 'text-right')}>Turn-limit draws</th>}
            {dropped && (
              <th className={cn(TH, 'text-right')}>{showDeck ? 'Dropped' : 'Opponent dropped'}</th>
            )}
            {cost && <th className={cn(TH, 'text-right')}>Cost</th>}
            <th className={cn(TH, 'text-right')}>
              <span className="sr-only">Games</span>
            </th>
          </tr>
        </thead>
        <tbody className="divide-border divide-y">
          {matchups.map((it) => (
            <tr
              key={it.segments.join('/')}
              data-testid="matchup-row"
              className="hover:bg-secondary"
            >
              {showDeck && <td className="py-2 pe-3">{it.deck}</td>}
              <td className="py-2 pe-3">{it.opponent}</td>
              <td className="font-data py-2 text-right tabular-nums">{it.games}</td>
              <td className="py-2 ps-4 pe-3">
                <RecordCell tally={it} />
              </td>
              <td className="font-data py-2 text-right tabular-nums">{percent(winRate(it))}</td>
              <td className="font-data py-2 text-right tabular-nums">{it.meanTurns.toFixed(1)}</td>
              {turnLimit && (
                <td className="font-data py-2 text-right tabular-nums">
                  {it.turnLimitDraws ?? '—'}
                </td>
              )}
              {dropped && (
                <td className="font-data py-2 text-right tabular-nums">
                  {it.dropped === null
                    ? '—'
                    : showDeck
                      ? `${String(it.dropped.deck)} · ${String(it.dropped.opponent)}`
                      : it.dropped.opponent}
                </td>
              )}
              {cost && (
                <td className="font-data py-2 text-right tabular-nums">{costText(it.costUsd)}</td>
              )}
              <td className="py-2 ps-3 text-right whitespace-nowrap">
                <Link
                  href={benchmarkHref(it.segments)}
                  data-testid="matchup-link"
                  className="text-primary underline-offset-4 hover:underline"
                >
                  Games ›
                </Link>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
