'use client';

import Link from 'next/link';
import { useSyncExternalStore } from 'react';

import { newSince, resolveVisit, VISIT_KEY, type NewsItem, type Visit } from '@/lib/camp/news';
import { readStored, writeStored } from '@/lib/storage';

/** At most this many lines; the rest are counted. */
const SHOWN = 8;

const KIND_LABELS: Readonly<Record<NewsItem['kind'], string>> = {
  run: 'Run',
  deck: 'Deck',
  review: 'Review',
};

/**
 * This page load's visit, resolved once: read what the browser kept, work out
 * the cutoff (`resolveVisit`), and write the visit back. Held for the life of
 * the page so every render — and a navigation back to Camp — agrees on it.
 */
let resolved: Visit | null = null;

function visitAt(now: number): Visit {
  if (resolved === null) {
    resolved = resolveVisit(readStored(VISIT_KEY), now);
    writeStored(VISIT_KEY, JSON.stringify(resolved));
  }
  return resolved;
}

function noSubscription(): () => void {
  return () => undefined;
}

function when(at: number): string {
  return new Date(at).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
}

function NewsList({ items }: { items: readonly NewsItem[] }) {
  return (
    <ul className="space-y-2">
      {items.slice(0, SHOWN).map((item) => (
        <li
          key={item.key}
          data-testid="news-item"
          data-kind={item.kind}
          className="frame-card flex items-baseline gap-3 rounded-md border border-border px-3 py-2"
        >
          <span className="eyebrow w-14 shrink-0">{KIND_LABELS[item.kind]}</span>
          <span className="min-w-0 flex-1">
            <Link
              href={item.href}
              className="hover:text-primary block truncate underline-offset-4 hover:underline"
            >
              {item.title}
            </Link>
            <span className="text-muted-foreground block text-xs">{item.detail}</span>
          </span>
          <time
            dateTime={new Date(item.at).toISOString()}
            className="font-data text-muted-foreground shrink-0 text-xs tabular-nums"
          >
            {when(item.at)}
          </time>
        </li>
      ))}
      {items.length > SHOWN && (
        <li className="text-muted-foreground text-sm">and {items.length - SHOWN} more.</li>
      )}
    </ul>
  );
}

/**
 * "New since last visit": the runs, built decks and reviewed games written
 * after this browser's previous visit (`lib/camp/news.ts` has the rule). The
 * visit lives in `localStorage`, so the server draws a placeholder and the
 * browser fills it in.
 */
export function CampNews({ items, now }: { items: readonly NewsItem[]; now: number }) {
  const visit = useSyncExternalStore(
    noSubscription,
    () => visitAt(now),
    () => null,
  );

  if (visit === null) {
    return <p className="text-muted-foreground text-sm">Reading your last visit…</p>;
  }
  if (visit.since === null) {
    const newest = items.slice(0, 5);
    return (
      <div className="space-y-3" data-testid="news-welcome">
        <p>
          Welcome to camp. From your next visit, this lists every run, built deck and reviewed game
          that appeared while you were away.
        </p>
        {newest.length > 0 && (
          <>
            <p className="eyebrow">Latest on disk</p>
            <NewsList items={newest} />
          </>
        )}
      </div>
    );
  }
  const fresh = newSince(items, visit.since);
  return (
    <div className="space-y-3" data-testid="news" data-since={visit.since}>
      <p className="text-muted-foreground text-xs">Since {when(visit.since)}</p>
      {fresh.length === 0 ? (
        <p className="text-muted-foreground text-sm" data-testid="news-empty">
          Nothing new since your last visit.
        </p>
      ) : (
        <NewsList items={fresh} />
      )}
    </div>
  );
}
