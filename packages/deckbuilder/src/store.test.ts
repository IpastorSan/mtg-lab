import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { addCard, createDeck } from './deck.js';
import { ref } from './fixtures.js';
import {
  BUILT_DIR,
  copyDeck,
  deckFile,
  deleteDeck,
  isDeckSlug,
  listDeckSlugs,
  listDecks,
  loadDeck,
  renameDeck,
  saveDeck,
  unusedName,
} from './store.js';

function tempRoot(): string {
  return mkdtempSync(join(tmpdir(), 'deckbuilder-store-'));
}

describe('the deck store', () => {
  it('saves under the slug, stamps updatedAt, and loads it back', () => {
    const root = tempRoot();
    const deck = addCard(
      createDeck('Burn', { now: new Date('2026-01-01T00:00:00Z') }),
      { oracleId: null, name: 'Leonin Vanguard' },
      2,
    );
    const saved = saveDeck(addCard(deck, ref('Shock'), 4), {
      root,
      now: new Date('2026-12-15T00:00:00Z'),
    });

    expect(saved.updatedAt).toBe('2026-12-15T00:00:00.000Z');
    expect(saved.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(loadDeck('burn', { root })).toEqual(saved);
  });

  it('stores under MTG_LAB_DECKS_ROOT when no root is given, and a given root wins', () => {
    const fromEnv = tempRoot();
    const given = tempRoot();
    vi.stubEnv('MTG_LAB_DECKS_ROOT', fromEnv);
    try {
      saveDeck(createDeck('Burn'));
      saveDeck(createDeck('Sligh'), { root: given });

      expect(listDeckSlugs()).toEqual(['burn']);
      expect(listDeckSlugs({ root: given })).toEqual(['sligh']);
      expect(deckFile('burn')).toBe(join(fromEnv, BUILT_DIR, 'burn.json'));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('lists every saved deck by slug, and nothing when there is no directory', () => {
    const root = tempRoot();
    expect(listDecks({ root })).toEqual([]);
    saveDeck(createDeck('Zoo'), { root });
    saveDeck(createDeck('Aggro'), { root });
    expect(listDecks({ root }).map((deck) => deck.slug)).toEqual(['aggro', 'zoo']);
  });

  it('refuses a slug that is not a plain file name', () => {
    expect(() => loadDeck('../secrets', { root: tempRoot() })).toThrow('is not a deck slug');
    expect(() => saveDeck(createDeck('!!!'), { root: tempRoot() })).toThrow('is not a deck slug');
  });

  it('refuses a file that is not a deck', () => {
    const root = tempRoot();
    saveDeck(createDeck('Real'), { root });
    writeFileSync(join(root, BUILT_DIR, 'real.json'), '{"name":"half"}');
    expect(() => loadDeck('real', { root })).toThrow('is not a deck');
  });

  it('deletes a deck, and refuses one that is not there', () => {
    const root = tempRoot();
    saveDeck(createDeck('Gone'), { root });
    deleteDeck('gone', { root });
    expect(listDecks({ root })).toEqual([]);
    expect(() => deleteDeck('gone', { root })).toThrow();
  });

  it('numbers a name until its slug is free', () => {
    const root = tempRoot();
    expect(unusedName('Mono Red', { root })).toBe('Mono Red');
    saveDeck(createDeck('Mono Red'), { root });
    saveDeck(createDeck('Mono Red 2'), { root });
    expect(unusedName('Mono Red', { root })).toBe('Mono Red 3');
    expect(() => unusedName('!!!', { root })).toThrow('is not a deck slug');
  });

  it('copies a deck under a free name, cards and notes and all', () => {
    const root = tempRoot();
    const original = saveDeck(
      { ...addCard(createDeck('Burn', { strategy: 'go face' }), ref('Shock'), 4), notes: 'n' },
      { root },
    );
    const copy = copyDeck(original, 'Burn', { root });
    expect(copy).toMatchObject({ name: 'Burn 2', slug: 'burn-2', strategy: 'go face', notes: 'n' });
    expect(copy.main).toEqual(original.main);
    expect(loadDeck('burn-2', { root })).toEqual(copy);
  });

  it('renames in place when the slug holds, and moves the file when it does not', () => {
    const root = tempRoot();
    const deck = saveDeck(createDeck('Burn'), { root });
    saveDeck(createDeck('Zoo'), { root });
    expect(renameDeck(deck, 'BURN', { root }).slug).toBe('burn');
    const moved = renameDeck(loadDeck('burn', { root }), 'Zoo', { root });
    expect(moved).toMatchObject({ name: 'Zoo 2', slug: 'zoo-2' });
    expect(listDecks({ root }).map((saved) => saved.slug)).toEqual(['zoo', 'zoo-2']);
  });

  it('says which slugs are file names, and where they live', () => {
    expect(isDeckSlug('mono-red')).toBe(true);
    expect(isDeckSlug('../x')).toBe(false);
    expect(deckFile('mono-red', { root: '/r' })).toBe(join('/r', BUILT_DIR, 'mono-red.json'));
  });
});
