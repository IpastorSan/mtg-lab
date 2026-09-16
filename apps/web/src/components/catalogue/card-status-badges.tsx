import type { CardSummary } from '@mtg-lab/cards';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';

/**
 * The two things about a card the printed card cannot tell you: what it costs
 * to make one, and whether you already have it. The hover and the drawer both
 * answer them, and they should answer them the same way.
 *
 * Outline, always, and never interactive: a badge here states a fact. The things
 * you can press are in the rail, and they look like pills of pigment.
 */
export function CardStatusBadges({
  card,
  className,
  children,
}: {
  card: CardSummary;
  className?: string;
  /** Extra badges — the drawer adds legality, which the grid has filtered by. */
  children?: React.ReactNode;
}) {
  return (
    <div className={cn('flex flex-wrap items-center gap-1.5', className)}>
      <Badge>
        <span className="capitalize">{card.rarityBest}</span> wildcard
      </Badge>
      {children}
      <Badge variant={card.owned > 0 ? 'secondary' : 'outline'}>
        {card.owned > 0 ? `${String(card.owned)} owned` : 'Not owned'}
      </Badge>
    </div>
  );
}
