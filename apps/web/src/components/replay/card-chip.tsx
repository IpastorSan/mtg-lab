'use client';

import Image from 'next/image';

import { ManaCost } from '@/components/catalogue/mana-cost';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { washStyle } from '@/lib/identity';
import type { ObjectState } from '@/lib/replay/board';
import { netPlusOnes, otherCounters, signed, statsOf, type CardInfo } from '@/lib/replay/describe';
import { cn } from '@/lib/utils';

/** Scryfall's "normal" image size, as the catalogue uses it. */
const CARD_WIDTH = 488;
const CARD_HEIGHT = 680;

/**
 * One object on the table, as a small text tile: the catalogue's tile shrunk
 * to what a board needs — name, type, stats — with the identity wash as a
 * stripe down its binding edge and the printed card one hover away.
 *
 * A tapped permanent is turned sideways, which is what tapping is. The tile is
 * our own text, not a card image, so turning it breaks no rule (brief § 0).
 */
export function CardChip({
  object,
  name,
  info,
  attachments = [],
}: {
  object: ObjectState;
  name: string;
  info: CardInfo | undefined;
  /** Names of what is attached to it, listed under it. */
  attachments?: readonly string[];
}) {
  const stats = statsOf(info, object);
  const counters = otherCounters(object);
  const plusOnes = netPlusOnes(object);
  const typeLine =
    object.kind === 'token'
      ? 'Token'
      : object.kind === 'ability'
        ? 'Ability'
        : (info?.typeLine ?? '');

  const tile = (
    <button
      type="button"
      data-testid="replay-card"
      data-card-name={name}
      data-tapped={object.tapped ? 'true' : undefined}
      style={washStyle(info?.colorIdentity ?? [])}
      className={cn(
        'bg-card text-card-foreground papered flex h-[5.75rem] w-[7.25rem] shrink-0 overflow-hidden rounded-[6px] border text-left transition-[border-color] duration-120',
        'hover:border-foreground/40 focus-visible:outline-offset-2',
        object.attacking && 'border-primary shadow-[inset_0_0_0_1px_var(--primary)]',
        object.blocking && 'border-foreground/60',
      )}
    >
      <span aria-hidden className="identity-stripe" />
      <span className="flex min-w-0 flex-1 flex-col py-1.5 pe-1.5">
        <span className="line-clamp-2 text-[13px] leading-tight">{name}</span>
        <span className="text-muted-foreground mt-0.5 truncate text-[11px] leading-tight">
          {typeLine}
        </span>
        <span className="mt-auto flex items-end justify-between gap-1">
          <span className="font-data text-muted-foreground flex flex-wrap gap-x-1 text-[10px] leading-tight">
            {plusOnes !== 0 && <span>{signed(plusOnes)}</span>}
            {counters.map(([kind, count]) => (
              <span key={kind}>
                {kind}×{count}
              </span>
            ))}
            {object.damage > 0 && <span className="text-destructive">{object.damage} dmg</span>}
          </span>
          {stats !== null && (
            <span className="font-data text-foreground text-xs leading-none tabular-nums">
              {stats}
            </span>
          )}
        </span>
      </span>
    </button>
  );

  return (
    <div className="flex flex-col items-center gap-1">
      {/* A tapped tile turns in a square slot, so the row does not reflow. */}
      <div
        className={cn(
          'flex items-center justify-center',
          object.tapped ? 'size-[7.25rem]' : 'h-[5.75rem] w-[7.25rem]',
        )}
      >
        <HoverCard openDelay={200} closeDelay={60}>
          <HoverCardTrigger asChild>
            <div className={cn(object.tapped && 'rotate-90')}>{tile}</div>
          </HoverCardTrigger>
          <HoverCardContent side="top" className="w-56 p-1.5">
            {info?.image === null || info?.image === undefined ? (
              <div className="space-y-1 p-1.5">
                <p className="font-display text-base">{name}</p>
                {info !== undefined && <ManaCost cost={info.manaCost} />}
                <p className="text-muted-foreground text-xs">{typeLine}</p>
              </div>
            ) : (
              <Image
                src={info.image}
                alt={name}
                width={CARD_WIDTH}
                height={CARD_HEIGHT}
                sizes="216px"
                className="h-auto w-full rounded-[4.75%]"
              />
            )}
          </HoverCardContent>
        </HoverCard>
      </div>
      {(object.attacking || object.blocking || attachments.length > 0) && (
        <div className="w-[7.25rem] space-y-0.5 text-center">
          {object.attacking && <p className="eyebrow text-primary">Attacking</p>}
          {object.blocking && <p className="eyebrow text-foreground">Blocking</p>}
          {attachments.map((attached, index) => (
            <p
              key={`${attached}-${String(index)}`}
              className="text-muted-foreground truncate text-[11px]"
            >
              + {attached}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}
