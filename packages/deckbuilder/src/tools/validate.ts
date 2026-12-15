/**
 * `deck_validate`: whether the deck is Standard-legal, and how much of it the
 * engine can play yet. The rules are `validateDeck`'s, run without its
 * engine-support warnings: coverage is reported apart, naming every card the
 * engine cannot simulate with its status, since that is a different question
 * from legality — a legal deck with such cards can be built, just not
 * benchmarked yet.
 */
import type { SupportIndex } from '@mtg-lab/cards/support';

import { cardOf, type Deck } from '../deck.js';
import type { CardPool } from '../pool.js';
import { validateDeck, type Violation } from '../validate.js';
import { simulatable, type ToolContext } from './context.js';
import { failure, ok, type ToolOutput } from './result.js';

export interface UnsimulatedCard {
  readonly name: string;
  readonly count: number;
  /** `partial`, `needs-review`, … or `not compiled yet`. */
  readonly status: string;
}

export interface Coverage {
  /** Distinct cards across main deck and sideboard. */
  readonly cards: number;
  /** Cards the engine does not yet fully support, in deck order. */
  readonly unsimulated: readonly UnsimulatedCard[];
}

export interface ValidationReport {
  readonly legal: boolean;
  readonly errors: readonly Violation[];
  /** Size warnings; engine support is in {@link coverage}. */
  readonly warnings: readonly Violation[];
  readonly coverage: Coverage;
}

/**
 * Engine support over the cards the pool knows; a card it does not know is
 * already an error, and has nothing to look up.
 */
function coverage(deck: Deck, pool: CardPool, support: SupportIndex): Coverage {
  const counts = new Map<string, { name: string; count: number }>();
  for (const entry of [...deck.main, ...deck.sideboard]) {
    const card = cardOf(entry, pool);
    if (card === undefined) continue;
    const seen = counts.get(card.oracleId) ?? { name: card.name, count: 0 };
    seen.count += entry.count;
    counts.set(card.oracleId, seen);
  }
  return {
    cards: counts.size,
    unsimulated: [...counts].flatMap(([oracleId, { name, count }]) => {
      const status = simulatable(support, oracleId);
      return status === 'supported' ? [] : [{ name, count, status }];
    }),
  };
}

export function validationReport(
  deck: Deck,
  pool: CardPool,
  support: SupportIndex,
): ValidationReport {
  const violations = validateDeck(deck, pool);
  const errors = violations.filter((found) => found.severity === 'error');
  return {
    legal: errors.length === 0,
    errors,
    warnings: violations.filter((found) => found.severity === 'warning'),
    coverage: coverage(deck, pool, support),
  };
}

export function formatValidation(report: ValidationReport): string {
  const { errors, warnings, coverage: covered } = report;
  const unsimulated = covered.unsimulated;
  const copies = unsimulated.reduce((sum, card) => sum + card.count, 0);
  return [
    report.legal
      ? 'Legal for Standard.'
      : `Not legal for Standard: ${String(errors.length)} ${errors.length === 1 ? 'problem' : 'problems'}.`,
    ...errors.map((found) => `  error: ${found.message}`),
    ...warnings.map((found) => `  warning: ${found.message}`),
    unsimulated.length === 0
      ? `Engine: all ${String(covered.cards)} cards can be simulated.`
      : `Engine: ${String(unsimulated.length)} of ${String(covered.cards)} cards (${String(copies)} ${copies === 1 ? 'copy' : 'copies'}) not yet simulatable:`,
    ...unsimulated.map((card) => `  ${String(card.count)} ${card.name} (${card.status})`),
  ].join('\n');
}

export function deckValidate(ctx: ToolContext, deck: Deck | null): ToolOutput<ValidationReport> {
  if (deck === null) return failure('No deck is open. Add cards with deck_add first.');
  const report = validationReport(deck, ctx.pool, ctx.support);
  return ok(formatValidation(report), report);
}
