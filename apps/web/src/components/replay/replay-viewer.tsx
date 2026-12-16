'use client';

import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { Frame as Panel } from '@/components/codex/frame';
import { BadgeScreen } from '@/components/replay/badge-screen';
import { ChronicleLog } from '@/components/replay/chronicle-log';
import { LifePad } from '@/components/replay/life-pad';
import { BlunderMark, IntentIcon } from '@/components/replay/marks';
import { SeatBoard } from '@/components/replay/seat-board';
import { Button } from '@/components/ui/button';
import {
  blundersOf,
  SEVERITY_LABELS,
  worse,
  type GameReview,
  type Review,
  type Severity,
} from '@/lib/replay/annotations';
import { boardAt, type Board } from '@/lib/replay/board';
import {
  costText,
  describeAnswer,
  describeEvent,
  namer,
  REQUEST_LABELS,
  type CardLookup,
  type Namer,
} from '@/lib/replay/describe';
import { pilotsOf, type GameFile } from '@/lib/replay/game-file';
import { INTENT_INFO, intentOf, type Intent } from '@/lib/replay/intent';
import {
  buildTimeline,
  FRAME_PARAM,
  frameForTurn,
  PHASES,
  STEP_LABELS,
  type Frame,
} from '@/lib/replay/timeline';
import { cn } from '@/lib/utils';

import './chronicle.css';

/** Where in the turn the table is: the five phases, the current one marked, and its step. */
function TurnBar({ board }: { board: Board }) {
  const current = PHASES.findIndex(
    (phase) => board.step !== null && phase.steps.includes(board.step),
  );
  return (
    <Panel
      weight="hairline"
      data-testid="turn-bar"
      className="frame-card flex flex-wrap items-baseline gap-x-6 gap-y-1 px-4 py-2"
    >
      <p className="font-display text-lg">
        {board.turn === 0 ? 'Opening hands' : `Turn ${String(board.turn)}`}
      </p>
      {board.turn > 0 && (
        <ol className="flex flex-wrap items-baseline gap-x-4" aria-label="Phases">
          {PHASES.map((phase, index) => (
            <li
              key={`${phase.label}-${String(index)}`}
              aria-current={index === current ? 'step' : undefined}
              className={cn(
                'eyebrow border-b-2 pb-0.5',
                index === current ? 'text-foreground border-primary' : 'border-transparent',
              )}
            >
              {phase.label}
            </li>
          ))}
        </ol>
      )}
      {board.step !== null && (
        <p className="text-muted-foreground ms-auto text-sm" data-testid="step">
          {STEP_LABELS[board.step]}
        </p>
      )}
    </Panel>
  );
}

