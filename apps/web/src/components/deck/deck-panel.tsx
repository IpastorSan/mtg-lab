'use client';

import { CheckIcon, ChevronDownIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { duplicateDeck, renameDeck } from '@/app/actions/deck';
import { ManaCost } from '@/components/catalogue/mana-cost';
import { CodexPanel, PanelTitle } from '@/components/codex/codex-panel';
import { CountStepper } from '@/components/deck/deck-card-controls';
import { DeckCurve, DeckIdentity, DeckSimulation } from '@/components/deck/deck-stats';
import { useDeck } from '@/components/deck/deck-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { copiesIn, DECK_GROUPS, loadoutRows, type DeckLine, type DeckView } from '@/lib/deck-view';
import { cn } from '@/lib/utils';

/**
 * The open deck as a loadout: the panel beside the Codex and the Advisor, and
 * the Decks page's main panel (`wide`).
 *
 * It is a document before it is a control: the name, `n/60` and whether the
 * deck is legal on the first line, the last simulation, the export, then the
 * curve as a spell-slot bar and the colours as gems, and the cards shelved by
 * mana value like an inventory's rows, the lands last. The `+`/`−` on each slot
 * are quiet until hovered or focused, so the shelves still read as a list.
 *
 * Beside a screen it is a framed panel with "Loadout" hung on it; below `lg` it
 * folds to its first line, the way the filter rail does, and sits between the
 * filters and the grid, so the grid stays the page on a phone. The `order`
 * classes are the catalogue row's: the page's rail and grid carry theirs.
 * `wide` lays the same contents out for a whole panel: never folded, the
 * curve beside the colours, the slots in columns.
 */
export function DeckPanel({ wide = false }: { wide?: boolean }) {
  const { deck, saving, error } = useDeck();
  const [open, setOpen] = useState(false);

  return (
    <CodexPanel
      aria-label="Deck"
      data-testid="deck-panel"
      title={<PanelTitle>Loadout</PanelTitle>}
      className={cn(
        '@container',
        wide
          ? 'min-w-0 flex-1'
          : 'order-2 lg:sticky lg:order-3 lg:top-24 lg:w-80 lg:shrink-0 lg:px-0 lg:pb-0',
      )}
    >
      {!wide && (
        <Button
          variant="ghost"
          size="sm"
          className="text-foreground -ml-2 w-full justify-between lg:hidden"
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          <span className="flex min-w-0 items-baseline gap-2">
            Deck
            {deck !== null && (
              <span className="font-data text-muted-foreground truncate text-xs">
                {deck.name} · {deck.total}/{deck.size}
              </span>
            )}
          </span>
          <ChevronDownIcon className={cn('size-4 transition-transform', open && 'rotate-180')} />
        </Button>
      )}

      {/* Beside a screen the panel scrolls inside its frame, so the hung
          title stays outside the scroll and is never clipped. */}
      <div
        className={cn(
          'space-y-5',
          !wide &&
            'mt-3 lg:mt-0 lg:block lg:max-h-[calc(100svh-9rem)] lg:overflow-y-auto lg:px-4 lg:pb-4',
          !wide && !open && 'hidden',
        )}
      >
        {deck === null ? (
          <NoDeck wide={wide} />
        ) : (
          <OpenDeck deck={deck} saving={saving} wide={wide} />
        )}
        {error !== null && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}
      </div>
    </CodexPanel>
  );
}

function NoDeck({ wide }: { wide: boolean }) {
  if (wide) {
    return (
      <p className="text-sm">
        No deck is open. Start one or open one from the rack, or add a card from the Codex.
      </p>
    );
  }
  return (
    <div className="space-y-3 text-sm">
      <p>No deck is open. Add a card from its drawer to start one, or open one from Decks.</p>
      <Button asChild variant="outline" size="sm">
        <Link href="/decks">Open a deck</Link>
      </Button>
    </div>
  );
}

function status(deck: DeckView, saving: boolean): string {
  if (deck.readOnly) return 'Starter, read-only';
  return saving ? 'Saving…' : 'Saved';
}

function OpenDeck({ deck, saving, wide }: { deck: DeckView; saving: boolean; wide: boolean }) {
  const rows = loadoutRows(deck.lines);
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
            {deck.total}/{deck.size}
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

        {/* The deck by kind, the way an inventory heads its categories. */}
        <dl className="font-data text-muted-foreground flex flex-wrap gap-x-3 text-xs">
          {DECK_GROUPS.map(({ value, label }) => (
            <div key={value} className="flex gap-1" data-testid={`deck-group-${value}`}>
              <dt>{label}</dt>
              <dd className="text-foreground tabular-nums">
                {copiesIn(deck.lines.filter((line) => line.group === value))}
              </dd>
            </div>
          ))}
        </dl>

        <p className="text-muted-foreground font-data truncate text-xs" title={deck.path}>
          {status(deck, saving)} · {deck.path}
        </p>

        <DeckSimulation simulation={deck.simulation} slug={deck.slug} />

        <div className="flex flex-wrap gap-2 pt-1">
          <CopyExport text={deck.arenaText} disabled={deck.lines.length === 0} />
          {deck.readOnly && (
            <form action={duplicateDeck}>
              <input type="hidden" name="id" value={deck.id} />
              <Button type="submit" size="sm">
                Duplicate to edit
              </Button>
            </form>
          )}
          {!wide && (
            <Button asChild variant="ghost" size="sm">
              <Link href="/decks">All decks</Link>
            </Button>
          )}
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

      <div className="grid gap-5 @2xl:grid-cols-2">
        <DeckCurve curve={deck.curve} />
        <DeckIdentity pips={deck.pips} sources={deck.sources} />
      </div>

      {rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">Empty. Open a card and choose Add to deck.</p>
      ) : (
        <section className="space-y-2" aria-label="Cards by mana value">
          <h3 className="typeline eyebrow">Slots</h3>
          {rows.map((row) => (
            <section
              key={row.key}
              className="loadout-row"
              data-testid={`loadout-row-${row.key}`}
              aria-label={`${row.label}, ${String(row.count)} cards`}
            >
              <p aria-hidden className="loadout-socket">
                <span className="font-display text-sm">
                  {row.key === 'lands' ? 'Land' : row.key}
                </span>
                <span className="font-data text-[10px]">{row.count}</span>
              </p>
              <ul className="grid grid-cols-1 gap-1 @2xl:grid-cols-2 @5xl:grid-cols-3">
                {row.lines.map((line) => (
                  <DeckLineRow
                    key={line.oracleId ?? line.name}
                    line={line}
                    readOnly={deck.readOnly}
                  />
                ))}
              </ul>
            </section>
          ))}
        </section>
      )}
    </>
  );
}

