import Link from 'next/link';

import type { GameRow, MatchupGames } from '@/lib/benchmarks/read';
import { percent, record, winRate } from '@/lib/benchmarks/report';
import { costText, total } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

import { RecordBar } from './record-bar';
import { Num, RunHeader, SectionHead, benchmarkHref } from './run-parts';

const TH = 'eyebrow py-1.5 font-normal';
const TD = 'font-data py-2 text-right tabular-nums';

function outcomeText(game: GameRow): string {
  if (game.summary === null || game.outcome === null) return '';
  if (game.outcome === 'drawn') {
    return game.summary.reason === 'turnLimit'
      ? 'Draw · turn limit'
      : `Draw · ${game.summary.reason}`;
  }
  return game.outcome === 'won' ? 'Won' : 'Lost';
}

/** One matchup and every game of it on disk, each opening in the replay viewer. */
export function MatchupView({ page }: { page: MatchupGames }) {
  const { run, matchup, games } = page;
  const runTitle = run.kind === 'compare' ? run.report.pilots.join(', ') : run.deck;
  const finished = matchup.games - matchup.failed;
  return (
    <main className="mx-auto max-w-5xl space-y-10 px-4 py-8">
      <RunHeader
        back={{ href: benchmarkHref(run.ref.segments), label: runTitle }}
        eyebrow={`${matchup.pilot} vs ${matchup.opponentPilot}`}
        title={`${matchup.deck} vs ${matchup.opponent}`}
        facts={[
          <>
            <Num>{percent(winRate(matchup))}</Num> for {matchup.deck}
          </>,
          <>
            <Num>{record(matchup)}</Num>
          </>,
          <>
            <Num>{matchup.meanTurns.toFixed(1)}</Num> turns on average
          </>,
          ...(matchup.turnLimitDraws === null
            ? []
            : [
                <>
                  <Num>{matchup.turnLimitDraws}</Num> turn-limit draws
                </>,
              ]),
          ...(matchup.dropped === null
            ? []
            : [
                <>
                  dropped <Num>{matchup.dropped.deck}</Num> · <Num>{matchup.dropped.opponent}</Num>{' '}
                  copies
                </>,
              ]),
          <>
            <Num>{costText(matchup.costUsd)}</Num>
          </>,
        ]}
      />
      <RecordBar tally={matchup} size="hero" className="max-w-xl" />

      <section className="space-y-3">
        <SectionHead
          title="Games"
          meta={`${String(games.length)} of ${String(matchup.games)} on disk`}
        />
        {games.length === 0 ? (
          <p className="text-muted-foreground max-w-prose" data-testid="no-games">
            This match’s game files are not on this machine. They are gitignored, so only the run’s
            own checkout has them; re-run it to play its games back.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-foreground border-b">
                  <th className={cn(TH, 'text-left')}>Game</th>
                  <th className={cn(TH, 'text-left')}>Result for {matchup.deck}</th>
                  <th className={cn(TH, 'text-right')}>Turns</th>
                  <th className={cn(TH, 'text-right')}>Life</th>
                  <th className={cn(TH, 'text-right')}>Decisions</th>
                  <th className={cn(TH, 'text-right')}>Cost</th>
                </tr>
              </thead>
              <tbody className="divide-border divide-y">
                {games.map((game) => (
                  <tr
                    key={game.index}
                    data-testid="game-row"
                    data-outcome={game.outcome ?? 'unreadable'}
                    className="hover:bg-secondary"
                  >
                    <td className="font-data py-2 pe-3">
                      <Link
                        href={`/replays/${game.replayPath}`}
                        className="text-primary underline-offset-4 hover:underline"
                      >
                        Game {game.index}
                      </Link>
                    </td>
                    {game.summary === null ? (
                      <td colSpan={5} className="text-destructive py-2">
                        {game.problem}
                      </td>
                    ) : (
                      <>
                        <td className="py-2 pe-3">
                          <OutcomeMark outcome={game.outcome} />
                          {outcomeText(game)}
                        </td>
                        <td className={TD}>{game.summary.turns}</td>
                        <td className={TD}>{game.summary.finalLife.map(total).join(' · ')}</td>
                        <td className={TD}>{game.summary.decisions}</td>
                        <td className={TD}>{costText(game.summary.costUsd)}</td>
                      </>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {games.length > 0 && games.length < finished && (
          <p className="text-muted-foreground text-xs">
            Only {games.length} of the {finished} games that finished are on disk.
          </p>
        )}
      </section>
    </main>
  );
}

/** The record bar's colour for one game, beside the word that says it. */
function OutcomeMark({ outcome }: { outcome: GameRow['outcome'] }) {
  const fill =
    outcome === 'won'
      ? 'bg-(--mtg-u-text)'
      : outcome === 'lost'
        ? 'bg-(--mtg-r-text)'
        : 'bg-(--mtg-c)';
  return <span aria-hidden className={cn('me-2 inline-block h-2 w-3 rounded-[2px]', fill)} />;
}
