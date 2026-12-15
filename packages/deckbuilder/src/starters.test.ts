/**
 * The fifteen starter decks against the real pool. Skipped until
 * `pnpm cards build` has written `data/cards.sqlite`, which is gitignored.
 */
import { existsSync } from 'node:fs';
import { basename, join } from 'node:path';

import { DEFAULT_DB_PATH, openPoolDb } from '@mtg-lab/cards';
import { listStarterDecks, standardDeckNames } from '@mtg-lab/cards/starters';
import { repoRoot } from '@mtg-lab/engine-client';
import { describe, expect, it } from 'vitest';

import { totalCards } from './deck.js';
import { fromArenaText, fromListJson, toArenaText } from './formats.js';
import { openPool, type CardPool } from './pool.js';
import { validateDeck } from './validate.js';

const dbPath = join(repoRoot(), DEFAULT_DB_PATH);

function realPool(): CardPool {
  const db = openPoolDb(dbPath, { readOnly: true });
  try {
    return openPool(db);
  } finally {
    db.close();
  }
}

describe.skipIf(!existsSync(dbPath))('the starter decks', () => {
  const pool = realPool();
  const standard = new Set(standardDeckNames());
  const starters = listStarterDecks();

  it('are all fifteen', () => {
    expect(starters).toHaveLength(15);
  });

  it.each(starters.map((path) => [basename(path, '.json'), path]))(
    '%s loads to sixty cards, validates per card and round-trips through Arena text',
    (slug, path) => {
      const deck = fromListJson(path, pool);
      expect(totalCards(deck)).toBe(60);

      const errors = validateDeck(deck, pool).filter((found) => found.severity === 'error');
      if (standard.has(slug)) {
        expect(errors).toEqual([]);
      } else {
        // Rotated cards are not in the Standard-only pool: one line each, by name.
        expect(errors.length).toBeGreaterThan(0);
        for (const error of errors) {
          expect(error.rule).toBe('not-in-pool');
          expect(error.card).toBeDefined();
        }
      }

      const back = fromArenaText(toArenaText(deck), pool, {
        name: deck.name,
        now: new Date(deck.createdAt),
      });
      expect(back.main).toEqual(deck.main);
      expect(back.sideboard).toEqual(deck.sideboard);
    },
  );
});
