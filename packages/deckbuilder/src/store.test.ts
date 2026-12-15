import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { addCard, createDeck } from './deck.js';
import { ref } from './fixtures.js';
import { BUILT_DIR, deleteDeck, listDecks, loadDeck, saveDeck, unusedName } from './store.js';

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
});
