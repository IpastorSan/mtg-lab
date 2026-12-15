import { describe, expect, it } from 'vitest';

import { filterSql, toPoolFilter } from './filters.js';

describe('filterSql', () => {
  it('defaults to Standard-legal, no Universes Beyond', () => {
    expect(filterSql({})).toEqual({ where: 'c.legal_standard = 1 AND c.is_ub = 0', params: [] });
  });

  it('can switch both defaults off, leaving a fragment that matches everything', () => {
    expect(filterSql({ legalStandard: false, excludeUb: false })).toEqual({
      where: '1',
      params: [],
    });
  });

  it('binds every value instead of writing it into the SQL', () => {
    const hostile = "x'); DROP TABLE cards; --";
    const { where, params } = filterSql({
      colors: ['W', 'B'],
      minManaValue: 1,
      maxManaValue: 3,
      types: [hostile],
      subtypes: ['Elf'],
      keywords: ['Flying'],
      rarity: ['rare'],
    });

    expect(where).not.toContain(hostile);
    expect(where).not.toContain('Elf');
    expect(where.split('?')).toHaveLength(params.length + 1);
    expect(params).toEqual(['W', 'B', 1, 3, `%${hostile}%`, 'elf', 'flying', 'rare']);
  });

  it('reads colours as a deck: a subset, colourless included unless told otherwise', () => {
    expect(toPoolFilter({ colors: ['R'] })).toMatchObject({
      colors: ['R', 'C'],
      colorMatch: 'subset',
    });
    expect(toPoolFilter({ colors: ['R'], colorless: false }).colors).toEqual(['R']);
    expect(toPoolFilter({}).colors).toBeUndefined();
  });

  it('reads colours as the catalogue does when asked: any of them, C for colourless', () => {
    expect(toPoolFilter({ colors: ['R', 'C'], colorMatch: 'any' })).toMatchObject({
      colors: ['R', 'C'],
      colorMatch: 'any',
    });
  });

  it('restricts to a list of oracle ids, and to the supported ones on it', () => {
    const support = {
      a: { name: 'A', status: 'supported' },
      b: { name: 'B', status: 'supported' },
    } as const;
    expect(toPoolFilter({ oracleIds: ['a', 'c'] }).oracleIds).toEqual(['a', 'c']);
    expect(toPoolFilter({ oracleIds: ['a', 'c'], supported: true }, { support }).oracleIds).toEqual(
      ['a'],
    );
  });

  it('restricts to supported cards from the support index, and refuses without one', () => {
    const support = {
      a: { name: 'A', status: 'supported' },
      b: { name: 'B', status: 'partial', reasons: ['ward'] },
    } as const;
    expect(toPoolFilter({ supported: true }, { support }).oracleIds).toEqual(['a']);
    expect(() => toPoolFilter({ supported: true })).toThrow(/support index/);
  });
});
