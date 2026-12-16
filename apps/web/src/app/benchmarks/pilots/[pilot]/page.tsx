import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { connection } from 'next/server';

import {
  ArenaPanel,
  CharacterSheet,
  count,
  pilotHref,
  rosterScale,
} from '@/components/arena/parts';
import { RecordCell } from '@/components/benchmarks/record-bar';
import { benchmarkHref, dayOf, TD, TH } from '@/components/benchmarks/run-parts';
import { readArena } from '@/lib/benchmarks';
import { pilotSheets, type Duel } from '@/lib/arena/pilots';
import { startedAtOf, type Run } from '@/lib/benchmarks/read';
import { percent, record, slug, sumTallies, winRate } from '@/lib/benchmarks/report';
import { cn } from '@/lib/utils';

export const metadata: Metadata = {
  title: 'Pilot · Arena · mtg-lab',
};

/** Duels grouped by opponent, in the order the opponents are first met. */
function byOpponent(duels: readonly Duel[]): { opponent: string; duels: Duel[] }[] {
  const groups = new Map<string, Duel[]>();
  for (const duel of duels) {
    const list = groups.get(duel.opponent);
    if (list === undefined) groups.set(duel.opponent, [duel]);
    else list.push(duel);
  }
  return [...groups].map(([opponent, list]) => ({ opponent, duels: list }));
}

function runLine(run: Run, pilot: string): { title: string; detail: string; games: number } {
  if (run.kind === 'compare') {
    const others = run.report.pilots.filter((it) => it !== pilot);
    return {
      title: `against ${others.join(', ')}`,
      detail: `Pilot comparison, ${String(run.report.decks.length)} decks`,
      games: run.report.pilotResults.find((it) => it.pilot === pilot)?.games ?? 0,
    };
  }
  return {
    title: run.deck,
    detail: `Deck run, ${run.pilot} against ${run.opponentPilot}, ${String(run.matchups.length)} opponents`,
    games: run.total.games,
  };
}

/**
 * One pilot's page: its character sheet, its record against every other pilot
 * (each line traced to the file it came from), and every run it played in.
 */
export default async function PilotPage({ params }: PageProps<'/benchmarks/pilots/[pilot]'>) {
  await connection();
  const { pilot } = await params;
  const sheets = pilotSheets(readArena());
  const sheet = sheets.find((it) => it.slug === pilot);
  if (sheet === undefined) notFound();
  const names = new Map(sheets.map((it) => [it.id, it]));

  return (
    <main data-shell="open" className="mx-auto max-w-5xl space-y-8 px-1 py-2 md:px-0">
      <ArenaPanel title="Character" weight="hero" data-testid="pilot-page">
        <nav className="mb-3 text-sm">
          <Link href="/benchmarks" className="text-muted-foreground hover:text-foreground">
            ‹ Arena
          </Link>
        </nav>
        <CharacterSheet
          sheet={sheet}
          scale={rosterScale(sheets)}
          heading="h1"
          portraitSize="9rem"
          linked={false}
        />
        <p className="text-muted-foreground mt-3 text-sm">
          {sheet.rank === null ? (
            'Unrated: it has not played another pilot.'
          ) : (
            <>
              Rank <span className="font-data">{sheet.rank}</span> of{' '}
              <span className="font-data">{sheets.filter((it) => it.rank !== null).length}</span> ·
              won-lost-drawn <span className="font-data">{record(sheet.record)}</span> over{' '}
              <span className="font-data">{count(sheet.record.games)}</span> games against other
              pilots
            </>
          )}
          {sheet.blundersPer100 !== null && (
            <>
              {' '}
              · blunders over <span className="font-data">
                {count(sheet.blundersPer100.over)}
              </span>{' '}
              reviewed decisions
            </>
          )}
        </p>
      </ArenaPanel>

      <ArenaPanel title="Duels" data-testid="pilot-duels-record">
        {sheet.duels.length === 0 ? (
          <p className="text-muted-foreground text-sm">No game against another pilot yet.</p>
        ) : (
          <div className="space-y-6">
            {byOpponent(sheet.duels).map(({ opponent, duels }) => {
              const total = sumTallies(duels);
              const other = names.get(opponent);
              return (
                <section
                  key={opponent}
                  id={`vs-${slug(opponent)}`}
                  data-testid="duel"
                  data-opponent={opponent}
                  className="scroll-mt-24 space-y-2"
                >
                  <h2 className="font-display flex flex-wrap items-baseline justify-between gap-x-4 text-lg">
                    <span>
                      against{' '}
                      {other === undefined ? (
                        opponent
                      ) : (
                        <Link
                          href={pilotHref(other.slug)}
                          className="text-primary underline-offset-4 hover:underline"
                        >
                          {other.character.title}
                        </Link>
                      )}
                    </span>
                    <span className="font-data text-base tabular-nums">
                      {percent(winRate(total))} · {record(total)}
                    </span>
                  </h2>
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="border-foreground border-b">
                          <th className={cn(TH, 'text-left')}>From</th>
                          <th className={cn(TH, 'text-right')}>Games</th>
                          <th className={cn(TH, 'ps-4 text-left')}>Won · drawn · lost</th>
                          <th className={cn(TH, 'text-right')}>Win rate</th>
                        </tr>
                      </thead>
                      <tbody className="divide-border divide-y">
                        {duels.map((duel) => (
                          <tr key={duel.source.file} data-testid="duel-source">
                            <td className="py-2 pe-3">
                              {duel.source.segments === null ? (
                                <span className="font-data">{duel.source.file}</span>
                              ) : (
                                <Link
                                  href={benchmarkHref(duel.source.segments)}
                                  className="font-data text-primary underline-offset-4 hover:underline"
                                >
                                  {duel.source.file}
                                </Link>
                              )}
                            </td>
                            <td className={TD}>{count(duel.games)}</td>
                            <td className="py-2 ps-4 pe-3">
                              <RecordCell tally={duel} />
                            </td>
                            <td className={TD}>{percent(winRate(duel))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              );
            })}
          </div>
        )}
      </ArenaPanel>

      <ArenaPanel title="Runs" data-testid="pilot-runs">
        <ul className="divide-border divide-y text-sm">
          {sheet.runs.map((run) => {
            const line = runLine(run, sheet.id);
            return (
              <li
                key={run.ref.segments.join('/')}
                data-testid="pilot-run"
                data-run={run.ref.segments.join('/')}
                className="flex flex-wrap items-baseline justify-between gap-x-4 py-2"
              >
                <span>
                  <Link
                    href={benchmarkHref(run.ref.segments)}
                    className="text-primary underline-offset-4 hover:underline"
                  >
                    {line.title}
                  </Link>
                  <span className="text-muted-foreground block text-xs">
                    {line.detail} · <span className="font-data">{run.ref.name}</span>
                  </span>
                </span>
                <span className="font-data text-muted-foreground tabular-nums">
                  {dayOf(startedAtOf(run))} · {count(line.games)} games
                </span>
              </li>
            );
          })}
        </ul>
        {sheet.runs.length === 0 && (
          <p className="text-muted-foreground text-sm">
            Its games come from a self-play run’s <span className="font-data">final.json</span>,
            which has no run page.
          </p>
        )}
      </ArenaPanel>
    </main>
  );
}