function Stack({ board, names }: { board: Board; names: Namer }) {
  const items = [...board.stack].reverse();
  return (
    <section aria-label="Stack" data-testid="stack" className="space-y-1.5">
      <h3 className="typeline eyebrow">
        <span>Stack</span>
        <span className="font-data order-last">{items.length}</span>
      </h3>
      {items.length === 0 ? (
        <p className="text-muted-foreground text-sm italic">Empty</p>
      ) : (
        <ol className="space-y-1">
          {items.map((id, index) => {
            const object = board.objects.get(id);
            return (
              <li key={id} className="flex items-baseline justify-between gap-2 text-sm">
                <span className={cn(index === 0 && 'text-foreground')}>
                  {names.card(id)}
                  {index === 0 && <span className="eyebrow ms-2">top</span>}
                </span>
                <span className="text-muted-foreground shrink-0 text-xs">
                  {object === undefined ? '' : names.seat(object.controller)}
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

/** What the reviewer said about the open decision: the blunder in full, or that it found none. */
function ReviewNote({ review, model }: { review: Review; model: string }) {
  const { blunder } = review;
  if (blunder === null) {
    return (
      <p className="text-muted-foreground text-sm" data-testid="decision-review" data-severity="">
        Reviewed by {model}: no blunder found.
      </p>
    );
  }
  return (
    <div
      className="border-destructive space-y-2 border-s-2 ps-3"
      data-testid="decision-review"
      data-severity={blunder.severity}
    >
      <p className="flex items-center gap-2">
        <BlunderMark severity={blunder.severity} />
        <span className="font-display">{SEVERITY_LABELS[blunder.severity]}</span>
      </p>
      <p className="text-sm">{blunder.description}</p>
      <dl className="space-y-1.5 text-sm">
        <div>
          <dt className="eyebrow">Took</dt>
          <dd>{blunder.actionTaken}</dd>
        </div>
        <div>
          <dt className="eyebrow">Better</dt>
          <dd data-testid="better-line">{blunder.betterLine}</dd>
        </div>
      </dl>
      <p className="text-muted-foreground text-xs">Reviewed by {model}</p>
    </div>
  );
}

function DecisionPanel({
  frame,
  total,
  names,
  pilot,
  review,
  painted,
}: {
  frame: Frame;
  total: number;
  names: Namer;
  pilot: string;
  review: GameReview | null;
  painted: ReadonlySet<Intent>;
}) {
  const intent = intentOf(frame.decision);
  const reviewed = review?.byDecision.get(frame.index);
  return (
    <section aria-label="Decision" data-testid="decision" className="space-y-3">
      <h3 className="typeline eyebrow">
        <span>Decision</span>
        <span className="font-data order-last" data-testid="decision-position">
          {frame.index + 1} / {total}
        </span>
      </h3>
      <div className="space-y-1">
        <p className="text-muted-foreground text-sm">
          {names.seat(frame.player)} was asked
          {frame.turn > 0 && (
            <>
              {' '}
              on turn {frame.turn}
              {frame.step !== null && <>, {STEP_LABELS[frame.step].toLowerCase()}</>}
            </>
          )}
        </p>
        <p className="flex items-center gap-2.5">
          <IntentIcon
            intent={intent}
            painted={painted.has(intent)}
            className="[--intent-size:2rem]"
          />
          <span className="font-display text-xl" data-testid="decision-kind">
            {REQUEST_LABELS[frame.decision.kind]}
          </span>
          <span className="sr-only">, {INTENT_INFO[intent].label}</span>
        </p>
      </div>
      <div className="space-y-1">
        <p className="eyebrow">Answered</p>
        <p className="text-base" data-testid="decision-answer">
          {describeAnswer(frame.decision, names)}
        </p>
        {!frame.anchored && (
          <p className="text-muted-foreground text-xs">
            This answer leaves no event of its own, so it is placed right after the one before it.
          </p>
        )}
      </div>
      {reviewed !== undefined && <ReviewNote review={reviewed} model={review?.model ?? ''} />}
      <div className="space-y-1" data-testid="pilot">
        <p className="eyebrow">Pilot</p>
        {frame.pilot === null ? (
          <p className="text-muted-foreground text-sm">{pilot}, no model call</p>
        ) : (
          <dl className="font-data grid grid-cols-[auto_1fr] gap-x-3 text-xs">
            <dt className="text-muted-foreground">model</dt>
            <dd>{frame.pilot.model}</dd>
            <dt className="text-muted-foreground">latency</dt>
            <dd>{(frame.pilot.latencyMs / 1000).toFixed(2)} s</dd>
            <dt className="text-muted-foreground">cost</dt>
            <dd>{costText(frame.pilot.costUsd)}</dd>
          </dl>
        )}
      </div>
    </section>
  );
}

/** What happened between this question and the next one, in words. */
function Aftermath({ game, frame, names }: { game: GameFile; frame: Frame; names: Namer }) {
  const lines = game.events
    .slice(frame.start, frame.end)
    .map((event) => describeEvent(event, names))
    .filter((line) => line !== null);
  return (
    <section aria-label="What followed" className="space-y-1.5">
      <h3 className="typeline eyebrow">
        <span>Then</span>
        <span className="font-data order-last">{lines.length}</span>
      </h3>
      {lines.length === 0 ? (
        <p className="text-muted-foreground text-sm italic">Nothing else happened</p>
      ) : (
        <ol className="max-h-72 space-y-0.5 overflow-y-auto text-sm" data-testid="aftermath">
          {lines.map((line, index) => (
            <li key={`${String(index)}-${line}`}>{line}</li>
          ))}
        </ol>
      )}
    </section>
  );
}

/** Every blunder in a reviewed game, as a list that opens each one. */
function BlunderList({
  blunders,
  current,
  names,
  onPick,
}: {
  blunders: ReturnType<typeof blundersOf>;
  current: number;
  names: Namer;
  onPick: (index: number) => void;
}) {
  return (
    <section aria-label="Blunders" className="space-y-1.5" data-testid="blunder-list">
      <h3 className="typeline eyebrow">
        <span>Blunders</span>
        <span className="font-data order-last">{blunders.length}</span>
      </h3>
      <ol className="space-y-px">
        {blunders.map(({ decision, seat, blunder }) => (
          <li key={decision}>
            <button
              type="button"
              onClick={() => onPick(decision)}
              aria-current={decision === current ? 'step' : undefined}
              data-testid="blunder-link"
              data-index={decision}
              className="chronicle-entry"
            >
              <BlunderMark severity={blunder.severity} />
              <span className="min-w-0 flex-1 truncate">{names.seat(seat)}</span>
              <span className="font-data text-xs">#{decision + 1}</span>
            </button>
          </li>
        ))}
      </ol>
    </section>
  );
}

const NO_ART: readonly Intent[] = [];

/**
 * A recorded game, played back one decision at a time, as a battle chronicle:
 * both seats' tables in frames over the land with their life as gems, the turn
 * and phase, the stack, the question each seat was asked with the answer it
 * gave, and the turn's decisions as a log with an intent token each. ← and →
 * step through the decisions; the life pad above jumps to a turn. The last
 * decision opens the end-of-game screen with the game's badges.
 *
 * With a review (`arena annotate`'s, joined on the server by `readReplay`),
 * its blunders are marked on the turns, in the log and on the decision panel;
 * without one, none of that is drawn.
 *
 * Everything else is worked out here in the browser from the file itself
 * (`lib/replay/board.ts` says why not from the engine): the timeline once,
 * then the table at the chosen decision, folded from the events up to it.
 */
export function ReplayViewer({
  game,
  cards,
  initialFrame = 0,
  review = null,
  intentArt = NO_ART,
}: {
  game: GameFile;
  cards: CardLookup;
  initialFrame?: number;
  review?: GameReview | null;
  /** The intents whose painted icon the art manifest lists (`intentArt()`). */
  intentArt?: readonly Intent[];
}) {
  const timeline = useMemo(() => buildTimeline(game), [game]);
  const blunders = useMemo(() => blundersOf(review), [review]);
  const turnBlunders = useMemo(() => {
    const worst = new Map<number, Severity>();
    for (const { decision, blunder } of blunders) {
      const turn = timeline.frames[decision]?.turn;
      if (turn !== undefined) {
        worst.set(turn, worse(worst.get(turn), blunder.severity));
      }
    }
    return worst;
  }, [blunders, timeline]);
  const painted = useMemo(() => new Set(intentArt), [intentArt]);
  const last = Math.max(0, timeline.frames.length - 1);
  const [index, setIndex] = useState(() => Math.min(Math.max(0, initialFrame), last));
  const frame = timeline.frames[index];
  const turn = frame?.turn;
  const turnFrames = useMemo(
    () => timeline.frames.filter((it) => it.turn === turn),
    [timeline, turn],
  );

  const board = useMemo(() => boardAt(game, frame?.end ?? game.events.length), [game, frame]);
  const seatNames = useMemo(() => game.decks.map((deck) => deck.name), [game]);
  const names = namer(board, cards, seatNames);
  // The log names cards made after the open decision, so it reads the finished game.
  const finalNames = useMemo(
    () => namer(boardAt(game, game.events.length), cards, seatNames),
    [game, cards, seatNames],
  );
  const pilots = pilotsOf(game);

  const go = useCallback((next: number) => setIndex(Math.min(Math.max(0, next), last)), [last]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      const { target } = event;
      if (
        target instanceof Element &&
        target.closest('input, textarea, select, [contenteditable="true"]') !== null
      ) {
        return;
      }
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        setIndex((current) => Math.min(current + 1, last));
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        setIndex((current) => Math.max(current - 1, 0));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [last]);

  // The position rides in the URL without a navigation, so a reload or a pasted
  // link opens the same decision.
  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set(FRAME_PARAM, String(index + 1));
    window.history.replaceState(window.history.state, '', url);
  }, [index]);

  if (frame === undefined) {
    return <p className="text-muted-foreground">This game has no decisions to step through.</p>;
  }

  const [top, bottom] = game.decks.length > 1 ? [1, 0] : [null, 0];
  return (
    <div className="space-y-5" data-testid="replay-viewer" data-frame={index}>
      <Panel weight="panel" className="frame-card px-4 pt-3 pb-1">
        <LifePad
          turns={timeline.turns}
          seats={seatNames}
          current={frame.turn}
          onTurn={(turn) => go(frameForTurn(timeline, turn))}
          blunders={turnBlunders}
        />
      </Panel>

      <div className="grid gap-x-6 gap-y-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-4">
          {index === last && <BadgeScreen game={game} review={review} />}
          {top !== null && (
            <SeatBoard
              seat={top}
              board={board}
              cards={cards}
              names={names}
              pilot={pilots[top] ?? ''}
              lifeBefore={frame.lifeBefore[top] ?? 0}
              mirrored
            />
          )}
          <TurnBar board={board} />
          <SeatBoard
            seat={bottom}
            board={board}
            cards={cards}
            names={names}
            pilot={pilots[bottom] ?? ''}
            lifeBefore={frame.lifeBefore[bottom] ?? 0}
            mirrored={false}
          />
        </div>

        <aside className="space-y-4 lg:sticky lg:top-20 lg:self-start">
          <Panel weight="panel" className="frame-card space-y-5 p-4">
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                onClick={() => go(index - 1)}
                disabled={index === 0}
                data-testid="previous-decision"
              >
                <ChevronLeft aria-hidden />
                Previous
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => go(index + 1)}
                disabled={index === last}
                data-testid="next-decision"
              >
                Next
                <ChevronRight aria-hidden />
              </Button>
              <span className="text-muted-foreground ms-auto text-xs">
                <kbd className="font-data">←</kbd> <kbd className="font-data">→</kbd> step
              </span>
            </div>
            <label className="block space-y-1">
              <span className="sr-only">Decision</span>
              <input
                type="range"
                min={0}
                max={last}
                value={index}
                onChange={(event) => go(Number(event.target.value))}
                aria-label="Decision"
                className="accent-primary w-full"
              />
            </label>
            <DecisionPanel
              frame={frame}
              total={timeline.frames.length}
              names={names}
              pilot={pilots[frame.player] ?? 'unknown pilot'}
              review={review}
              painted={painted}
            />
          </Panel>
          <Panel weight="panel" className="frame-card space-y-5 p-4">
            <ChronicleLog
              frames={turnFrames}
              current={index}
              names={finalNames}
              review={review}
              painted={painted}
              onPick={go}
            />
            {blunders.length > 0 && (
              <BlunderList blunders={blunders} current={index} names={names} onPick={go} />
            )}
          </Panel>
          <Panel weight="panel" className="frame-card space-y-5 p-4">
            <Stack board={board} names={names} />
            <Aftermath game={game} frame={frame} names={names} />
          </Panel>
        </aside>
      </div>
    </div>
  );
}
