import type { CardSummary } from '@mtg-lab/cards';
import Image from 'next/image';

import { CardTileLink } from '@/components/catalogue/card-tile-link';
import { HitRanksLine } from '@/components/catalogue/hit-ranks';
import { ManaCost } from '@/components/catalogue/mana-cost';
import { RarityGem } from '@/components/catalogue/rarity-gem';
import { InDeckCount } from '@/components/deck/deck-card-controls';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { washStyle } from '@/lib/identity';
import type { HitRanks } from '@/lib/search';

/** Scryfall's "normal" image. Fixed, so the hover card never reflows. */
const CARD_WIDTH = 488;
const CARD_HEIGHT = 680;

/**
 * One card in the grid, in whichever of the two views is on: the text tile, or
 * the card's own art.
 *
 * **The text tile is the default, and it is text on purpose.** Colour identity
 * has to be said with the wash bleeding in from the binding edge (§ 2.1 of the
 * brief), and a wash may never sit over a Scryfall image (§ 0). Rules text is
 * what a deck builder reads, and at grid scale printed rules text is unreadable
 * while 13px Spectral is not. The real card is one hover away and the whole card
 * is in the drawer — both uncropped, unmodified and untinted, which is the only
 * way we are allowed to show them and, as it happens, the only way worth
 * showing them.
 *
 * **The art view is for the other kind of looking**, and it keeps every one of
 * those rules. The image is Scryfall's `normal` at its own aspect ratio with
 * nothing over it and no `filter` on it; the identity wash moves off the art
 * entirely and becomes a stripe down the tile's binding edge, outside the image,
 * where it says exactly what it says on a text tile. The name and the cost go in
 * a caption underneath, because a caption is the one place text may go without
 * touching the picture.
 *
 * Both panes are in the HTML and CSS chooses between them (`lib/view.ts`). That
 * is what makes the switch free and the cold load flash-free — the view is
 * resolved before the first paint, like the theme — and it costs no requests: a
 * lazy image inside a `display: none` subtree is never in a viewport, so no
 * browser fetches it. `e2e/catalogue.spec.ts` holds that to it, because the
 * whole argument for text tiles rests on it.
 *
 * No `'use client'`: the link and its hover card carry their own
 * (`card-tile-link.tsx`, which says why they are a component at all). Leaving
 * the tile itself on the server keeps forty-eight of these, and the Card parts
 * they are built from, out of the browser's bundle and out of hydration.
 */
export function CardTile({
  card,
  href,
  ranks,
}: {
  card: CardSummary;
  href: string;
  /** Where a search put it, shown under the tile; absent unless asked for. */
  ranks?: HitRanks | undefined;
}) {
  return (
    <CardTileLink
      href={href}
      name={card.name}
      /* The wash rides on the link and both panes inherit it: `--ident-bg` is a
         custom property, so one copy on the tile's root says the same thing to
         the text tile's bleed and to the art tile's stripe. */
      wash={washStyle(card.colorIdentity)}
      preview={
        card.imageNormal === null ? (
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
        )
      }
    >
      <Card
        data-card-pane="text"
        interactive
        className="identity-wash inventory-slot h-full art:hidden"
      >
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

        {/* The two things the printed card cannot tell you: what it costs to
            make one — its tier, as an inventory marks one, with a small stone
            beside the words — and how many you already have, as a stack count. */}
        <CardFooter className="flex-wrap items-center">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <RarityGem rarity={card.rarityBest} />
            <span className="capitalize">{card.rarityBest} wildcard</span>
          </span>
          {card.owned > 0 && <OwnedCount owned={card.owned} />}
          <InDeckCount oracleId={card.oracleId} />
        </CardFooter>
        {ranks !== undefined && (
          <CardFooter className="mt-0 pt-0">
            <HitRanksLine ranks={ranks} />
          </CardFooter>
        )}
      </Card>

      <figure data-card-pane="art" className="hidden gap-2 art:flex">
        {/* The signature, kept off the art: pigment down the binding edge of the
            tile, in the gutter beside the image rather than over it. */}
        <span aria-hidden className="identity-stripe" />

        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          {card.imageNormal === null ? (
            <p className="border-border text-muted-foreground flex aspect-[488/680] items-center justify-center rounded-[4.75%] border border-dashed p-3 text-center text-xs">
              Scryfall has no image for this card.
            </p>
          ) : (
            /* `alt=""` because the caption directly under it is the text
               alternative — with both, a screen reader reads the card's name
               twice and says nothing more for it. */
            <Image
              src={card.imageNormal}
              alt=""
              data-testid="card-art"
              width={CARD_WIDTH}
              height={CARD_HEIGHT}
              loading="lazy"
              className="h-auto w-full rounded-[4.75%]"
            />
          )}

          <figcaption className="space-y-1">
            <span className="flex items-baseline justify-between gap-2">
              <span className="truncate text-sm">{card.name}</span>
              <ManaCost cost={card.manaCost} className="shrink-0" />
            </span>
            {/* Tier and stack under the caption, never on the picture. */}
            <span className="flex items-center gap-2 text-xs">
              <RarityGem rarity={card.rarityBest} label={`${card.rarityBest} wildcard`} />
              {card.owned > 0 && <OwnedCount owned={card.owned} />}
              <InDeckCount oracleId={card.oracleId} />
            </span>
          </figcaption>
          {ranks !== undefined && <HitRanksLine ranks={ranks} />}
        </div>
      </figure>
    </CardTileLink>
  );
}

/** Copies held, as an inventory prints a stack: a small plate with the number. */
function OwnedCount({ owned }: { owned: number }) {
  return (
    <span className="stack-count font-data text-xs whitespace-nowrap" data-testid="owned-count">
      {owned} owned
    </span>
  );
}
