import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';

import { resultText } from '@/components/replay/game-heading';
import { buttonVariants } from '@/components/ui/button';
import { costText, total } from '@/lib/replay/describe';
import { listReplays, type ReplayGroup } from '@/lib/replays';

export const metadata: Metadata = {
  title: 'Replays · mtg-lab',
};

/**
 * Every game on this machine: the deck builder's last simulation of each deck,
 * and every benchmark run. One table per directory, because a directory is one
 * match — the same two decks, the same pilots, game after game.
 */
export default async function ReplaysPage() {
  // The games are files that change under a running server, so read them per
  // request rather than once at build time.
  await connection();
  const groups = listReplays();
  return (
    <main className="mx-auto max-w-5xl space-y-10 px-4 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl">Replays</h1>
          <p className="text-muted-foreground text-sm">
            Step through a game decision by decision: both tables, the stack, and what each pilot
            was asked.
          </p>
        </div>
        <Link href="/replays/open" className={buttonVariants({ variant: 'outline' })}>
          Open a game file
        </Link>
      </div>

      {groups.length === 0 ? (
        <p className="text-muted-foreground max-w-prose" data-testid="no-replays">
          No games on disk yet. Simulate a deck from the deck builder, or write a benchmark with{' '}
          <code className="font-data text-xs">
            mtg-engine run-match --out data/benchmarks/&lt;run&gt;
          </code>
          , and its games show up here.
        </p>
      ) : (
        groups.map((group) => (
          <GroupTable key={`${group.source}/${group.directory}`} group={group} />
        ))
      )}
    </main>
  );
}

function GroupTable({ group }: { group: ReplayGroup }) {
  return (
    <section className="space-y-3" data-testid="replay-group">
      <h2 className="typeline eyebrow">
        <span>
          {group.label}
          {group.directory !== '' && (
            <span className="text-foreground font-data ms-2 normal-case">{group.directory}</span>
          )}
        </span>
        <span className="font-data order-last">{group.games.length}</span>
      </h2>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-foreground border-b">
              <th className="eyebrow py-1.5 text-left font-normal">Game</th>
              <th className="eyebrow py-1.5 text-left font-normal">Decks</th>
              <th className="eyebrow py-1.5 text-left font-normal">Result</th>
              <th className="eyebrow py-1.5 text-right font-normal">Life</th>
              <th className="eyebrow py-1.5 text-right font-normal">Turns</th>
              <th className="eyebrow py-1.5 ps-4 text-left font-normal">Pilots</th>
              <th className="eyebrow py-1.5 text-right font-normal">Cost</th>
            </tr>
          </thead>
          <tbody className="divide-border divide-y">
            {group.games.map(({ path, game, summary, problem }) => (
              <tr key={path} data-testid="replay-row" data-path={path}>
                <td className="font-data py-2 pe-3">
                  {summary === null ? (
                    <span>{game}</span>
                  ) : (
                    <Link
                      href={`/replays/${path}`}
                      className="text-primary underline-offset-4 hover:underline"
                    >
                      Game {game}
                    </Link>
                  )}
                </td>
                {summary === null ? (
                  <td colSpan={6} className="text-destructive py-2">
                    {problem}
                  </td>
                ) : (
                  <>
                    <td className="py-2 pe-3 text-base">{summary.decks.join(' vs ')}</td>
                    <td className="py-2 pe-3">{resultText(summary)}</td>
                    <td className="font-data py-2 text-right">
                      {summary.finalLife.map(total).join(' · ')}
                    </td>
                    <td className="font-data py-2 text-right">{summary.turns}</td>
                    <td className="text-muted-foreground py-2 ps-4">
                      {summary.pilots.join(' vs ')}
                    </td>
                    <td className="font-data py-2 text-right">{costText(summary.costUsd)}</td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
