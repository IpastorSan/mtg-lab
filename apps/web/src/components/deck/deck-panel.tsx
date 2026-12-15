'use client';

import { CheckIcon, ChevronDownIcon, CopyIcon, MinusIcon, PlusIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { duplicateDeck, renameDeck } from '@/app/actions/deck';
import { ManaCost } from '@/components/catalogue/mana-cost';
import { DeckCurve, DeckIdentity } from '@/components/deck/deck-stats';
import { useDeck } from '@/components/deck/deck-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DECK_GROUPS, DECK_SIZE, type DeckLine, type DeckView } from '@/lib/deck-view';
import { cn } from '@/lib/utils';

/**
 * The open deck, beside the catalogue (brief § 5.2 at panel width).
 *
 * It is a document before it is a control: the name, `n/60` and whether the
 * deck is legal on the first line, the curve and the colours under it, then the
 * decklist printed in its three sections with the count and the cost in the
 * data face. The `+`/`−` on each line are quiet until hovered or focused, so the
 * list still reads as a list.
 *
 * Below `lg` it folds to its first line, the way the filter rail does, and
 * sits between the filters and the grid, so the grid stays the page on a phone.
 * The `order` classes are the catalogue row's: the page's rail and grid carry
 * theirs.
 */
export function DeckPanel() {
  const context = useDeck();
  const [open, setOpen] = useState(false);
  const deck = context?.deck ?? null;

  return (
    <section
      aria-label="Deck"
      data-testid="deck-panel"
      className="order-2 lg:sticky lg:order-3 lg:top-20 lg:max-h-[calc(100svh-6rem)] lg:w-80 lg:shrink-0 lg:overflow-y-auto"
    >
      <Button
        variant="ghost"
        size="sm"
        className="text-foreground -ml-2 w-full justify-between lg:pointer-events-none"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <span className="flex min-w-0 items-baseline gap-2">
          Deck
          {deck !== null && (
            <span className="font-data text-muted-foreground truncate text-xs">
              {deck.name} · {deck.total}/{DECK_SIZE}
            </span>
          )}
        </span>
        <ChevronDownIcon
          className={cn('size-4 transition-transform lg:hidden', open && 'rotate-180')}
        />
      </Button>

      <div className={cn('mt-3 space-y-5 lg:block', open ? 'block' : 'hidden')}>
        {deck === null ? <NoDeck /> : <OpenDeck deck={deck} saving={context?.saving ?? false} />}
        {context?.error != null && (
          <p role="alert" className="text-destructive text-sm">
            {context.error}
          </p>
        )}
      </div>
    </section>
  );
}

function NoDeck() {
  return (
    <div className="space-y-3 text-sm">
      <p>No deck is open. Add a card from its drawer to start one, or open one from Decks.</p>
      <Button asChild variant="outline" size="sm">
        <Link href="/decks">Open a deck</Link>
      </Button>
    </div>
  );
}

function OpenDeck({ deck, saving }: { deck: DeckView; saving: boolean }) {
  return (
    <>
      <header className="space-y-2">
        {deck.readOnly ? (
          <h2 className="font-display text-lg" data-testid="deck-name">
            {deck.name}
          </h2>
        ) : (
          <DeckName key={deck.slug} name={deck.name} />
        )}

        <p className="font-data flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs">
          <span data-testid="deck-total" className="text-foreground text-sm">
            {deck.total}/{DECK_SIZE}
          </span>
          <span className="text-muted-foreground">{deck.lands} lands</span>
          <span
            data-testid="deck-legality"
            className={cn(
              'inline-flex items-center gap-1',
              deck.legal ? 'text-foreground' : 'text-destructive',
            )}
          >
            {deck.legal && <CheckIcon aria-hidden className="size-3.5" />}
            {deck.legal ? 'Legal' : 'Not legal yet'}
          </span>
        </p>

        <p className="text-muted-foreground font-data truncate text-xs" title={deck.path}>
          {deck.readOnly ? 'Starter, read-only · ' : saving ? 'Saving… · ' : 'Saved · '}
          {deck.path}
        </p>

        <div className="flex flex-wrap gap-2">
          <CopyExport text={deck.arenaText} disabled={deck.lines.length === 0} />
          {deck.readOnly && (
            <form action={duplicateDeck}>
              <input type="hidden" name="id" value={deck.id} />
              <Button type="submit" size="sm">
                Duplicate to edit
              </Button>
            </form>
          )}
          <Button asChild variant="ghost" size="sm">
            <Link href="/decks">All decks</Link>
          </Button>
        </div>

        {deck.deckProblems.length > 0 && (
          <ul className="space-y-1 text-sm" data-testid="deck-problems">
            {deck.deckProblems.map((problem) => (
              <li
                key={problem.message}
                className={problem.error ? 'text-destructive' : 'text-muted-foreground'}
              >
                {problem.message}
              </li>
            ))}
          </ul>
        )}
      </header>

      <DeckCurve curve={deck.curve} />
      <DeckIdentity pips={deck.pips} sources={deck.sources} />

      {deck.lines.length === 0 ? (
        <p className="text-muted-foreground text-sm">Empty. Open a card and choose Add to deck.</p>
      ) : (
        DECK_GROUPS.map(({ value, label }) => {
          const lines = deck.lines.filter((line) => line.group === value);
          if (lines.length === 0) return null;
          return (
            <section key={value} className="space-y-1" data-testid={`deck-group-${value}`}>
              <h3 className="typeline eyebrow">
                <span>{label}</span>
                <span className="font-data order-last">
                  {lines.reduce((total, line) => total + line.count, 0)}
                </span>
              </h3>
              <ul>
                {lines.map((line) => (
                  <DeckLineRow
                    key={line.oracleId ?? line.name}
                    line={line}
                    readOnly={deck.readOnly}
                  />
                ))}
              </ul>
            </section>
          );
        })
      )}
    </>
  );
}

/** The deck's name, edited in place: Enter or leaving the field renames the file. */
function DeckName({ name }: { name: string }) {
  const context = useDeck();
  const [error, setError] = useState<string | null>(null);

  return (
    <form
      action={async (form) => {
        const result = await renameDeck(form);
        setError(result?.error ?? null);
      }}
    >
      <label className="sr-only" htmlFor="deck-name">
        Deck name
      </label>
      <Input
        id="deck-name"
        name="name"
        data-testid="deck-name"
        defaultValue={name}
        disabled={context === null}
        className="font-display h-9 text-lg"
        onBlur={(event) => {
          if (event.currentTarget.value.trim() !== name) event.currentTarget.form?.requestSubmit();
        }}
      />
      {error !== null && <p className="text-destructive mt-1 text-sm">{error}</p>}
    </form>
  );
}

function DeckLineRow({ line, readOnly }: { line: DeckLine; readOnly: boolean }) {
  const context = useDeck();
  const card =
    line.oracleId === null
      ? null
      : { oracleId: line.oracleId, name: line.name, manaCost: line.manaCost, group: line.group };

  return (
    <li className="group/line py-0.5" data-testid="deck-line" data-card-name={line.name}>
      <div className="flex items-baseline gap-2">
        <span className="font-data w-5 shrink-0 text-right text-sm">{line.count}</span>
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-base',
            line.problems.length > 0 && 'text-destructive',
          )}
        >
          {line.name}
        </span>
        <ManaCost cost={line.manaCost} className="shrink-0" />
        {!readOnly && card !== null && context !== null && (
          <span className="flex shrink-0 items-center opacity-60 transition-opacity group-hover/line:opacity-100 focus-within:opacity-100">
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Remove a copy of ${line.name}`}
              onClick={() => {
                context.change(card, -1);
              }}
            >
              <MinusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Add a copy of ${line.name}`}
              onClick={() => {
                context.change(card, 1);
              }}
            >
              <PlusIcon />
            </Button>
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Take ${line.name} out of the deck`}
              onClick={() => {
                context.remove(card);
              }}
            >
              <XIcon />
            </Button>
          </span>
        )}
      </div>
      {line.problems.map((problem) => (
        <p key={problem} className="text-destructive pl-7 text-sm" data-testid="line-problem">
          {problem}
        </p>
      ))}
    </li>
  );
}

/**
 * The deck as Arena's Import button reads it, onto the clipboard. It says
 * Copied only until the deck changes, so a stale paste is never mistaken for a
 * fresh one.
 */
function CopyExport({ text, disabled }: { text: string; disabled: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);
  const done = copied === text;

  return (
    <Button
      size="sm"
      variant="outline"
      disabled={disabled}
      data-testid="copy-arena-export"
      onClick={() => {
        navigator.clipboard.writeText(text).then(
          () => {
            setCopied(text);
          },
          () => {
            setCopied(null);
          },
        );
      }}
    >
      {done ? <CheckIcon /> : <CopyIcon />}
      {done ? 'Copied' : 'Copy Arena export'}
    </Button>
  );
}
