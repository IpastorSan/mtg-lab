/**
 * Whether a deck may be played in the Standard benchmark, and if not, exactly
 * why — one violation per broken rule per card, never a throw, so a deck with
 * thirty rotated cards comes back as thirty sentences a builder can act on.
 *
 * Errors make a deck illegal. Warnings do not: a card the engine cannot
 * simulate yet is a legal card, and the deck is still worth building — it just
 * cannot be benchmarked until the compiler has caught up.
 */
import { UB_SETS } from '@mtg-lab/cards';
import type { SupportIndex } from '@mtg-lab/cards/support';

import { totalCards, type Deck, type DeckEntry } from './deck.js';
import { foldName, frontFaceName, type CardFacts, type CardPool } from './pool.js';

export const DECK_SIZE = 60;
export const SIDEBOARD_MAX = 15;
export const MAX_COPIES = 4;

export type Severity = 'error' | 'warning';

export type Rule =
  | 'deck-size'
  | 'sideboard-size'
  | 'copies'
  | 'not-in-pool'
  | 'not-legal'
  | 'universes-beyond'
  | 'engine-support';

export interface Violation {
  readonly rule: Rule;
  readonly severity: Severity;
  /** One sentence, naming the card and the number that broke the rule. */
  readonly message: string;
  /** The card's name, when the rule is about one card. */
  readonly card?: string;
}

export interface ValidateOptions {
  /**
   * `data/cards/support.json`. When given, every card the engine cannot play
   * yet gets an `engine-support` warning.
   */
  readonly support?: SupportIndex;
}

/** One card across main deck and sideboard, which is how the copy limit counts. */
interface CardTotal {
  readonly entry: DeckEntry;
  readonly count: number;
}

function totalsByCard(deck: Deck): CardTotal[] {
  const totals = new Map<string, CardTotal>();
  for (const entry of [...deck.main, ...deck.sideboard]) {
    const key = entry.oracleId ?? `name:${foldName(entry.name)}`;
    const seen = totals.get(key);
    totals.set(key, { entry: seen?.entry ?? entry, count: (seen?.count ?? 0) + entry.count });
  }
  return [...totals.values()];
}

/**
 * Whether the copy limit does not apply: basic lands, and the cards that say
 * so themselves ("A deck can have any number of cards named …").
 */
function unlimited(card: CardFacts): boolean {
  return (
    /\bBasic\b/.test(frontFaceName(card.typeLine)) ||
    /a deck can have any number of cards named/i.test(card.oracleText)
  );
}

/**
 * The Universes Beyond set a card is from, if it is from one.
 *
 * A card the pool knows is judged by the pool's `isUb`, which is per oracle
 * card — a Forest reprinted in FIN is still a Forest. The pool leaves UB cards
 * out altogether, though, so for one it does not know, the printing the
 * decklist named is the only evidence there is.
 */
function universesBeyondSet(entry: DeckEntry, card: CardFacts | undefined): string | null {
  if (card !== undefined) return card.isUb ? (card.printings[0]?.set ?? 'UB') : null;
  const set = entry.printing?.set.toUpperCase();
  return set !== undefined && (UB_SETS as readonly string[]).includes(set) ? set : null;
}

function copies(count: number): string {
  return `${String(count)} ${count === 1 ? 'copy' : 'copies'}`;
}

/** Every rule the deck breaks, errors first in deck order, then warnings. */
export function validateDeck(
  deck: Deck,
  pool: CardPool,
  options: ValidateOptions = {},
): Violation[] {
  const violations: Violation[] = [];

  const main = totalCards(deck, 'main');
  if (main < DECK_SIZE) {
    violations.push({
      rule: 'deck-size',
      severity: 'error',
      message: `the main deck has ${String(main)} cards; Standard needs at least ${String(DECK_SIZE)}`,
    });
  } else if (main > DECK_SIZE) {
    violations.push({
      rule: 'deck-size',
      severity: 'warning',
      message: `the main deck has ${String(main)} cards; legal, but every extra card dilutes the best ${String(DECK_SIZE)}`,
    });
  }

  const sideboard = totalCards(deck, 'sideboard');
  if (sideboard > SIDEBOARD_MAX) {
    violations.push({
      rule: 'sideboard-size',
      severity: 'error',
      message: `the sideboard has ${String(sideboard)} cards; Standard allows at most ${String(SIDEBOARD_MAX)}`,
    });
  }

  const warnings: Violation[] = [];
  for (const { entry, count } of totalsByCard(deck)) {
    const card = entry.oracleId === null ? undefined : pool.byId(entry.oracleId);
    const name = card?.name ?? entry.name;
    const flag = (rule: Rule, message: string, severity: Severity = 'error'): void => {
      (severity === 'error' ? violations : warnings).push({ rule, severity, message, card: name });
    };

    const ub = universesBeyondSet(entry, card);
    if (ub !== null) {
      flag(
        'universes-beyond',
        `${name} (${copies(count)}) is Universes Beyond (${ub}), which the benchmark excludes`,
      );
    } else if (card === undefined) {
      flag(
        'not-in-pool',
        `${name} (${copies(count)}) is not in the Standard pool: not Standard-legal on Arena, or misspelt`,
      );
    } else if (!card.legalStandard) {
      flag('not-legal', `${name} (${copies(count)}) is not Standard-legal`);
    }

    if (count > MAX_COPIES && (card === undefined || !unlimited(card))) {
      flag(
        'copies',
        `${name}: ${copies(count)} across main deck and sideboard; Standard allows at most ${String(MAX_COPIES)}`,
      );
    }

    if (options.support !== undefined && card !== undefined) {
      const verdict = options.support[card.oracleId];
      if (verdict === undefined) {
        flag(
          'engine-support',
          `${name} is not compiled yet, so the engine cannot play it`,
          'warning',
        );
      } else if (verdict.status !== 'supported') {
        const because = verdict.reasons === undefined ? '' : `: ${verdict.reasons.join('; ')}`;
        flag('engine-support', `${name} is ${verdict.status} in the engine${because}`, 'warning');
      }
    }
  }

  return [...violations, ...warnings];
}

/** Whether a deck broke no rule that makes it illegal. */
export function isLegal(violations: readonly Violation[]): boolean {
  return violations.every((violation) => violation.severity !== 'error');
}
