import { record, type Tally } from '@/lib/benchmarks/report';
import { cn } from '@/lib/utils';

/**
 * Won, drawn and lost as one bar, in that order, so a draw sits between the
 * two outcomes it is neither of.
 *
 * Wins and losses are the matrix's two poles, lapis and cinnabar — the one
 * blue–red pair in the identity pigments that stays apart under every common
 * colour-vision deficiency — and a draw is the colourless grey between them.
 * Wins and losses take the `-text` steps rather than the fills: those are
 * re-declared per land to clear 4.5:1 on its background, so the two outcomes
 * hold their edge under all five lights. A draw keeps the constant press grey,
 * which recedes on purpose (2.8:1 on the two light lands): it is the neutral
 * midpoint, not a third outcome to look at. Segments are parted by a 2px gap,
 * and the counts are always printed beside the bar, so the colour never says
 * anything alone.
 */
/** The fill of each outcome, for a bar segment or a single game's mark. */
export const OUTCOME_FILL = {
  won: 'bg-(--mtg-u-text)',
  drawn: 'bg-(--mtg-c)',
  lost: 'bg-(--mtg-r-text)',
} as const;

const SEGMENTS = [
  { key: 'wins', label: 'won', className: OUTCOME_FILL.won },
  { key: 'draws', label: 'drawn', className: OUTCOME_FILL.drawn },
  { key: 'losses', label: 'lost', className: OUTCOME_FILL.lost },
  { key: 'failed', label: 'did not finish', className: 'border border-dashed border-foreground' },
] as const;

function describeTally(tally: Tally): string {
  const parts = SEGMENTS.filter(({ key }) => key !== 'failed' || tally.failed > 0).map(
    ({ key, label }) => `${String(tally[key])} ${label}`,
  );
  return `${parts.join(', ')} of ${String(tally.games)}`;
}

export function RecordBar({
  tally,
  size = 'row',
  className,
}: {
  tally: Tally;
  /** `row` sits in a table cell; `hero` heads a page. */
  size?: 'row' | 'hero';
  className?: string;
}) {
  const label = describeTally(tally);
  return (
    <div
      role="img"
      aria-label={label}
      title={label}
      data-testid="record-bar"
      className={cn('flex w-full gap-[2px]', size === 'hero' ? 'h-3' : 'h-2', className)}
    >
      {tally.games === 0 ? (
        <span className="border-border h-full w-full rounded-[2px] border border-dashed" />
      ) : (
        SEGMENTS.map(({ key, className: fill }) =>
          tally[key] === 0 ? null : (
            <span
              key={key}
              className={cn('h-full min-w-[3px] rounded-[2px]', fill)}
              style={{ flexGrow: tally[key], flexBasis: 0 }}
            />
          ),
        )
      )}
    </div>
  );
}

/** The bar with its counts, for a table cell. */
export function RecordCell({ tally }: { tally: Tally }) {
  return (
    <div className="flex min-w-40 items-center gap-3">
      <RecordBar tally={tally} className="flex-1" />
      <span className="font-data min-w-[10ch] shrink-0 text-right whitespace-nowrap text-xs tabular-nums">
        {record(tally)}
      </span>
    </div>
  );
}

/** What the bar's colours are, once per page above the first table that uses it. */
export function RecordLegend() {
  return (
    <p className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
      {SEGMENTS.slice(0, 3).map(({ key, label, className }) => (
        <span key={key} className="flex items-center gap-1.5">
          <span aria-hidden className={cn('inline-block h-2 w-3 rounded-[2px]', className)} />
          {label}
        </span>
      ))}
      <span>W-L-D counts from the first deck’s side</span>
    </p>
  );
}
