import Link from 'next/link';
import type { CSSProperties } from 'react';

import { benchmarkHref, dayOf, TH } from '@/components/benchmarks/run-parts';
import { RankCrest } from '@/components/codex/rank-crest';
import { Seal } from '@/components/codex/seal';
import { StatBar } from '@/components/codex/stat-bar';
import { Badge } from '@/components/ui/badge';
import type { PilotSheet } from '@/lib/arena/pilots';
import type { Boss, Campaign, Quest } from '@/lib/arena/quests';
import type { RunListing, RunProblem } from '@/lib/benchmarks/read';
import { percent, record } from '@/lib/benchmarks/report';
import { costText } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

import { ArenaPanel, count, pilotHref, RunPicker } from './parts';
import { stopReasonText } from '@/lib/arena/stop-reason';

/** The rated pilots, best first: rank, name, record over every duel, crest. */
export function Ladder({ sheets }: { sheets: readonly PilotSheet[] }) {
  const rated = sheets.flatMap((it) => (it.rating === null ? [] : [{ ...it, rating: it.rating }]));
  return (
    <ArenaPanel title="Ladder" data-testid="ladder">
      {rated.length === 0 ? (
        <p className="text-muted-foreground text-sm">No pilot has played another yet.</p>
      ) : (
        <ol className="space-y-2">
          {rated.map((sheet) => (
            <li
              key={sheet.id}
              data-testid="ladder-row"
              data-pilot={sheet.id}
              className="frame-card flex items-center gap-3 rounded-md border border-border px-3 py-2"
            >
              <span className="font-data w-5 text-right text-sm tabular-nums">{sheet.rank}.</span>
              <span className="min-w-0 flex-1">
                <Link
                  href={pilotHref(sheet.slug)}
                  className="font-display hover:text-primary block leading-tight underline-offset-4 hover:underline"
                >
                  {sheet.character.title}
                </Link>
                <span className="font-data text-muted-foreground block text-xs tabular-nums">
                  {record(sheet.record)}
                </span>
              </span>
              <RankCrest rating={sheet.rating} />
            </li>
          ))}
        </ol>
      )}
      <p className="text-muted-foreground mt-3 text-xs">
        Elo fitted to every pilot-against-pilot game on disk, mean 1500. Bronze under 1400, silver
        to 1599, gold to 1799, mythic from 1800. Record is won-lost-drawn.
      </p>
    </ArenaPanel>
  );
}

