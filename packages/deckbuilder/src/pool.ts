/**
 * The card pool a deck is resolved and judged against.
 *
 * A deck builder asks two questions of the pool, over and over: "which card is
 * this name?" and "what do we know about this oracle id?". Both are map lookups
 * over `listCardFacts`, read once, so tests can hand in a fixture list and the
 * real thing is the same code over `data/cards.sqlite`.
 */
import type { DatabaseSync } from 'node:sqlite';

import { listCardFacts, type CardFacts } from '@mtg-lab/cards';

export type { CardFacts, FactsPrinting } from '@mtg-lab/cards';

/** What a deck can ask of the card pool. */
export interface CardPool {
  /** The card with this oracle id, if the pool has it. */
  byId(oracleId: string): CardFacts | undefined;
  /**
   * The card a decklist means by this name: its full name, or the name of any
   * one face — Arena writes `Fable of the Mirror-Breaker`, the pool stores both
   * faces joined by ` // `.
   */
  byName(name: string): CardFacts | undefined;
}

/** Between the faces of a multi-faced card's name, as the pool stores it. */
const FACE_SEPARATOR = ' // ';

/**
 * Names compared folded: Arena and Scryfall disagree about case and about the
 * apostrophe in `Healer's Hawk`, and some exports write split cards with `///`.
 */
export function foldName(name: string): string {
  return name.trim().toLowerCase().replaceAll('’', "'").replaceAll(' /// ', FACE_SEPARATOR);
}

/** The name of a card's first face, which is what Arena writes in a decklist. */
export function frontFaceName(name: string): string {
  return name.split(FACE_SEPARATOR)[0] ?? name;
}

/** A pool over these cards. */
export function createPool(cards: Iterable<CardFacts>): CardPool {
  const byId = new Map<string, CardFacts>();
  const byName = new Map<string, CardFacts>();
  const byFace = new Map<string, CardFacts>();
  for (const card of cards) {
    byId.set(card.oracleId, card);
    byName.set(foldName(card.name), card);
    for (const face of card.name.split(FACE_SEPARATOR)) {
      if (!byFace.has(foldName(face))) byFace.set(foldName(face), card);
    }
  }
  return {
    byId: (oracleId) => byId.get(oracleId),
    // A full name wins over a face name, so a card named like another's face
    // still resolves to itself.
    byName: (name) => byName.get(foldName(name)) ?? byFace.get(foldName(name)),
  };
}

/** The pool held in this database. */
export function openPool(db: DatabaseSync): CardPool {
  return createPool(listCardFacts(db));
}
