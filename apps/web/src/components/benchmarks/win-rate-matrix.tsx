import Link from 'next/link';

import { percent, record, type MatrixCell } from '@/lib/benchmarks/report';
import { cn } from '@/lib/utils';

/**
 * How far the strongest cell goes into its pigment. The fills are the constant
 * identity pigments mixed into `--card`, and at 60% `--foreground` still clears
 * 5.6:1 on every land (`contrast.spec.ts` measures what was painted).
 */
const MAX_MIX = 60;

/**
 * A win rate as a diverging wash: 50% is the bare card, above it lapis, below
 * it cinnabar, deeper the further from even. The same two pigments in every
 * theme, so a cell means the same thing under every light.
 */
function heat(rate: number): string {
  const strength = Math.round(Math.min(1, Math.abs(rate - 0.5) * 2) * MAX_MIX);
  const pigment = rate >= 0.5 ? 'var(--mtg-u)' : 'var(--mtg-r)';
  return `color-mix(in oklab, ${pigment} ${String(strength)}%, var(--card))`;
}

/**
 * The pilot comparison's headline: each row pilot's win rate against each
 * column pilot, as a heat-table. The number is always printed in the cell —
 * the wash is the second reading, for the eye scanning the grid — and a pair
 * that did not play every deck pair carries a dashed edge and says how many.
 */
export function WinRateMatrix({
  pilots,
  matrix,
  cellHref,
}: {
  pilots: readonly string[];
  matrix: readonly (readonly MatrixCell[])[];
  /** Where a played cell leads — the Arena opens the row pilot's record against the column. */
  cellHref?: (row: string, column: string) => string;
}) {
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="border-separate border-spacing-[3px]" data-testid="win-rate-matrix">
          <caption className="sr-only">
            Win rate of the row pilot against the column pilot, over all their games
          </caption>
          <thead>
            <tr>
              <th scope="col" className="eyebrow pe-3 text-left align-bottom font-normal">
                <span className="sr-only">Row pilot</span>
                <span aria-hidden>row ↓ · against →</span>
              </th>
              {pilots.map((pilot) => (
                <th
                  key={pilot}
                  scope="col"
                  className="font-display text-foreground px-2 pb-1 text-center text-base font-normal"
                >
                  {pilot}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {pilots.map((row, i) => (
              <tr key={row}>
                <th
                  scope="row"
                  className="font-display text-foreground pe-4 text-right text-base font-normal"
                >
                  {row}
                </th>
                {(matrix[i] ?? []).map((cell, j) => (
                  <Cell
                    key={pilots[j]}
                    row={row}
                    column={pilots[j] ?? ''}
                    cell={cell}
                    href={cellHref?.(row, pilots[j] ?? '')}
                  />
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <MatrixLegend />
    </div>
  );
}

function Cell({
  row,
  column,
  cell,
  href,
}: {
  row: string;
  column: string;
  cell: MatrixCell;
  href?: string | undefined;
}) {
  const base = 'h-24 w-36 rounded-sm px-3 py-2 text-center align-middle';
  if (cell.kind === 'self') {
    return (
      <td className={cn(base, 'text-muted-foreground')} aria-label="a pilot against itself">
        —
      </td>
    );
  }
  if (cell.kind === 'unplayed') {
    return (
      <td
        className={cn(base, 'border-border text-muted-foreground border border-dashed text-xs')}
        data-testid="matrix-cell"
        data-row={row}
        data-column={column}
      >
        not played
      </td>
    );
  }
  const partial = cell.deckPairs < cell.allDeckPairs;
  const title =
    `${row} against ${column}: ${percent(cell.rate)} — ${record(cell.tally)} over ` +
    `${String(cell.tally.games)} games` +
    (partial ? `, ${String(cell.deckPairs)} of ${String(cell.allDeckPairs)} deck pairs` : '');
  const content = (
    <>
      <span className="font-data block text-xl tabular-nums">{percent(cell.rate)}</span>
      <span className="font-data block text-xs tabular-nums">{String(cell.tally.games)} games</span>
      {partial && (
        <span className="block text-xs">
          {cell.deckPairs}/{cell.allDeckPairs} deck pairs
        </span>
      )}
    </>
  );
  return (
    <td
      className={cn(base, 'text-foreground', partial && 'border-foreground border border-dashed')}
      style={{ background: heat(cell.rate) }}
      title={title}
      data-testid="matrix-cell"
      data-row={row}
      data-column={column}
      data-rate={cell.rate.toFixed(4)}
    >
      {href === undefined ? (
        content
      ) : (
        <Link
          href={href}
          className="block underline-offset-4 hover:underline"
          aria-label={title}
          data-testid="matrix-link"
        >
          {content}
        </Link>
      )}
    </td>
  );
}

/** The scale, once: cinnabar through the bare card to lapis. */
function MatrixLegend() {
  const stops = [0, 0.25, 0.5, 0.75, 1].map((rate) => `${heat(rate)} ${String(rate * 100)}%`);
  return (
    <div className="text-muted-foreground flex max-w-md flex-col gap-1 text-xs">
      <div
        aria-hidden
        className="border-border h-2 rounded-[2px] border"
        style={{ background: `linear-gradient(to right, ${stops.join(', ')})` }}
      />
      <div className="font-data flex justify-between">
        <span>0% · row pilot loses</span>
        <span>50%</span>
        <span>row pilot wins · 100%</span>
      </div>
      <p>
        Wins over all games, draws in the denominator. A dashed edge: the pair stopped before every
        deck pair was played.
      </p>
    </div>
  );
}
