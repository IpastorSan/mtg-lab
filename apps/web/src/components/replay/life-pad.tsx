'use client';

import { BlunderMark } from '@/components/replay/marks';
import type { Severity } from '@/lib/replay/annotations';
import type { TurnMark } from '@/lib/replay/timeline';
import { cn } from '@/lib/utils';

/**
 * The turn scrubber, drawn as the life pad players keep beside a real game:
 * a column per turn, a row per seat, and a total written down only when it
 * changed. A click on a column goes to that turn's first decision.
 *
 * The seat whose turn it was is underlined in its column, so the pad also says
 * who was on the play without another row. A reviewed game marks each turn
 * that holds a blunder with the worst one's mark, under the totals.
 */
export function LifePad({
  turns,
  seats,
  current,
  onTurn,
  blunders = new Map(),
}: {
  turns: readonly TurnMark[];
  seats: readonly string[];
  current: number;
  onTurn: (turn: number) => void;
  /** The worst blunder in each turn that has one. */
  blunders?: ReadonlyMap<number, Severity>;
}) {
  const played = turns.filter((mark) => mark.turn > 0);
  return (
    <nav aria-label="Turns" className="flex items-stretch gap-3">
      <div
        className={cn(
          'flex shrink-0 flex-col justify-end gap-1',
          blunders.size > 0 ? 'pb-8' : 'pb-1.5',
        )}
      >
        {seats.map((seat, index) => (
          <span key={`${seat}-${String(index)}`} className="eyebrow max-w-36 truncate leading-5">
            {seat}
          </span>
        ))}
      </div>
      <ol className="flex min-w-0 flex-1 overflow-x-auto pb-1.5">
        {played.map((mark, column) => {
          const previous = turns[column]?.lifeAfter ?? [];
          const selected = mark.turn === current;
          const worst = blunders.get(mark.turn);
          return (
            <li key={mark.turn} className="border-border border-l first:border-l-0">
              <button
                type="button"
                onClick={() => onTurn(mark.turn)}
                aria-label={`Turn ${String(mark.turn)}`}
                aria-current={selected ? 'step' : undefined}
                data-testid="turn-button"
                data-turn={mark.turn}
                className={cn(
                  'flex min-w-11 flex-col items-center gap-1 px-1.5 pt-0.5 pb-1 transition-colors duration-120',
                  'border-b-2',
                  selected
                    ? 'border-primary bg-secondary text-foreground'
                    : 'text-muted-foreground hover:bg-secondary/60 border-transparent',
                )}
              >
                <span className="font-data text-[10px] leading-4">T{mark.turn}</span>
                {seats.map((_, seat) => {
                  const life = mark.lifeAfter[seat];
                  const changed = life !== previous[seat] || column === 0;
                  return (
                    <span
                      key={seat}
                      className={cn(
                        'font-data text-sm leading-5 tabular-nums',
                        mark.active === seat && 'underline decoration-1 underline-offset-[3px]',
                        changed ? 'text-foreground' : 'opacity-30',
                        changed &&
                          life !== undefined &&
                          life < (previous[seat] ?? life) &&
                          'text-destructive',
                      )}
                    >
                      {changed ? life : '·'}
                    </span>
                  );
                })}
                {blunders.size > 0 && (
                  <span className="flex h-5 items-center" data-testid="turn-blunders">
                    {worst !== undefined && <BlunderMark severity={worst} />}
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
