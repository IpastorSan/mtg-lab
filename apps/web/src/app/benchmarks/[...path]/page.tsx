import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';

import { CompareRunView } from '@/components/benchmarks/compare-run-view';
import { DeckRunView } from '@/components/benchmarks/deck-run-view';
import { MatchupView } from '@/components/benchmarks/matchup-view';
import { readBenchmark } from '@/lib/benchmarks';

export const metadata: Metadata = {
  title: 'Benchmark · mtg-lab',
};

/**
 * One run — a pilot comparison or a deck against its opponents — or one
 * matchup of it with its games. What the path names is the reader's call.
 */
export default async function BenchmarkPage({ params }: PageProps<'/benchmarks/[...path]'>) {
  // Runs are files that change under a running server: read them per request.
  await connection();
  const { path } = await params;
  const found = readBenchmark(path);
  if (found === null) notFound();
  if (typeof found === 'string') {
    return (
      <main className="mx-auto max-w-3xl space-y-3 px-4 py-8">
        <h1 className="text-2xl">This run’s summary cannot be read</h1>
        <p className="text-muted-foreground">{found}</p>
        <Link href="/benchmarks" className="text-primary text-sm hover:underline">
          Back to the benchmarks
        </Link>
      </main>
    );
  }
  if (found.kind === 'matchup') return <MatchupView page={found} />;
  return found.kind === 'compare' ? <CompareRunView run={found} /> : <DeckRunView run={found} />;
}
