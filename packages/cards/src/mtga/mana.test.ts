import { describe, expect, it } from 'vitest';

import { normalizeOracle, parseManaCost, stripHtmlTags } from './mana.js';

describe('parseManaCost', () => {
  it('reads a plain generic-plus-coloured cost', () => {
    expect(parseManaCost('o3oWoW')).toEqual({ manaCost: '{3}{W}{W}', manaValue: 5 });
  });

  it('counts a hybrid group as one', () => {
    expect(parseManaCost('o(B/G)o2')).toEqual({ manaCost: '{B/G}{2}', manaValue: 3 });
  });

  it('counts X as zero', () => {
    expect(parseManaCost('oXoUoR')).toEqual({ manaCost: '{X}{U}{R}', manaValue: 2 });
  });

  it('keeps phyrexian and two-digit generic costs', () => {
    expect(parseManaCost('o(W/P)')).toEqual({ manaCost: '{W/P}', manaValue: 1 });
    expect(parseManaCost('o12')).toEqual({ manaCost: '{12}', manaValue: 12 });
  });

  it('handles a card with no mana cost', () => {
    expect(parseManaCost('')).toEqual({ manaCost: '', manaValue: 0 });
  });
});

describe('normalizeOracle', () => {
  it('drops the o from inline glyphs', () => {
    expect(normalizeOracle('{oT}: Add {oG}.')).toBe('{T}: Add {G}.');
  });

  it('strips markup', () => {
    expect(normalizeOracle('Other Angels you control get <nobr>+1/+1</nobr>.')).toBe(
      'Other Angels you control get +1/+1.',
    );
  });

  it('leaves already-oracle text alone', () => {
    expect(normalizeOracle('{2}{W}: Untap CARDNAME.')).toBe('{2}{W}: Untap CARDNAME.');
  });
});

describe('stripHtmlTags', () => {
  it('removes every tag', () => {
    expect(stripHtmlTags('<i>Flying</i><br>First strike')).toBe('FlyingFirst strike');
  });
});
