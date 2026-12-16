'use client';

import type { CardDetail } from '@mtg-lab/cards';
import Image from 'next/image';

import { CardStatusBadges } from '@/components/catalogue/card-status-badges';
import { ManaCost } from '@/components/catalogue/mana-cost';
import { useCatalogueParams } from '@/components/catalogue/use-catalogue-params';
import { ColorSigil } from '@/components/codex/gem';
import { DeckCardControls } from '@/components/deck/deck-card-controls';
import { Badge } from '@/components/ui/badge';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { identityOf, pigmentVars } from '@/lib/identity';
import { COLOR_LABELS } from '@/lib/catalogue-params';
import type { DeckCard } from '@/lib/deck-view';

/**
 * Everything about one card, in a drawer over the grid.
 *
 * It opens from `?card=<oracle id>`, so a card is a link: the grid behind it
 * keeps its filters, Back closes it, and a card someone sends you opens with the
 * search that found it still in place.
 *
 * This is where the printed card is: uncropped, unmodified, and — whatever light
 * the rest of the page is being read under — **untinted**. No theme colour, no
 * blend mode, no filter goes anywhere near it. That is Scryfall's rule and it is
 * also the right call: a card that had to be dimmed to fit a dark theme would be
 * a card you could no longer read. A double-faced card gets both faces, because
 * the back is half the card and the grid can only ever show the front.
 */
export function CardDrawer({
  card,
  deckCard,
  matched,
}: {
  card: CardDetail | null;
  /** The card as a deck line, which the server knows how to group; `null` with no card. */
  deckCard: DeckCard | null;
  /** Why the search behind the drawer found this card, when it did. */
  matched?: React.ReactNode;
}) {
  const { update } = useCatalogueParams();
  const identity = card === null ? [] : identityOf(card.colorIdentity);

  return (
    <Sheet
      open={card !== null}
      onOpenChange={(open) => {
        if (!open) update({ card: null });
      }}
    >
      <SheetContent
        side="right"
        /* In a hero Frame: the land's border around the drawer, which floats
           clear of the screen's edges where there is room. The frame is the
           drawer's edge; the card image inside sits on the flat panel. */
        className="frame frame-hero w-full gap-0 overflow-y-auto sm:max-w-md sm:data-[side=right]:inset-y-3 sm:data-[side=right]:right-3 sm:data-[side=right]:h-auto"
        data-testid="card-drawer"
      >
        {card !== null && (
          <>
            <SheetHeader>
              <SheetTitle className="flex items-start justify-between gap-3 pr-10">
                <span>{card.name}</span>
                <ManaCost cost={card.manaCost} className="mt-1.5 shrink-0" />
              </SheetTitle>
              <SheetDescription>{card.typeLine}</SheetDescription>
            </SheetHeader>

            <div className="space-y-5 px-4 pb-8">
              {/* The colour identity as gem sigils and as words. The words are
                  the half that has to survive; the gems are the half that makes
                  this look like the rest of the app. */}
              <div className="flex flex-wrap items-center gap-2">
                {identity.map((color) => (
                  <Badge key={color} variant="identity" style={pigmentVars(color)}>
                    <ColorSigil color={color} className="[--gem-size:1rem]" />
                    {COLOR_LABELS[color]}
                  </Badge>
                ))}
                <CardStatusBadges card={card}>
                  <Badge variant={card.legalStandard ? 'secondary' : 'destructive'}>
                    {card.legalStandard ? 'Standard legal' : 'Not Standard legal'}
                  </Badge>
                </CardStatusBadges>
              </div>

              <DeckCardControls card={deckCard} />

              {card.faces.map((face, index) => (
                <section key={face.name} className="space-y-2">
                  {card.faces.length > 1 && (
                    <h3 className="typeline eyebrow text-foreground">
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
                  <p className="text-muted-foreground border-border border-b pb-1.5 text-sm">
                    {face.typeLine}
                  </p>
                  {face.oracleText !== '' && (
                    <p className="text-base whitespace-pre-line">{face.oracleText}</p>
                  )}
                </section>
              ))}

              {matched}

              {/* A card has one of these however many faces it has. */}
              {card.power !== null && (
                <p className="font-data text-base">
                  {card.power}/{card.toughness ?? ''}
                </p>
              )}
              {card.power === null && card.loyalty !== null && (
                <p className="font-data text-base">Loyalty {card.loyalty}</p>
              )}

              <section className="space-y-2">
                <h3 className="typeline eyebrow">Arena printings</h3>
                {card.printings.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    No Arena printing — the client does not ship this card.
                  </p>
                ) : (
                  <ul className="divide-border divide-y text-sm">
                    {card.printings.map((printing) => (
                      <li key={printing.grpId} className="flex items-baseline gap-2 py-1.5">
                        <span className="font-data text-xs uppercase">{printing.setCode}</span>
                        <span className="text-muted-foreground font-data text-xs">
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
