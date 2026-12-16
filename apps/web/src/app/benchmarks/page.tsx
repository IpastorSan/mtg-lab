import type { Metadata } from 'next';
import Link from 'next/link';
import { connection } from 'next/server';

import {
  ArenaPanel,
  CharacterSheet,
  pilotHref,
  rosterScale,
  RunPicker,
} from '@/components/arena/parts';
import { CampaignPanel, Ladder, Quests, RunIndex } from '@/components/arena/panels';
import { ArenaWatch } from '@/components/camp/arena-watch';
import { benchmarkHref, dayOf } from '@/components/benchmarks/run-parts';
import { WinRateMatrix } from '@/components/benchmarks/win-rate-matrix';
import { Frame } from '@/components/codex/frame';
import { readArena } from '@/lib/benchmarks';
import { pilotSheets } from '@/lib/arena/pilots';
import { campaignsOf, questsOf } from '@/lib/arena/quests';
import { arenaFactsOf, leaderOf } from '@/lib/camp/camp';
import { listingsOf, type CompareRun } from '@/lib/benchmarks/read';
import { gamesOf, slug } from '@/lib/benchmarks/report';

export const metadata: Metadata = {
  title: 'Arena · mtg-lab',
};

/** The comparison the duel grid shows by default: the most pilots, then the most games. */
function featured(runs: readonly CompareRun[]): CompareRun | undefined {
  return [...runs].sort(
    (a, b) =>
      b.report.pilots.length - a.report.pilots.length ||
      gamesOf(b.report) - gamesOf(a.report) ||
      b.report.startedAt.localeCompare(a.report.startedAt),
  )[0];
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The Arena (was Benchmarks): the pilots as characters on the left, their
 * duels in the hero frame, the ladder and the unfinished runs on the right,
 * then a deck's campaign against its opponents and every run on disk.
 *
 * Every number on it is read from a `summary.json` (or a self-play run's
 * `final.json`) by `lib/arena`; nothing is drawn for a stat the files do not
 * hold. The panels stand on the land: `data-shell="open"` tells the shell's
 * frame to step back (`components/arena/arena.css`).
 */
export default async function ArenaPage({ searchParams }: PageProps<'/benchmarks'>) {
  await connection();
  const params = await searchParams;
  const sources = readArena();
  const sheets = pilotSheets(sources);
  const scale = rosterScale(sheets);
  const compares = sources.runs.filter((run): run is CompareRun => run.kind === 'compare');
  const asked = one(params['duels']);
  const duels = compares.find((run) => run.ref.segments.join('/') === asked) ?? featured(compares);
  const campaigns = campaignsOf(sources.runs);
  const askedCampaign = one(params['campaign']);
  // By default a deck that is not one of its own bosses: a built deck against
  // the starters, rather than a starter's run against its peers.
  const campaign =
    campaigns.find((it) => it.ref.segments.join('/') === askedCampaign) ??
    campaigns.find((it) => it.bosses.every((boss) => boss.name !== it.deck)) ??
    campaigns[0] ??
    null;

  return (
    <main data-shell="open" className="space-y-8 px-1 py-2 md:px-0">
      <Frame weight="panel" className="mx-auto max-w-3xl px-5 py-3 text-center">
        <h1 className="font-display text-2xl">Arena</h1>
        <p className="text-muted-foreground text-sm">
          Who pilots best, rated from every game they played against each other — every number a
          click away from the run it came from.
        </p>
      </Frame>

      {/* Roster left down both rows; duels and the ladder side by side, the campaign under them. */}
      <div className="grid items-start gap-8 xl:grid-cols-[minmax(23rem,1fr)_minmax(0,1.5fr)_minmax(18rem,0.85fr)]">
        <ArenaPanel title="Roster" data-testid="roster" className="xl:row-span-2">
          {sheets.length === 0 ? (
            <p className="text-muted-foreground text-sm">No pilot has played yet.</p>
          ) : (
            <div className="space-y-3">
              {sheets.map((sheet) => (
                <CharacterSheet key={sheet.id} sheet={sheet} scale={scale} />
              ))}
            </div>
          )}
        </ArenaPanel>

        <ArenaPanel title="Pilot Duels" weight="hero" data-testid="pilot-duels">
          {duels === undefined ? (
            <p className="text-muted-foreground text-sm">
              No pilot comparison on disk yet:{' '}
              <code className="font-data text-xs">pnpm arena compare</code> writes one.
            </p>
          ) : (
            <div className="space-y-4">
              <p className="text-muted-foreground text-center text-sm">
                <Link
                  href={benchmarkHref(duels.ref.segments)}
                  className="text-primary underline-offset-4 hover:underline"
                >
                  {duels.report.pilots.join(' · ')}
                </Link>{' '}
                · {dayOf(duels.report.startedAt)} ·{' '}
                <span className="font-data">{duels.ref.name}</span>
              </p>
              <WinRateMatrix
                pilots={duels.report.pilots}
                matrix={duels.matrix}
                cellHref={(row, column) => pilotHref(slug(row), slug(column))}
              />
              {compares.length > 1 && (
                <RunPicker
                  label="Comparisons"
                  testId="duels-option"
                  items={compares.map((run) => {
                    const key = run.ref.segments.join('/');
                    return {
                      key,
                      href: `/benchmarks?duels=${encodeURIComponent(key)}`,
                      current: run === duels,
                      label: (
                        <>
                          {run.report.pilots.join(' · ')}{' '}
                          <span className="font-data text-xs">{run.ref.name}</span>
                        </>
                      ),
                    };
                  })}
                />
              )}
            </div>
          )}
        </ArenaPanel>

        <div className="space-y-8">
          <Ladder sheets={sheets} />
          <Quests quests={questsOf(sources.runs)} />
        </div>

        <CampaignPanel
          campaign={campaign}
          campaigns={campaigns}
          className="xl:col-span-2 xl:col-start-2"
        />
      </div>

      <RunIndex runs={listingsOf(sources.runs)} problems={sources.problems} />
      {/* The milestones are the Arena's facts, so seeing them here counts as much as in Camp. */}
      <ArenaWatch facts={arenaFactsOf(sources.runs, leaderOf(sheets))} />
    </main>
  );
}
