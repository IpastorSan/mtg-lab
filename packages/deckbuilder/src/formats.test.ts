import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { readDeck } from '@mtg-lab/cards/decks';
import { describe, expect, it } from 'vitest';

import { addCard, createDeck, type Deck } from './deck.js';
import { fixturePool, ref } from './fixtures.js';
import { fromArenaText, fromListJson, toArenaText, toListJson } from './formats.js';

const pool = fixturePool();
const now = new Date('2026-12-15T12:00:00Z');

function sample(): Deck {
  let deck = createDeck('Red Deck', { now, strategy: 'Burn them out.' });
  deck = addCard(deck, { ...ref('Shock'), printing: { set: 'M19', collectorNumber: '156' } }, 4);
  deck = addCard(deck, {
    ...ref('Fable of the Mirror-Breaker // Reflection of Kiki-Jiki'),
    printing: { set: 'NEO', collectorNumber: '141' },
  });
  deck = addCard(deck, ref("Healer's Hawk"), 2);
  deck = addCard(
    deck,
    { ...ref('Mountain'), printing: { set: 'FDN', collectorNumber: '279' } },
    20,
  );
  deck = addCard(deck, { oracleId: null, name: 'Leonin Vanguard' }, 3);
  return addCard(
    deck,
    { ...ref('Murder'), printing: { set: 'FDN', collectorNumber: '65' } },
    2,
    'sideboard',
  );
}

describe('toArenaText', () => {
  it('writes Deck and Sideboard sections, front-face names and printings when known', () => {
    expect(toArenaText(sample())).toBe(
      [
        'Deck',
        '4 Shock (M19) 156',
        '1 Fable of the Mirror-Breaker (NEO) 141',
        "2 Healer's Hawk",
        '20 Mountain (FDN) 279',
        '3 Leonin Vanguard',
        '',
        'Sideboard',
        '2 Murder (FDN) 65',
        '',
      ].join('\n'),
    );
  });

  it('leaves the sideboard section out when there is none', () => {
    expect(toArenaText(addCard(createDeck('x'), ref('Shock')))).toBe('Deck\n1 Shock\n');
  });
});

describe('fromArenaText', () => {
  it('round-trips a deck', () => {
    const deck = sample();
    expect(fromArenaText(toArenaText(deck), pool, { name: deck.name, now })).toEqual({
      ...deck,
      strategy: '',
    });
  });

  it('resolves names loosely and keeps the printing it was given', () => {
    const deck = fromArenaText('2 healer’s hawk (DMU) 7\n1 fable of the mirror-breaker', pool);
    expect(deck.main).toEqual([
      { ...ref("Healer's Hawk"), count: 2, printing: { set: 'DMU', collectorNumber: '7' } },
      { ...ref('Fable of the Mirror-Breaker // Reflection of Kiki-Jiki'), count: 1 },
    ]);
  });

  it('reads the About name, and a blank line as the sideboard in the headerless form', () => {
    const deck = fromArenaText('About\nName Burn\n\n4 Shock\n4 Shock\n\n2 Murder\n', pool);
    expect(deck.name).toBe('Burn');
    expect(deck.slug).toBe('burn');
    expect(deck.main).toEqual([{ ...ref('Shock'), count: 8 }]);
    expect(deck.sideboard).toEqual([{ ...ref('Murder'), count: 2 }]);
  });

  it('keeps a card the pool does not know, unresolved', () => {
    expect(fromArenaText('Deck\n3 Leonin Vanguard (M19) 22', pool).main).toEqual([
      {
        oracleId: null,
        name: 'Leonin Vanguard',
        count: 3,
        printing: { set: 'M19', collectorNumber: '22' },
      },
    ]);
  });

  it('refuses a line that is not a card, saying which', () => {
    expect(() => fromArenaText('Deck\n4 Shock\nfour Murder', pool)).toThrow(
      'line 3: cannot read "four Murder" as a card',
    );
  });
});

describe('list form', () => {
  it('writes lines the shared decklist parser reads back', () => {
    const list = toListJson(sample(), pool);
    expect(list.cards).toEqual([
      '4 [M19:156] Shock',
      '1 [NEO:141] Fable of the Mirror-Breaker // Reflection of Kiki-Jiki',
      expect.stringMatching(/^2 \[FDN:\d+\] Healer's Hawk$/) as unknown,
      '20 [FDN:279] Mountain',
      '3 [] Leonin Vanguard',
    ]);

    const path = join(mkdtempSync(join(tmpdir(), 'deckbuilder-')), 'red.json');
    writeFileSync(path, JSON.stringify(list));
    expect(readDeck(path).entries).toHaveLength(5);

    const back = fromListJson(path, pool, { now });
    expect(back.name).toBe('Red Deck');
    expect(back.strategy).toBe('Burn them out.');
    // The printing comes back as the pool's primary, not the one written.
    expect(back.main.map(({ oracleId, name, count }) => ({ oracleId, name, count }))).toEqual(
      sample().main.map(({ oracleId, name, count }) => ({ oracleId, name, count })),
    );
    expect(back.main[0]?.printing).toEqual({ set: 'FDN', collectorNumber: '88' });
  });
});
