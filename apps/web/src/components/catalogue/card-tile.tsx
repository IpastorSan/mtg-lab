'use client';

import type { CardSummary } from '@mtg-lab/cards';
import Image from 'next/image';
import Link from 'next/link';

import { ManaCost } from '@/components/catalogue/mana-cost';
import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { Badge } from '@/components/ui/badge';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { catalogueHref, withParams } from '@/lib/catalogue-params';

/** Scryfall's "normal" image. Fixed, so the grid never reflows as art loads. */
const CARD_WIDTH = 488;
const CARD_HEIGHT = 680;

/**
 * One card in the grid: the printed card, and nothing on top of it.
 *
 * The image is the whole tile — uncropped, at Scryfall's own aspect ratio, with
 * the frame and the art doing the work a title and a type line would otherwise
 * have to. What the card *is* the reader already knows how to read; what they
 * cannot see is the text at this size, so that is what the hover card adds,
 * alongside the two things the printed card does not say: what it costs in
 * wildcards, and how many you own.
 */
export function CardTile({ card, priority = false }: { card: CardSummary; priority?: boolean }) {
  const { params } = useCatalogueParams();
  const href = catalogueHref(withParams(params, { card: card.oracleId }));

  return (
    <HoverCard openDelay={220} closeDelay={80}>
      <HoverCardTrigger asChild>
        <Link
          href={href}
          scroll={false}
          data-testid="card-tile"
          data-card-name={card.name}
          className="focus-visible:ring-ring group block rounded-[4.75%] focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:outline-none"
        >
          {card.imageNormal === null ? (
            <div className="bg-muted text-muted-foreground flex aspect-[488/680] items-center justify-center rounded-[4.75%] p-3 text-center text-xs">
              {card.name}
            </div>
          ) : (
            <Image
              src={card.imageNormal}
              alt={card.name}
              width={CARD_WIDTH}
              height={CARD_HEIGHT}
              sizes="(max-width: 640px) 45vw, (max-width: 1280px) 22vw, 15vw"
              // The first row is the largest paint on the page; the rest can
              // wait until the reader scrolls to them.
              priority={priority}
              className="h-auto w-full rounded-[4.75%] transition-transform duration-150 group-hover:-translate-y-0.5"
            />
          )}
        </Link>
      </HoverCardTrigger>
      <HoverCardContent side="right" align="start" className="w-80 space-y-2">
        <div className="flex items-start justify-between gap-2">
          <p className="text-sm leading-tight font-semibold">{card.name}</p>
          <ManaCost cost={card.manaCost} />
        </div>
        <p className="text-muted-foreground text-xs">{card.typeLine}</p>
        {card.oracleText !== '' && (
          <p className="text-xs leading-relaxed whitespace-pre-line">{card.oracleText}</p>
        )}
        <div className="flex items-center gap-2 pt-1">
          <Badge variant="outline">
            <span className="capitalize">{card.rarityBest}</span> wildcard
          </Badge>
          <Badge variant={card.owned > 0 ? 'secondary' : 'outline'}>
            {card.owned > 0 ? `${String(card.owned)} owned` : 'Not owned'}
          </Badge>
        </div>
      </HoverCardContent>
    </HoverCard>
  );
}
