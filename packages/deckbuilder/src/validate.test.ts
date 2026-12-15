import { describe, expect, it } from 'vitest';

import { addCard, createDeck, removeCard, type CardRef, type Deck } from './deck.js';
import { fixturePool, ref } from './fixtures.js';
import { isLegal, validateDeck } from './validate.js';

const pool = fixturePool();

/** A legal sixty: 4 Shock, 4 Murder, 4 Healer's Hawk, 48 Plains. */
function legal(): Deck {
  let deck = createDeck('Legal', { now: new Date(0) });
  deck = addCard(deck, ref('Shock'), 4);
  deck = addCard(deck, ref('Murder'), 4);
  deck = addCard(deck, ref("Healer's Hawk"), 4);
  return addCard(deck, ref('Plains'), 48);
}

/** The legal sixty with `count` Plains swapped for this card. */
function swap(card: CardRef, count: number): Deck {
  return addCard(removeCard(legal(), ref('Plains'), count), card, count);
}

describe('validateDeck', () => {
  it('passes a legal sixty, basics over four copies included', () => {
    expect(validateDeck(legal(), pool)).toEqual([]);
  });

  it('wants sixty cards in the main deck', () => {
    const short = removeCard(legal(), ref('Plains'), 2);
    expect(validateDeck(short, pool)).toEqual([
      {
        rule: 'deck-size',
        severity: 'error',
        message: 'the main deck has 58 cards; Standard needs at least 60',
      },
    ]);
    const long = addCard(legal(), ref('Plains'), 1);
    expect(validateDeck(long, pool)).toMatchObject([{ rule: 'deck-size', severity: 'warning' }]);
    expect(isLegal(validateDeck(long, pool))).toBe(true);
  });

  it('allows fifteen sideboard cards and no more', () => {
    const deck = addCard(legal(), ref('Plains'), 16, 'sideboard');
    expect(validateDeck(deck, pool)).toMatchObject([
      { rule: 'sideboard-size', message: 'the sideboard has 16 cards; Standard allows at most 15' },
    ]);
  });

  it('refuses a fifth copy, counting the sideboard', () => {
    const fifth = addCard(legal(), ref('Shock'), 1, 'sideboard');
    expect(validateDeck(fifth, pool)).toEqual([
      {
        rule: 'copies',
        severity: 'error',
        message: 'Shock: 5 copies across main deck and sideboard; Standard allows at most 4',
        card: 'Shock',
      },
    ]);
  });

  it('lets a card that says so run more than four', () => {
    expect(validateDeck(swap(ref('Relentless Rats'), 12), pool)).toEqual([]);
  });

  it('refuses a Universes Beyond card by name and set', () => {
    expect(validateDeck(swap(ref('Cloud, Midgar Mercenary'), 2), pool)).toEqual([
      {
        rule: 'universes-beyond',
        severity: 'error',
        message:
          'Cloud, Midgar Mercenary (2 copies) is Universes Beyond (FIN), which the benchmark excludes',
        card: 'Cloud, Midgar Mercenary',
      },
    ]);
  });

  it('knows a UB card the pool left out by the printing the list named', () => {
    const card = {
      oracleId: null,
      name: 'Leonardo',
      printing: { set: 'TMT', collectorNumber: '1' },
    };
    expect(validateDeck(swap(card, 1), pool)).toMatchObject([
      { rule: 'universes-beyond', message: expect.stringContaining('(TMT)') as unknown },
    ]);
  });

  it('refuses a card that is not Standard-legal', () => {
    expect(validateDeck(swap(ref('Ancient Relic'), 1), pool)).toEqual([
      {
        rule: 'not-legal',
        severity: 'error',
        message: 'Ancient Relic (1 copy) is not Standard-legal',
        card: 'Ancient Relic',
      },
    ]);
  });

  it('names each card the pool does not know rather than throwing', () => {
    const deck = swap({ oracleId: null, name: 'Leonin Vanguard' }, 3);
    expect(validateDeck(deck, pool)).toEqual([
      {
        rule: 'not-in-pool',
        severity: 'error',
        message:
          'Leonin Vanguard (3 copies) is not in the Standard pool: not Standard-legal on Arena, or misspelt',
        card: 'Leonin Vanguard',
      },
    ]);
  });

  it('warns, without failing, about cards the engine cannot play yet', () => {
    const support = {
      [ref('Shock').oracleId]: { name: 'Shock', status: 'supported' as const },
      [ref('Murder').oracleId]: {
        name: 'Murder',
        status: 'unsupported' as const,
        reasons: ['no destroy verb'],
      },
      [ref('Plains').oracleId]: { name: 'Plains', status: 'supported' as const },
    };
    const violations = validateDeck(legal(), pool, { support });

    expect(violations).toEqual([
      {
        rule: 'engine-support',
        severity: 'warning',
        message: 'Murder is unsupported in the engine: no destroy verb',
        card: 'Murder',
      },
      {
        rule: 'engine-support',
        severity: 'warning',
        message: "Healer's Hawk is not compiled yet, so the engine cannot play it",
        card: "Healer's Hawk",
      },
    ]);
    expect(isLegal(violations)).toBe(true);
  });
});
