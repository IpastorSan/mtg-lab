import type { DeckRun } from '@/lib/benchmarks/read';
import { percent, record, winRate } from '@/lib/benchmarks/report';
import { costText } from '@/lib/replay/describe';

import { RecordBar, RecordLegend } from './record-bar';
import { MatchupTable, Num, RunHeader, RunNote, SectionHead, dayOf } from './run-parts';

/** A deck against its opponents: the overall record, then one row per opponent. */
export function DeckRunView({ run }: { run: DeckRun }) {
  const byRate = [...run.matchups].sort((a, b) => winRate(b) - winRate(a));
  const stripped = run.stripped.reduce((sum, card) => sum + card.count, 0);
  return (
    <main className="mx-auto max-w-6xl space-y-10 px-4 py-8">
      <RunHeader
        back={{ href: '/benchmarks', label: 'Benchmarks' }}
        eyebrow={`${run.ref.source === 'simulations' ? 'Deck builder simulation' : 'Deck run'} · ${dayOf(run.startedAt)}`}
        title={run.deck}
        facts={[
          <>
            {run.pilot} vs {run.opponentPilot}
          </>,
          <>
            <Num>{run.matchups.length}</Num> {run.matchups.length === 1 ? 'opponent' : 'opponents'}
          </>,
          <>
            seed <Num>{run.seed}</Num>
          </>,
          <>
            turn limit <Num>{run.turnLimit}</Num>
          </>,
          <>
            cards <Num>{run.cardsHash}</Num>
          </>,
          <>
            <Num>{costText(run.costUsd)}</Num> in all
          </>,
        ]}
      />

      {run.smokeTest && (
        <RunNote title="Smoke test: partial decks" testId="smoke-test">
          Run with <code className="font-data">--allow-partial</code>: cards the engine cannot play
          yet were dropped, so these numbers are a smoke test of smaller decks, not a benchmark.
          {stripped > 0 ? (
            <>
              {' '}
              {run.deck} itself played without <Num>{stripped}</Num>{' '}
              {stripped === 1 ? 'copy' : 'copies'}:{' '}
              {run.stripped.map((card) => `${card.name} ×${String(card.count)}`).join(', ')}.
            </>
          ) : (
            <> {run.deck} itself is whole; its opponents are not.</>
          )}
        </RunNote>
      )}
      {run.total.failed > 0 && (
        <RunNote title="Incomplete" testId="incomplete">
          <Num>{run.total.failed}</Num> {run.total.failed === 1 ? 'game' : 'games'} threw instead of
          finishing; each match’s <code className="font-data">summary.json</code> says why.
        </RunNote>
      )}
      {run.problems.map((problem) => (
        <RunNote key={problem} title="An opponent could not be read" testId="run-problem">
          {problem}
        </RunNote>
      ))}

      <section className="space-y-4" data-testid="overall">
        <SectionHead title="Overall" meta={`${String(run.total.games)} games`} />
        <div className="flex flex-wrap items-end gap-x-10 gap-y-4">
          <div>
            <p className="font-data text-3xl leading-none tabular-nums">
              {percent(winRate(run.total))}
            </p>
            <p className="eyebrow mt-1">win rate</p>
          </div>
          <div className="min-w-64 flex-1 space-y-1.5">
            <RecordBar tally={run.total} size="hero" />
            <p className="font-data text-muted-foreground flex justify-between text-xs tabular-nums">
              <span>{run.total.wins} won</span>
              <span>{run.total.draws} drawn</span>
              <span>{run.total.losses} lost</span>
            </p>
          </div>
          <dl className="grid grid-cols-[auto_auto] gap-x-4 gap-y-0.5 text-sm">
            <dt className="eyebrow self-center">Record</dt>
            <dd className="font-data text-right tabular-nums">{record(run.total)}</dd>
            <dt className="eyebrow self-center">Mean turns</dt>
            <dd className="font-data text-right tabular-nums">{run.meanTurns.toFixed(1)}</dd>
            <dt className="eyebrow self-center">Turn-limit draws</dt>
            <dd className="font-data text-right tabular-nums">{run.turnLimitDraws ?? '—'}</dd>
          </dl>
        </div>
        {run.turnLimitDraws === null && (
          <p className="text-muted-foreground max-w-prose text-xs">
            Turn-limit draws are counted from the game files, which are gitignored; a dash means
            some of an opponent’s games are not on this machine.
          </p>
        )}
      </section>

      <section className="space-y-3">
        <SectionHead title="By opponent" meta="by win rate" />
        <RecordLegend />
        <MatchupTable matchups={byRate} showDeck={false} />
      </section>
    </main>
  );
}
