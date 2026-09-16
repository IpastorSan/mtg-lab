import { describe, expect, it } from 'vitest';

import { isUniversesBeyond, UB_SETS } from './types.js';

describe('isUniversesBeyond', () => {
  it('matches Scryfall lowercase set codes against the upper-case UB list', () => {
    expect(UB_SETS).toContain('FIN');
    expect(isUniversesBeyond({ set: 'fin' })).toBe(true);
    expect(isUniversesBeyond({ set: 'TLA' })).toBe(true);
    expect(isUniversesBeyond({ set: 'dsk' })).toBe(false);
  });
});
