import type { CompareRun } from '@/lib/benchmarks/read';
import { percent, record, sumTallies } from '@/lib/benchmarks/report';
import { costText } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

import { RecordCell, RecordLegend } from './record-bar';
import { MatchupTable, Num, RunHeader, RunNote, SectionHead, dayOf } from './run-parts';
import { WinRateMatrix } from './win-rate-matrix';

const TH = 'eyebrow py-1.5 font-normal';
const TD = 'font-data py-2 text-right tabular-nums';

/** `arena compare`'s report: the matrix, the pairs, what each pilot cost, then every match. */
export function CompareRunView({ run }: { run: CompareRun }) {
  const { report } = run;
  const allDeckPairs = report.decks.length * (report.decks.length - 1);
  const dropped = Object.entries(report.droppedCards);
  return (
    <main className="mx-auto max-w-6xl space-y-10 px-4 py-8">
      <RunHeader
        back={{ href: '/benchmarks', label: 'Benchmarks' }}
        eyebrow={`Pilot comparison · ${dayOf(report.startedAt)}`}
        title={report.pilots.join(', ')}
        facts={[
          <>
            <Num>{report.decks.length}</Num> decks, every ordered pair
          </>,
          <>
            seed <Num>{report.seed}</Num>
          </>,
          <>
            turn limit <Num>{report.turnLimit}</Num>
          </>,
          <>
            cards <Num>{report.cardsHash}</Num>
          </>,
          <>
            <Num>{costText(report.totalCostUsd)}</Num> in all
          </>,
        ]}
      />

      {(run.smokeTest || report.skippedMatches > 0) && (
        <div className="space-y-4">
          {run.smokeTest && (
            <RunNote title="Smoke test: partial decks" testId="smoke-test">
              Cards the engine cannot play yet were dropped, so these are not the decks Arena deals:
              the numbers compare pilots on these decks rather than measure the decks.
              {dropped.length > 0 && (
                <>
                  {' '}
                  Copies dropped:{' '}
                  {dropped.map(([deck, count], index) => (
                    <span key={deck}>
                      {index > 0 && ', '}
                      {deck} <Num>{count}</Num>
                    </span>
                  ))}
                  .
                </>
              )}
            </RunNote>
          )}
          {report.skippedMatches > 0 && (
            <RunNote title="Incomplete" testId="incomplete">
              <Num>{report.skippedMatches}</Num>{' '}
              {report.skippedMatches === 1 ? 'match was' : 'matches were'} not played:{' '}
              {report.stoppedBecause ?? 'the run stopped'}.{' '}
              <code className="font-data">--resume</code> plays only those.
            </RunNote>
          )}
        </div>
      )}

      <section className="space-y-4">
        <SectionHead title="Win rate, row pilot against column pilot" />
        <WinRateMatrix pilots={report.pilots} matrix={run.matrix} />
      </section>

      <section className="space-y-3">
        <SectionHead title="Pilot pairs" meta={`${String(report.pairs.length)} pairs`} />
        <RecordLegend />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-foreground border-b">
                <th className={cn(TH, 'text-left')}>Pair</th>
                <th className={cn(TH, 'text-right')}>Deck pairs</th>
                <th className={cn(TH, 'text-right')}>Games each</th>
                <th className={cn(TH, 'text-right')}>Games</th>
                <th className={cn(TH, 'ps-4 text-left')}>Won · drawn · lost</th>
                <th className={cn(TH, 'text-right')}>Win rate</th>
                <th className={cn(TH, 'text-right')}>Mean turns</th>
                <th className={cn(TH, 'text-right')}>Turn-limit draws</th>
                <th className={cn(TH, 'text-right')}>Failed</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {report.pairs.map((pair) => (
                <tr key={pair.pilots.join()} data-testid="pair-row">
                  <td className="py-2 pe-3">{pair.pilots.join(' vs ')}</td>
                  <td className={TD}>
                    {pair.deckPairs}/{allDeckPairs}
                  </td>
                  <td className={TD}>{pair.gamesPerDeckPair}</td>
                  <td className={TD}>{pair.games}</td>
                  <td className="py-2 ps-4 pe-3">
                    <RecordCell tally={pair} />
                  </td>
                  <td className={TD}>{percent(pair.winRate)}</td>
                  <td className={TD}>{pair.meanTurns.toFixed(1)}</td>
                  <td className={TD}>{pair.turnLimitGames}</td>
                  <td className={TD}>{pair.failed}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="space-y-3">
        <SectionHead title="Pilots" meta="latency per model call" />
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-foreground border-b">
                <th className={cn(TH, 'text-left')}>Pilot</th>
                <th className={cn(TH, 'text-right')}>Games</th>
                <th className={cn(TH, 'text-right')}>Decisions / game</th>
                <th className={cn(TH, 'text-right')}>Model calls / game</th>
                <th className={cn(TH, 'text-right')}>Mean latency</th>
                <th className={cn(TH, 'text-right')}>Cost</th>
                <th className={cn(TH, 'text-right')}>Cost / game</th>
                <th className={cn(TH, 'text-right')}>Fallbacks</th>
                <th className={cn(TH, 'text-right')}>Concessions</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {report.pilotResults.map((pilot) => (
                <tr key={pilot.pilot} data-testid="pilot-row" data-pilot={pilot.pilot}>
                  <td className="py-2 pe-3">{pilot.pilot}</td>
                  <td className={TD}>{pilot.games}</td>
                  <td className={TD}>{pilot.decisionsPerGame.toFixed(1)}</td>
                  <td className={TD}>{pilot.callsPerGame.toFixed(1)}</td>
                  <td className={cn(TD, pilot.meanLatencyMs === null && 'text-muted-foreground')}>
                    {pilot.meanLatencyMs === null
                      ? 'no model'
                      : `${pilot.meanLatencyMs.toFixed(0)} ms`}
                  </td>
                  <td className={TD} data-testid="pilot-cost">
                    {costText(pilot.costUsd)}
                  </td>
                  <td className={TD}>{costText(pilot.costPerGameUsd)}</td>
                  <td className={TD}>{pilot.fallbacks}</td>
                  <td className={TD}>{pilot.concessions}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-muted-foreground max-w-prose text-xs">
          Decisions count every question a pilot answered, the autopilot’s included. Fallbacks are
          decisions a recovery rule answered because the model did not.
        </p>
      </section>

      <section className="space-y-3">
        <SectionHead
          title="Matches"
          meta={`${String(report.matches.length)} of ${String(report.pairs.length * allDeckPairs)}`}
        />
        <p className="text-muted-foreground max-w-prose text-sm">
          One match per pilot pair and ordered deck pair; the first pilot flies the first deck.
          Dropped is the copies each deck played without.
        </p>
        {run.groups.map((group) => {
          const tally = sumTallies(group.matchups);
          return (
            <details key={group.pilots.join()} className="group border-border border-b pb-2">
              <summary className="flex cursor-pointer list-none flex-wrap items-baseline gap-x-4 py-2">
                <span className="font-display text-base">
                  <span aria-hidden className="me-2 inline-block group-open:rotate-90">
                    ›
                  </span>
                  {group.pilots.join(' vs ')}
                </span>
                <span className="text-muted-foreground text-sm">
                  <Num>{group.matchups.length}</Num> matches · <Num>{record(tally)}</Num>
                </span>
              </summary>
              {group.matchups.length === 0 ? (
                <p className="text-muted-foreground py-2 text-sm">
                  No match of this pair was played.
                </p>
              ) : (
                <MatchupTable matchups={group.matchups} showDeck />
              )}
            </details>
          );
        })}
      </section>
    </main>
  );
}
