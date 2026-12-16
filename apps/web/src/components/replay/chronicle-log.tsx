'use client';

import { useEffect, useRef } from 'react';

import { BlunderMark, IntentIcon } from '@/components/replay/marks';
import type { GameReview } from '@/lib/replay/annotations';
import { describeAnswer, type Namer } from '@/lib/replay/describe';
import { intentOf, type Intent } from '@/lib/replay/intent';
import type { Frame } from '@/lib/replay/timeline';
import { cn } from '@/lib/utils';

/**
 * The turn as a battle log: every decision asked in it, in order, each with
 * its intent's token, who answered, the answer and — in a reviewed game — the
 * blunder mark. The open decision is lit and kept in view; a click on a line
 * opens it.
 *
 * `names` is the namer of the finished game, so a line can name a card that
 * was made after the open decision.
 */
export function ChronicleLog({
  frames,
  current,
  names,
  review,
  painted,
  onPick,
}: {
  frames: readonly Frame[];
  current: number;
  names: Namer;
  review: GameReview | null;
  painted: ReadonlySet<Intent>;
  onPick: (index: number) => void;
}) {
  const listRef = useRef<HTMLOListElement>(null);

  // Scroll the log, not the page, to the open line.
  useEffect(() => {
    const list = listRef.current;
    const line = list?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!list || !line) return;
    const top = line.offsetTop - list.offsetTop;
    if (top < list.scrollTop || top + line.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = top - list.clientHeight / 2;
    }
  }, [current]);

  return (
    <section aria-label="Chronicle" className="space-y-1.5">
      <h3 className="typeline eyebrow">
        <span>Chronicle</span>
        <span className="font-data order-last">{frames.length}</span>
      </h3>
      <ol
        ref={listRef}
        className="relative max-h-80 space-y-px overflow-y-auto"
        data-testid="chronicle"
      >
        {frames.map((frame) => {
          const intent = intentOf(frame.decision);
          const blunder = review?.byDecision.get(frame.index)?.blunder ?? null;
          const open = frame.index === current;
          return (
            <li key={frame.index}>
              <button
                type="button"
                onClick={() => onPick(frame.index)}
                aria-current={open ? 'step' : undefined}
                data-testid="chronicle-entry"
                data-index={frame.index}
                data-severity={blunder?.severity}
                className="chronicle-entry"
              >
                <IntentIcon intent={intent} painted={painted.has(intent)} />
                <span className="min-w-0 flex-1">
                  {/* On the lit line the seat takes the line's own colour: muted
                      grey is only measured against the panel. */}
                  <span className={cn('me-1.5 text-xs', !open && 'text-muted-foreground')}>
                    {names.seat(frame.player)}
                  </span>
                  <span className="break-words">{describeAnswer(frame.decision, names)}</span>
                </span>
                {blunder !== null && <BlunderMark severity={blunder.severity} />}
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