/** The deck's name, edited in place: Enter or leaving the field renames the file. */
function DeckName({ name }: { name: string }) {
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
  const { remove } = useDeck();
  const { oracleId } = line;

  return (
    <li className="group/line loadout-slot" data-testid="deck-line" data-card-name={line.name}>
      <div className="flex items-baseline gap-2">
        <span className="font-data w-6 shrink-0 text-right text-sm">{line.count}×</span>
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-base',
            line.problems.length > 0 && 'text-destructive',
          )}
        >
          {line.name}
        </span>
        <ManaCost cost={line.manaCost} className="shrink-0" />
        {!readOnly && oracleId !== null && (
          <span className="flex shrink-0 items-center opacity-60 transition-opacity group-hover/line:opacity-100 focus-within:opacity-100">
            <CountStepper card={{ ...line, oracleId }} variant="ghost" size="icon-xs" />
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label={`Take ${line.name} out of the deck`}
              onClick={() => {
                remove({ ...line, oracleId });
              }}
            >
              <XIcon />
            </Button>
          </span>
        )}
      </div>
      {line.problems.map((problem) => (
        <p key={problem} className="text-destructive pl-8 text-sm" data-testid="line-problem">
          {problem}
        </p>
      ))}
    </li>
  );
}

/**
 * The deck as Arena's Import button reads it, onto the clipboard, drawn as a
 * sealed scroll: a plaque between two rods, a wax seal where an icon would be.
 * It says Copied only until the deck changes, so a stale paste is never
 * mistaken for a fresh one.
 */
function CopyExport({ text, disabled }: { text: string; disabled: boolean }) {
  const [copied, setCopied] = useState<string | null>(null);
  const done = copied === text;

  return (
    <Button
      size="sm"
      variant="outline"
      className="sealed-scroll"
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
      {done ? <CheckIcon /> : <span aria-hidden className="seal" />}
      {done ? 'Copied' : 'Copy Arena export'}
    </Button>
  );
}
