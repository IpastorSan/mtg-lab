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
  const count = useDeck()?.countOf(oracleId) ?? 0;
  if (count === 0) return null;
  return (
    <Badge variant="secondary" data-testid="in-deck-count">
      {count} in deck
    </Badge>
  );
}

/**
 * The drawer's half of the deck panel (brief § 5.1): `Add to deck`, and once
 * the card is in, its count with `−` and `+` beside it. A starter deck is read,
 * never edited, so with one open the button says why it will not work.
 */
export function DeckCardControls({ card }: { card: DeckCard | null }) {
  const context = useDeck();
  const readOnly = context?.deck?.readOnly ?? false;
  const count = card === null ? 0 : (context?.countOf(card.oracleId) ?? 0);
  const enabled = card !== null && context !== null && !readOnly;

  return (
    <div className="space-y-2">
      <Button
        className="w-full"
        disabled={!enabled}
        data-testid="add-to-deck"
        onClick={() => {
          if (enabled) context.change(card, 1);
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
      {enabled && count > 0 && (
        <div className="flex items-center justify-between gap-2">
          <span className="font-data text-sm" data-testid="drawer-deck-count">
            {count} in deck
          </span>
          <span className="flex gap-1">
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={`Remove a copy of ${card.name}`}
              onClick={() => {
                context.change(card, -1);
              }}
            >
              <MinusIcon />
            </Button>
            <Button
              variant="outline"
              size="icon-sm"
              aria-label={`Add a copy of ${card.name}`}
              onClick={() => {
                context.change(card, 1);
              }}
            >
              <PlusIcon />
            </Button>
          </span>
        </div>
      )}
    </div>
  );
}
