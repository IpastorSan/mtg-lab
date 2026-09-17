import type { CardSummary } from '@mtg-lab/cards';
import Image from 'next/image';
import Link from 'next/link';

import { ManaCost } from '@/components/catalogue/mana-cost';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card';
import { washStyle } from '@/lib/identity';

/** Scryfall's "normal" image. Fixed, so the hover card never reflows. */
const CARD_WIDTH = 488;
const CARD_HEIGHT = 680;

/**
 * One card in the grid, set as a card is set: name, type line, rules, and the
 * numbers that matter at the bottom.
 *
 * The tile is text, not art. Three reasons, in order of how much they matter.
 * Colour identity has to be said with the wash bleeding in from the binding edge
 * (§ 2.1 of the brief), and a wash may never sit over a Scryfall image (§ 0), so
 * a tile that *is* an image has nowhere to put the one gesture this design is
 * built on. Rules text is what a deck builder reads, and at grid scale printed
 * rules text is unreadable while 13px Spectral is not. And forty-eight hotlinked
 * images per page is forty-eight requests to somebody else's CDN for something
 * nobody asked to see yet.
 *
 * The real card is one hover away and the whole card is in the drawer — both
 * uncropped, unmodified and untinted, which is the only way we are allowed to
 * show them and, as it happens, the only way worth showing them.
 *
 * No `'use client'`: the only client thing here is Radix's HoverCard, which
 * carries its own. Leaving the tile on the server keeps forty-eight of these,
 * and the Card parts they are built from, out of the browser's bundle and out of
 * hydration.
 */
export function CardTile({ card, href }: { card: CardSummary; href: string }) {
  return (
    <HoverCard openDelay={260} closeDelay={80}>
      <HoverCardTrigger asChild>
        <Link
          href={href}
          scroll={false}
          data-testid="card-tile"
          data-card-name={card.name}
          className="block h-full rounded-card"
        >
          <Card interactive style={washStyle(card.colorIdentity)} className="identity-wash h-full">
            <CardHeader>
              <div className="flex items-start justify-between gap-2">
                <CardTitle>{card.name}</CardTitle>
                <ManaCost cost={card.manaCost} className="mt-1 shrink-0" />
              </div>
              <CardDescription>{card.typeLine}</CardDescription>
            </CardHeader>

            {card.oracleText !== '' && (
              <CardContent className="text-sm whitespace-pre-line">
                {/* Four lines is what a 268px tile holds at 13px, which is what
                    the grid's column width was chosen for. */}
                <span className="line-clamp-4">{card.oracleText}</span>
              </CardContent>
            )}

            {/* The two things the printed card cannot tell you: what it costs
                to make one, and whether you already have it. */}
            <CardFooter>
              <span className="capitalize">{card.rarityBest} wildcard</span>
              {card.owned > 0 && <span className="text-foreground">{card.owned} owned</span>}
            </CardFooter>
          </Card>
        </Link>
      </HoverCardTrigger>

      {/* The printed card, once, on demand: hotlinked from Scryfall at full
          fidelity, never cropped and never touched by the theme. */}
      <HoverCardContent side="right" align="start" className="w-64 p-1.5">
        {card.imageNormal === null ? (
          <p className="text-muted-foreground p-2 text-sm">Scryfall has no image for this card.</p>
        ) : (
          <Image
            src={card.imageNormal}
            alt={card.name}
            width={CARD_WIDTH}
            height={CARD_HEIGHT}
            sizes="244px"
            className="h-auto w-full rounded-[4.75%]"
          />
        )}
      </HoverCardContent>
    </HoverCard>
  );
}
