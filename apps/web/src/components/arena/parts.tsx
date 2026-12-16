import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';

import { Frame } from '@/components/codex/frame';
import { Portrait } from '@/components/codex/portrait';
import { RankCrest } from '@/components/codex/rank-crest';
import { StatBar } from '@/components/codex/stat-bar';
import type { PilotSheet } from '@/lib/arena/pilots';
import { percent } from '@/lib/benchmarks/report';
import { costText } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

import './arena.css';

/** A count as the Arena prints it: `5,100`. */
export function count(value: number): string {
  return value.toLocaleString('en-GB');
}

/** `/benchmarks/pilots/<slug>`. */
export function pilotHref(slug: string, against?: string): string {
  return `/benchmarks/pilots/${slug}${against === undefined ? '' : `#vs-${against}`}`;
}

/**
 * A framed panel standing on the land, its title on a plaque across the top
 * edge. `hero` is for the one panel a screen is about.
 */
export function ArenaPanel({
  title,
  weight = 'panel',
  className,
  children,
  ...props
}: Omit<ComponentProps<'section'>, 'title'> & {
  title: ReactNode;
  weight?: 'hero' | 'panel';
}) {
  return (
    <Frame weight={weight} className={cn('arena-panel px-4 pb-5 md:px-5', className)}>
      <section {...props}>
        <h2 className="plaque arena-plaque">{title}</h2>
        {children}
      </section>
    </Frame>
  );
}

/**
 * Links to the same view over another run, the current one marked: which
 * comparison the duel grid shows, which deck run the campaign follows.
 */
export function RunPicker({
  label,
  testId,
  items,
}: {
  label: string;
  testId: string;
  items: readonly { key: string; href: string; current: boolean; label: ReactNode }[];
}) {
  return (
    <nav aria-label={label} className="space-y-1">
      <p className="eyebrow">{label}</p>
      <ul className="flex flex-wrap gap-2">
        {items.map((item) => (
          <li key={item.key}>
            <Link
              href={item.href}
              aria-current={item.current ? 'true' : undefined}
              data-testid={testId}
              className={cn(
                'inline-block rounded-sm border px-2 py-0.5 text-sm',
                item.current
                  ? 'border-primary text-foreground'
                  : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              {item.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The roster's maxima, so every sheet's bars share one scale. */
export interface RosterScale {
  readonly games: number;
  readonly decisions: number;
  readonly cost: number;
}

export function rosterScale(sheets: readonly PilotSheet[]): RosterScale {
  const max = (pick: (sheet: PilotSheet) => number | undefined) =>
    Math.max(0, ...sheets.map((sheet) => pick(sheet) ?? 0));
  return {
    games: max((it) => it.record.games),
    decisions: max((it) => it.decisionsPerGame?.value),
    cost: max((it) => it.costPerGame?.value),
  };
}

/**
 * A pilot's character sheet: bust, name, rank crest, and a bar per stat the
 * files hold for it. A stat with nothing behind it is left off rather than
 * drawn as zero.
 */
export function CharacterSheet({
  sheet,
  scale,
  heading: Heading = 'h3',
  portraitSize,
  linked = true,
}: {
  sheet: PilotSheet;
  scale: RosterScale;
  heading?: 'h1' | 'h3';
  portraitSize?: string | undefined;
  linked?: boolean;
}) {
  const { record } = sheet;
  return (
    <article
      className="frame-card flex gap-4 rounded-md border border-border p-3"
      data-testid="pilot-sheet"
      data-pilot={sheet.id}
    >
      {/* `self-start`: in a flex row the arch keeps its 3:4 instead of stretching. */}
      <Portrait
        id={sheet.character.portrait}
        name={sheet.character.title}
        size={portraitSize}
        className="self-start"
      />
      <div className="min-w-0 flex-1 space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <Heading
              className={cn(
                'font-display leading-tight',
                Heading === 'h1' ? 'text-2xl' : 'text-base',
              )}
            >
              {linked ? (
                <Link
                  href={pilotHref(sheet.slug)}
                  className="hover:text-primary underline-offset-4 hover:underline"
                >
                  {sheet.character.title}
                </Link>
              ) : (
                sheet.character.title
              )}
            </Heading>
            <p className="font-data text-muted-foreground text-xs">{sheet.id}</p>
          </div>
          {sheet.rating !== null && <RankCrest rating={sheet.rating} />}
        </div>
        {sheet.winRate !== null && (
          <StatBar label="Win rate" value={sheet.winRate} display={percent(sheet.winRate)} />
        )}
        <StatBar
          label="Games"
          value={record.games}
          max={scale.games}
          display={count(record.games)}
        />
        {sheet.decisionsPerGame !== null && (
          <StatBar
            label="Decisions per game"
            value={sheet.decisionsPerGame.value}
            max={scale.decisions}
            display={sheet.decisionsPerGame.value.toFixed(1)}
          />
        )}
        {sheet.costPerGame !== null && (
          <StatBar
            label="Cost per game"
            value={sheet.costPerGame.value}
            max={scale.cost}
            display={costText(sheet.costPerGame.value)}
          />
        )}
        {sheet.blundersPer100 !== null && (
          <StatBar
            label="Blunders per 100 decisions"
            value={sheet.blundersPer100.value}
            max={100}
            display={sheet.blundersPer100.value.toFixed(1)}
          />
        )}
      </div>
    </article>
  );
}
