'use client';

import { CardChip } from '@/components/replay/card-chip';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import type { Board, ObjectState } from '@/lib/replay/board';
import { signed, type CardLookup, type Namer } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

/** A zone kept face up beside the board: its count, and its cards on hover. */
function ZoneCount({ label, ids, names }: { label: string; ids: readonly number[]; names: Namer }) {
  const count = (
    <span className="flex items-baseline gap-1.5">
      <span className="eyebrow">{label}</span>
      <span className="font-data text-sm tabular-nums">{ids.length}</span>
    </span>
  );
  if (ids.length === 0) return <span className="opacity-70">{count}</span>;
  return (
    <HoverCard openDelay={120} closeDelay={60}>
      <HoverCardTrigger asChild>
        <button
          type="button"
          data-testid={`zone-${label.toLowerCase()}`}
          className="hover:text-foreground underline decoration-dotted underline-offset-4"
        >
          {count}
        </button>
      </HoverCardTrigger>
      <HoverCardContent side="bottom" align="start" className="w-60">
        <p className="eyebrow mb-1.5">{label}, oldest first</p>
        <ol className="max-h-64 space-y-0.5 overflow-y-auto text-sm">
          {ids.map((id) => (
            <li key={id}>{names.card(id)}</li>
          ))}
        </ol>
      </HoverCardContent>
    </HoverCard>
  );
}

function isLand(object: ObjectState, cards: CardLookup): boolean {
  return (
    object.card !== null &&
    object.kind === 'card' &&
    /\bLand\b/.test(cards[object.card]?.typeLine ?? '')
  );
}

/** A row of tiles, with what is attached to each folded under it. */
function Row({
  objects,
  board,
  cards,
  names,
  label,
  empty,
}: {
  objects: readonly ObjectState[];
  board: Board;
  cards: CardLookup;
  names: Namer;
  label: string;
  empty: string;
}) {
  return (
    <div aria-label={label} role="group">
      {objects.length === 0 ? (
        <p className="text-muted-foreground/70 flex h-9 items-center text-sm italic">{empty}</p>
      ) : (
        <div className="flex flex-wrap items-start gap-2">
          {objects.map((object) => (
            <CardChip
              key={object.id}
              object={object}
              name={names.card(object.id)}
              info={object.card === null ? undefined : cards[object.card]}
              attachments={board.battlefield
                .filter((id) => board.objects.get(id)?.attachedTo === object.id)
                .map((id) => names.card(id))}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * One side of the table. The top seat is drawn mirrored — hand at the edge,
 * lands, then creatures facing the middle — so the two armies meet across the
 * turn bar the way they do across a real table.
 */
export function SeatBoard({
  seat,
  board,
  cards,
  names,
  pilot,
  lifeBefore,
  mirrored,
}: {
  seat: number;
  board: Board;
  cards: CardLookup;
  names: Namer;
  pilot: string;
  /** Life when the decision was asked, to show what this decision changed. */
  lifeBefore: number;
  mirrored: boolean;
}) {
  const state = board.seats[seat];
  const life = state?.life ?? 0;
  const delta = life - lifeBefore;
  const mine = board.battlefield
    .map((id) => board.objects.get(id))
    .filter(
      (object): object is ObjectState =>
        object !== undefined && object.controller === seat && object.attachedTo === null,
    );
  const lands = mine.filter((object) => isLand(object, cards));
  const others = mine.filter((object) => !isLand(object, cards));
  const hand = (board.hands[seat] ?? [])
    .map((id) => board.objects.get(id))
    .filter((object): object is ObjectState => object !== undefined);
  const exile = board.exile.filter((id) => board.objects.get(id)?.owner === seat);

  const header = (
    <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
      <div className="min-w-0">
        <p className="eyebrow">
          Seat {seat + 1} · {pilot}
          {board.active === seat && board.turn > 0 && (
            <span className="text-foreground"> · active</span>
          )}
        </p>
        <h2 className="truncate text-xl">{names.seat(seat)}</h2>
      </div>
      <div className="text-muted-foreground flex items-baseline gap-4">
        <ZoneCount label="Library" ids={board.libraries[seat] ?? []} names={names} />
        <ZoneCount label="Graveyard" ids={board.graveyards[seat] ?? []} names={names} />
        <ZoneCount label="Exile" ids={exile} names={names} />
        <p
          className="flex items-baseline gap-2"
          data-testid={`life-${String(seat)}`}
          data-life={life}
        >
          <span className="eyebrow">Life</span>
          <span
            className={cn(
              'font-display text-3xl leading-none tabular-nums',
              state?.lost === true ? 'text-destructive line-through' : 'text-foreground',
            )}
          >
            {life}
          </span>
          <span
            className={cn(
              'font-data w-7 text-xs tabular-nums',
              delta < 0 ? 'text-destructive' : 'text-foreground',
            )}
          >
            {delta === 0 ? '' : signed(delta)}
          </span>
        </p>
      </div>
    </div>
  );

  const handRow = (
    <div className="border-border/70 rounded-sm border border-dashed px-2 pt-2">
      <p className="eyebrow mb-1.5">Hand · {hand.length}</p>
      <Row
        objects={hand}
        board={board}
        cards={cards}
        names={names}
        label={`${names.seat(seat)} hand`}
        empty="No cards in hand"
      />
    </div>
  );
  const creatures = (
    <Row
      objects={others}
      board={board}
      cards={cards}
      names={names}
      label={`${names.seat(seat)} creatures and other permanents`}
      empty="No creatures"
    />
  );
  const landRow = (
    <Row
      objects={lands}
      board={board}
      cards={cards}
      names={names}
      label={`${names.seat(seat)} lands`}
      empty="No lands"
    />
  );

  return (
    <section
      data-testid={`seat-${String(seat)}`}
      aria-label={`Seat ${String(seat + 1)}, ${names.seat(seat)}`}
      className="space-y-3"
    >
      {header}
      {mirrored ? (
        <>
          {handRow}
          {landRow}
          {creatures}
        </>
      ) : (
        <>
          {creatures}
          {landRow}
          {handRow}
        </>
      )}
    </section>
  );
}
