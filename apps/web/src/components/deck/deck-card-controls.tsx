'use client';

import { MinusIcon, PlusIcon } from 'lucide-react';

import { useDeck } from '@/components/deck/deck-provider';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { DeckCard } from '@/lib/deck-view';

/**
 * How many copies of a card the open deck holds, on its tile. Nothing at all
 * when it holds none, so the grid only marks what is in the deck.
 */
export function InDeckCount({ oracleId }: { oracleId: string }) {
  const count = useDeck().countOf(oracleId);
  if (count === 0) return null;
  return (
    <Badge variant="secondary" data-testid="in-deck-count">
      {count} in deck
    </Badge>
  );
}

/** `−` and `+` for one card: the drawer's and every deck line's. */
export function CountStepper({
  card,
  variant = 'outline',
  size = 'icon-sm',
}: {
  card: DeckCard;
  variant?: 'outline' | 'ghost';
  size?: 'icon-sm' | 'icon-xs';
}) {
  const { change } = useDeck();
  return (
    <>
      <Button
        variant={variant}
        size={size}
        aria-label={`Remove a copy of ${card.name}`}
        onClick={() => {
          change(card, -1);
        }}
      >
        <MinusIcon />
      </Button>
      <Button
        variant={variant}
        size={size}
        aria-label={`Add a copy of ${card.name}`}
        onClick={() => {
          change(card, 1);
        }}
      >
        <PlusIcon />
      </Button>
    </>
  );
}

/**
 * The drawer's half of the deck panel (brief § 5.1): `Add to deck`, and once
 * the card is in, its count with `−` and `+` beside it. A starter deck is read,
 * never edited, so with one open the button says why it will not work.
 */
export function DeckCardControls({ card }: { card: DeckCard | null }) {
  const { deck, countOf, change } = useDeck();
  const readOnly = deck?.readOnly ?? false;
  const count = card === null ? 0 : countOf(card.oracleId);

  return (
    <div className="space-y-2">
      <Button
        className="w-full"
        disabled={card === null || readOnly}
        data-testid="add-to-deck"
        onClick={() => {
          if (card !== null) change(card, 1);
        }}
      >
        <PlusIcon />
        Add to deck
      </Button>
      {readOnly && (
        <p className="text-muted-foreground text-sm">
          The open deck is a starter, which is read-only. Duplicate it from the deck panel to edit
          it.
        </p>
      )}
      {card !== null && !readOnly && count > 0 && (
        <div className="flex items-center justify-between gap-2">
          <span className="font-data text-sm" data-testid="drawer-deck-count">
            {count} in deck
          </span>
          <span className="flex gap-1">
            <CountStepper card={card} />
          </span>
        </div>
      )}
    </div>
  );
}