/** Runs that stopped short: how far each got and what it has cost. */
export function Quests({ quests }: { quests: readonly Quest[] }) {
  return (
    <ArenaPanel title="Quests" data-testid="quests">
      {quests.length === 0 ? (
        <p className="text-muted-foreground text-sm">Every run on disk finished.</p>
      ) : (
        <ul className="space-y-3">
          {quests.map((quest) => (
            <li
              key={quest.ref.segments.join('/')}
              data-testid="quest"
              data-run={quest.ref.segments.join('/')}
              className="frame-card space-y-2 rounded-md border border-border p-3"
            >
              <div>
                <Link
                  href={benchmarkHref(quest.ref.segments)}
                  className="font-display hover:text-primary underline-offset-4 hover:underline"
                >
                  {quest.title}
                </Link>
                <p className="font-data text-muted-foreground text-xs">{quest.ref.name}</p>
              </div>
              <StatBar
                label="Games played"
                value={quest.done}
                max={quest.planned}
                display={`${count(quest.done)} / ${count(quest.planned)}`}
              />
              <p className="flex justify-between gap-3 text-sm">
                <span className="text-muted-foreground">Cost so far</span>
                <span className="font-data tabular-nums">{costText(quest.costUsd)}</span>
              </p>
              <p className="text-sm">{quest.reason}.</p>
              {quest.stoppedBecause !== null && (
                <p
                  className="text-muted-foreground line-clamp-2 text-xs"
                  title={quest.stoppedBecause}
                >
                  Stopped: {stopReasonText(quest.stoppedBecause)}.
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
    </ArenaPanel>
  );
}

function initials(name: string): string {
  return name
    .split(/\s+/u)
    .filter((word) => /^[A-Z]/u.test(word))
    .map((word) => word[0])
    .join('')
    .slice(0, 3);
}

/** A starter's boss emblem; its art is `emblem-<slug>`, its fallback the initials. */
function Emblem({ boss }: { boss: Boss }) {
  const style = { '--emblem-art': `var(--art-emblem-${boss.slug}, none)` } as CSSProperties;
  return (
    <span aria-hidden className="emblem" style={style}>
      {initials(boss.name)}
    </span>
  );
}

/**
 * A deck's campaign: one tile per opponent it met, the record against it, and
 * a seal on the ones it beat. Other deck runs are a link away.
 */
export function CampaignPanel({
  campaign,
  campaigns,
  className,
}: {
  campaign: Campaign | null;
  campaigns: readonly Campaign[];
  className?: string;
}) {
  return (
    <ArenaPanel title="Campaign" data-testid="campaign" className={className}>
      {campaign === null ? (
        <p className="text-muted-foreground text-sm">
          No deck run on disk yet. Simulate a deck from the deck builder, or run{' '}
          <code className="font-data text-xs">mtg-engine run-match --deck-b starters</code>.
        </p>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
            <div>
              <h3 className="font-display text-xl" data-testid="campaign-deck">
                <Link
                  href={benchmarkHref(campaign.ref.segments)}
                  className="hover:text-primary underline-offset-4 hover:underline"
                >
                  {campaign.deck}
                </Link>
              </h3>
              <p className="text-muted-foreground text-sm">
                {campaign.pilot} against {campaign.opponentPilot} · {dayOf(campaign.startedAt)} ·{' '}
                <span className="font-data">{campaign.ref.name}</span>
              </p>
            </div>
            <p className="text-sm">
              <span className="font-data tabular-nums" data-testid="campaign-defeated">
                {campaign.bosses.filter((it) => it.defeated).length} of {campaign.bosses.length}
              </span>{' '}
              defeated · <span className="font-data tabular-nums">{record(campaign.total)}</span>
            </p>
          </div>
          <ul className="grid grid-cols-[repeat(auto-fill,minmax(11rem,1fr))] gap-3">
            {campaign.bosses.map((boss) => (
              <li key={boss.slug}>
                <Link
                  href={benchmarkHref(boss.segments)}
                  data-testid="boss"
                  data-boss={boss.slug}
                  data-defeated={boss.defeated ? '' : undefined}
                  className={cn(
                    'frame-card hover:border-primary flex h-full flex-col items-center gap-2 rounded-md border p-3 text-center transition-colors',
                    boss.defeated ? 'border-primary' : 'border-border',
                  )}
                >
                  <Emblem boss={boss} />
                  <span className="font-display leading-tight">{boss.name}</span>
                  <span className="font-data text-sm tabular-nums">
                    {record(boss.tally)} · {percent(boss.winRate)}
                  </span>
                  {boss.defeated ? (
                    <Seal label="Defeated" />
                  ) : (
                    <span className="eyebrow">Not defeated</span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          <p className="text-muted-foreground text-xs">
            Won-lost-drawn from {campaign.deck}’s side; defeated means more games won than lost.
          </p>
          {campaigns.length > 1 && (
            <RunPicker
              label="Campaigns"
              testId="campaign-option"
              items={campaigns.map((it) => {
                const key = it.ref.segments.join('/');
                return {
                  key,
                  href: `/benchmarks?campaign=${encodeURIComponent(key)}`,
                  current: it === campaign,
                  label: `${it.deck}${it.ref.source === 'simulations' ? ' (simulation)' : ''}`,
                };
              })}
            />
          )}
        </div>
      )}
    </ArenaPanel>
  );
}

const KINDS = { compare: 'Pilot comparison', deck: 'Deck run' } as const;

/** Every run on disk, newest first: the index `/benchmarks` was before it was the Arena. */
export function RunIndex({
  runs,
  problems,
}: {
  runs: readonly RunListing[];
  problems: readonly RunProblem[];
}) {
  return (
    <ArenaPanel title="All runs" data-testid="run-index">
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
        <div className="mt-6 space-y-2">
          <h3 className="typeline eyebrow">
            <span>Could not be read</span>
          </h3>
          <ul className="space-y-1 text-sm">
            {problems.map(({ ref, problem }) => (
              <li key={ref.segments.join('/')}>
                <span className="font-data">{ref.name}</span>:{' '}
                <span className="text-destructive">{problem}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </ArenaPanel>
  );
}
