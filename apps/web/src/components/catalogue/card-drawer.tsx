'use client';

import type { CardDetail } from '@mtg-lab/cards';
import { PlusIcon } from 'lucide-react';
import Image from 'next/image';

import { ManaCost } from '@/components/catalogue/mana-cost';
import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';

/**
 * Everything about one card, in a drawer over the grid.
 *
 * It opens from `?card=<oracle id>`, so a card is a link: the grid behind it
 * keeps its filters, Back closes it, and a card someone sends you opens with the
 * search that found it still in place.
 *
 * A double-faced card gets both faces, each with its own image, because the back
 * is half the card and the grid can only ever show the front.
 */
export function CardDrawer({ card }: { card: CardDetail | null }) {
  const { update } = useCatalogueParams();

  return (
    <Sheet
      open={card !== null}
      onOpenChange={(open) => {
        if (!open) update({ card: null });
      }}
    >
      <SheetContent
        side="right"
        className="w-full gap-0 overflow-y-auto sm:max-w-md"
        data-testid="card-drawer"
      >
        {card !== null && (
          <>
            <SheetHeader>
              <SheetTitle className="flex items-start justify-between gap-3 pr-6">
                <span className="leading-tight">{card.name}</span>
                <ManaCost cost={card.manaCost} className="mt-0.5 shrink-0" />
              </SheetTitle>
              <SheetDescription>{card.typeLine}</SheetDescription>
            </SheetHeader>

            <div className="space-y-5 px-4 pb-8">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  <span className="capitalize">{card.rarityBest}</span> wildcard
                </Badge>
                <Badge variant={card.legalStandard ? 'secondary' : 'outline'}>
                  {card.legalStandard ? 'Standard legal' : 'Not Standard legal'}
                </Badge>
                <Badge variant={card.owned > 0 ? 'secondary' : 'outline'}>
                  {card.owned > 0 ? `${String(card.owned)} owned` : 'Not owned'}
                </Badge>
              </div>

              <Button
                className="w-full"
                disabled
                title="The deck panel arrives with MTG-41"
                data-testid="add-to-deck"
              >
                <PlusIcon />
                Add to deck
              </Button>

              {card.faces.map((face, index) => (
                <section key={face.name} className="space-y-2">
                  {card.faces.length > 1 && (
                    <h3 className="flex items-center justify-between gap-2 text-sm font-semibold">
                      <span>
                        {index === 0 ? 'Front' : 'Back'} · {face.name}
                      </span>
                      <ManaCost cost={face.manaCost} />
                    </h3>
                  )}
                  {face.image !== null && (
                    <Image
                      src={face.image}
                      alt={face.name}
                      width={488}
                      height={680}
                      className="h-auto w-full rounded-[4.75%]"
                    />
                  )}
                  <p className="text-muted-foreground text-xs">{face.typeLine}</p>
                  {face.oracleText !== '' && (
                    <p className="text-sm leading-relaxed whitespace-pre-line">{face.oracleText}</p>
                  )}
                  {(card.power !== null || card.loyalty !== null) && index === 0 && (
                    <p className="text-sm font-medium tabular-nums">
                      {card.power !== null
                        ? `${card.power}/${card.toughness ?? ''}`
                        : `Loyalty ${card.loyalty ?? ''}`}
                    </p>
                  )}
                </section>
              ))}

              <Separator />

              <section className="space-y-2">
                <h3 className="text-muted-foreground text-xs font-semibold tracking-wider uppercase">
                  Arena printings
                </h3>
                {card.printings.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    No Arena printing — the client does not ship this card.
                  </p>
                ) : (
                  <ul className="divide-border divide-y text-sm">
                    {card.printings.map((printing) => (
                      <li key={printing.grpId} className="flex items-baseline gap-2 py-1.5">
                        <span className="font-medium uppercase">{printing.setCode}</span>
                        <span className="text-muted-foreground tabular-nums">
                          #{printing.collectorNumber}
                        </span>
                        <span className="text-muted-foreground capitalize">{printing.rarity}</span>
                        <span className="text-muted-foreground ml-auto truncate text-xs">
                          {printing.artist}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <p className="text-muted-foreground text-xs">
                  Art by{' '}
                  {[...new Set(card.printings.map((printing) => printing.artist))]
                    .filter((artist) => artist !== '')
                    .join(', ') || 'an uncredited artist'}
                  . Card images and data are Wizards of the Coast property, served by Scryfall.
                </p>
              </section>
            </div>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
