/**
 * `deck_add`, `deck_remove` and `deck_show` over the session's deck. Each takes
 * the deck as it stands and returns the next one beside its result, so the
 * caller owns the state and persists it; nothing here keeps any.
 */
import {
  addCard,
  countOf,
  createDeck,
  removeCard,
  totalCards,
  type CardRef,
  type Deck,
} from '../deck.js';
import { foldName, frontFaceName } from '../pool.js';
import { validateDeck } from '../validate.js';
import type { ToolContext } from './context.js';
import { resolveCard } from './resolve.js';
import { failure, ok, type ToolOutput } from './result.js';
import { simulationLine, type Simulation } from './simulate.js';
import { deckView, formatDeck, type DeckView } from './view.js';

/** What a deck tool did: the deck after it, and its result. */
export interface DeckEdit<D> {
  readonly deck: Deck | null;
  readonly output: ToolOutput<D>;
}

export interface EditParams {
  readonly name: string;
  readonly count?: number;
}

export interface EditDetails {
  readonly card: string;
  readonly count: number;
  readonly main: number;
}

/** The name a deck started by a tool, before the user named one, gets. */
export const UNTITLED = 'Untitled deck';

function copiesArg(count: number | undefined): number | string {
  const copies = count ?? 1;
  if (!Number.isInteger(copies) || copies < 1) {
    return `count must be a whole number of at least 1, not ${String(copies)}`;
  }
  return copies;
}

/** An edit that did not happen: the deck as it was, and why. */
function refused(deck: Deck | null, message: string): DeckEdit<never> {
  return { deck, output: failure(message) };
}

function plural(count: number): string {
  return `${String(count)} ${count === 1 ? 'copy' : 'copies'}`;
}

/**
 * Add copies of a card. With no deck open, one is started under
 * {@link UNTITLED} rather than refusing: the model cannot run `/deck new`.
 */
export function deckAdd(
  ctx: ToolContext,
  deck: Deck | null,
  params: EditParams,
): DeckEdit<EditDetails> {
  const copies = copiesArg(params.count);
  if (typeof copies === 'string') return refused(deck, copies);
  const found = resolveCard(ctx, params.name);
  if (!found.ok) return refused(deck, found.message);

  const { card } = found;
  const started = deck === null;
  const next = addCard(
    deck ?? createDeck(UNTITLED),
    { oracleId: card.oracleId, name: card.name },
    copies,
  );
  const now = countOf(next, card);
  const main = totalCards(next);
  const notes = [
    ...(started ? [`Started "${UNTITLED}" (the user can rename it with /deck new).`] : []),
    ...validateDeck(next, ctx.pool)
      .filter((violation) => violation.rule === 'copies' && violation.card === card.name)
      .map((violation) => `Warning: ${violation.message}.`),
  ];
  const text = [
    `Added ${String(copies)} ${card.name}: ${plural(now)} in the main deck, ${String(main)} cards in all.`,
    ...notes,
  ].join('\n');
  return { deck: next, output: ok(text, { card: card.name, count: now, main }) };
}

/**
 * The deck entry a name means: the deck's own entries first, so a card the pool
 * no longer knows can still be taken out, then the pool.
 */
function entryRef(ctx: ToolContext, deck: Deck, name: string): CardRef | string {
  const typed = foldName(name);
  const entry = deck.main.find(
    (candidate) =>
      foldName(candidate.name) === typed || foldName(frontFaceName(candidate.name)) === typed,
  );
  if (entry !== undefined) return entry;
  const found = resolveCard(ctx, name);
  return found.ok ? { oracleId: found.card.oracleId, name: found.card.name } : found.message;
}

/** Take copies of a card out; more than there are takes it out entirely. */
export function deckRemove(
  ctx: ToolContext,
  deck: Deck | null,
  params: EditParams,
): DeckEdit<EditDetails> {
  if (deck === null) return refused(deck, 'No deck is open, so there is nothing to remove.');
  const copies = copiesArg(params.count);
  if (typeof copies === 'string') return refused(deck, copies);
  const card = entryRef(ctx, deck, params.name);
  if (typeof card === 'string') return refused(deck, card);
  const had = countOf(deck, card);
  if (had === 0) return refused(deck, `${card.name} is not in the main deck.`);

  const next = removeCard(deck, card, copies);
  const now = countOf(next, card);
  const main = totalCards(next);
  const left = now === 0 ? 'none left' : `${plural(now)} left`;
  return {
    deck: next,
    output: ok(
      `Removed ${String(had - now)} ${card.name}: ${left}, ${String(main)} cards in all.`,
      { card: card.name, count: now, main },
    ),
  };
}

/** The deck grouped by type, and a line on the session's last simulation when there is one. */
export function deckShow(
  ctx: ToolContext,
  deck: Deck | null,
  simulation: Simulation | null = null,
): ToolOutput<DeckView> {
  if (deck === null) {
    return failure(
      'No deck is open. Add a card with deck_add, or ask the user to /deck new <name>.',
    );
  }
  const view = deckView(deck, ctx.pool);
  const shown =
    simulation === null ? view : { ...view, simulation: simulationLine(simulation, deck) };
  return ok(formatDeck(shown), shown);
}
