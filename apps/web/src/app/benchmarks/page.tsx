import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';

import { benchmarkHref, dayOf } from '@/components/benchmarks/run-parts';
import { Badge } from '@/components/ui/badge';
import { listRuns } from '@/lib/benchmarks';
import { costText } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

export const metadata: Metadata = {
  title: 'Benchmarks · mtg-lab',
};

const KINDS = { compare: 'Pilot comparison', deck: 'Deck run' } as const;
const TH = 'eyebrow py-1.5 font-normal';

/**
 * Every benchmark run on this machine, newest first: the pilot comparisons and
 * deck runs under `data/benchmarks/`, and the deck builder's last simulation of
 * each deck. A run whose decks were partial says so here, before it is opened.
 */
export default async function BenchmarksPage() {
  await connection();
  const { runs, problems } = listRuns();
  return (
    <main className="mx-auto max-w-5xl space-y-8 px-4 py-8">
      <div className="space-y-1">
        <h1 className="font-display text-2xl">Benchmarks</h1>
        <p className="text-muted-foreground text-sm">
          How often a deck wins, against whom, and which pilot plays it best — every game a click
          away from its replay.
        </p>
      </div>

      {runs.length === 0 ? (
        <p className="text-muted-foreground max-w-prose" data-testid="no-runs">
          No runs on disk yet. Simulate a deck from the deck builder, or write one with{' '}
          <code className="font-data text-xs">
            mtg-engine run-match --out data/benchmarks/&lt;run&gt;
          </code>{' '}
          or <code className="font-data text-xs">pnpm arena compare</code>, and it shows up here.
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-foreground border-b">
                <th className={cn(TH, 'text-left')}>Date</th>
                <th className={cn(TH, 'text-left')}>Run</th>
                <th className={cn(TH, 'text-left')}>Kind</th>
                <th className={cn(TH, 'text-right')}>Games</th>
                <th className={cn(TH, 'text-right')}>Cost</th>
                <th className={cn(TH, 'ps-4 text-left')}>Standing</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {runs.map((run) => (
                <tr
                  key={run.ref.segments.join('/')}
                  data-testid="run-row"
                  data-run={run.ref.segments.join('/')}
                  className="hover:bg-secondary"
                >
                  <td className="font-data py-2.5 pe-3 whitespace-nowrap">
                    {dayOf(run.startedAt)}
                  </td>
                  <td className="py-2.5 pe-3">
                    <Link
                      href={benchmarkHref(run.ref.segments)}
                      className="text-primary text-base underline-offset-4 hover:underline"
                    >
                      {run.title}
                    </Link>
                    <span className="text-muted-foreground block text-xs">
                      {run.detail} · <span className="font-data">{run.ref.name}</span>
                    </span>
                  </td>
                  <td className="py-2.5 pe-3">
                    {run.ref.source === 'simulations' ? 'Simulation' : KINDS[run.kind]}
                  </td>
                  <td className="font-data py-2.5 ps-4 text-right tabular-nums">{run.games}</td>
                  <td className="font-data py-2.5 ps-4 text-right tabular-nums">
                    {costText(run.costUsd)}
                  </td>
                  <td className="py-2.5 ps-4">
                    <span className="flex flex-wrap gap-1.5">
                      {run.smokeTest && <Badge>smoke test · partial decks</Badge>}
                      {run.incomplete !== null && <Badge>{run.incomplete}</Badge>}
                      {!run.smokeTest && run.incomplete === null && <Badge>whole</Badge>}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {problems.length > 0 && (
        <section className="space-y-2">
          <h2 className="typeline eyebrow">
            <span>Could not be read</span>
          </h2>
          <ul className="space-y-1 text-sm">
            {problems.map(({ ref, problem }) => (
              <li key={ref.segments.join('/')}>
                <span className="font-data">{ref.name}</span>:{' '}
                <span className="text-destructive">{problem}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </main>
  );
}
