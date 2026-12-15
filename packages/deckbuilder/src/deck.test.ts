import { describe, expect, it } from 'vitest';

import {
  addCard,
  cardGroup,
  colorPips,
  colorSources,
  createDeck,
  curve,
  landCount,
  removeCard,
  setCount,
  slugify,
  totalCards,
} from './deck.js';
import { fixturePool, ref } from './fixtures.js';

const pool = fixturePool();
const now = new Date('2026-12-15T12:00:00Z');

describe('createDeck', () => {
  it('starts empty, Standard, dated and slugged', () => {
    expect(createDeck('Goblins Everywhere!', { now })).toEqual({
      name: 'Goblins Everywhere!',
      slug: 'goblins-everywhere',
      format: 'standard',
      strategy: '',
      notes: '',
      main: [],
      sideboard: [],
      createdAt: '2026-12-15T12:00:00.000Z',
      updatedAt: '2026-12-15T12:00:00.000Z',
    });
  });

  it('slugs accents and punctuation away', () => {
    expect(slugify('Séance at the Café — v2')).toBe('seance-at-the-cafe-v2');
  });
});

describe('editing', () => {
  const empty = createDeck('Test', { now });

  it('adds copies to one entry per card and keeps its place', () => {
    let deck = addCard(empty, ref('Shock'), 2);
    deck = addCard(deck, ref('Murder'));
    deck = addCard(deck, ref('Shock'), 2);

    expect(deck.main).toEqual([
      { ...ref('Shock'), count: 4 },
      { ...ref('Murder'), count: 1 },
    ]);
    expect(empty.main).toEqual([]);
  });

  it('removes copies, and the entry with the last one', () => {
    let deck = addCard(empty, ref('Shock'), 3);
    deck = removeCard(deck, ref('Shock'));
    expect(deck.main).toEqual([{ ...ref('Shock'), count: 2 }]);
    expect(removeCard(deck, ref('Shock'), 9).main).toEqual([]);
  });

  it('sets a count outright, in either zone', () => {
    const deck = setCount(empty, ref('Murder'), 2, 'sideboard');
    expect(deck.sideboard).toEqual([{ ...ref('Murder'), count: 2 }]);
    expect(setCount(deck, ref('Murder'), 0, 'sideboard').sideboard).toEqual([]);
    expect(() => setCount(empty, ref('Murder'), -1)).toThrow(RangeError);
    expect(() => setCount(empty, ref('Murder'), 1.5)).toThrow(RangeError);
  });

  it('edits a card the pool does not know by its name', () => {
    const unknown = { oracleId: null, name: 'Leonin Vanguard' };
    const deck = addCard(addCard(empty, unknown, 2), { oracleId: null, name: 'leonin vanguard' });
    expect(deck.main).toEqual([{ ...unknown, count: 3 }]);
  });

  it('keeps the first printing it was given', () => {
    const deck = addCard(
      addCard(empty, { ...ref('Shock'), printing: { set: 'M19', collectorNumber: '156' } }),
      { ...ref('Shock'), printing: { set: 'FDN', collectorNumber: '88' } },
    );
    expect(deck.main[0]?.printing).toEqual({ set: 'M19', collectorNumber: '156' });
  });

  it('totals each zone', () => {
    const deck = addCard(addCard(empty, ref('Shock'), 4), ref('Murder'), 2, 'sideboard');
    expect(totalCards(deck)).toBe(4);
    expect(totalCards(deck, 'sideboard')).toBe(2);
  });
});

describe('cardGroup', () => {
  it('prints a card by its front face: land, creature or spell', () => {
    const group = (name: string) => cardGroup(pool.byId(ref(name).oracleId) ?? fail(name));
    expect(group('Plains')).toBe('lands');
    expect(group('Serra Angel')).toBe('creatures');
    expect(group('Shock')).toBe('spells');
    expect(group('Fable of the Mirror-Breaker // Reflection of Kiki-Jiki')).toBe('spells');
  });
});

function fail(name: string): never {
  throw new Error(`no ${name} in the fixture pool`);
}

describe('measuring', () => {
  let deck = createDeck('Measure', { now });
  deck = addCard(deck, ref('Shock'), 4);
  deck = addCard(deck, ref('Boros Recruit'), 2);
  deck = addCard(deck, ref('Murder'), 3);
  deck = addCard(deck, ref('Fable of the Mirror-Breaker // Reflection of Kiki-Jiki'), 1);
  deck = addCard(deck, ref('Serra Angel'), 2);
  deck = addCard(deck, ref('Colossal Dreadmaw'), 1);
  deck = addCard(deck, ref('Plains'), 10);
  deck = addCard(deck, ref('Blossoming Sands'), 2);
  deck = addCard(deck, { oracleId: null, name: 'Leonin Vanguard' }, 3);
  deck = addCard(deck, ref('Murder'), 2, 'sideboard');

  it('curves the non-land main deck, with seven and up in one bucket', () => {
    expect(curve(deck, pool)).toEqual([0, 6, 0, 4, 0, 2, 0, 1]);
  });

  it('counts pips, hybrid for both colours', () => {
    expect(colorPips(deck, pool)).toEqual({ W: 6, U: 0, B: 6, R: 7, G: 4 });
  });

  it('counts lands, basic or not', () => {
    expect(landCount(deck, pool)).toBe(12);
  });

  it('counts sources by basic type and by the mana a land says it adds', () => {
    // Plains has no text in the fixture: its type is what makes the mana.
    expect(colorSources(deck, pool)).toEqual({ W: 12, U: 0, B: 0, R: 0, G: 2 });
    const more = addCard(addCard(deck, ref('Mountain'), 3), ref('Cascading Cataracts'));
    expect(colorSources(more, pool)).toEqual({ W: 13, U: 1, B: 1, R: 4, G: 3 });
  });

  it('counts an any-colour land for all five, and spells for none', () => {
    const tower = addCard(
      addCard(createDeck('Tower', { now }), ref('Command Tower'), 2),
      ref('Shock'),
    );
    expect(colorSources(tower, pool)).toEqual({ W: 2, U: 2, B: 2, R: 2, G: 2 });
  });
});
