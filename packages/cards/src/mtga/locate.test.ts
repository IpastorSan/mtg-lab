import { describe, expect, it } from 'vitest';

import { findCardDb, mtgaRootCandidates, MtgaNotFoundError } from './locate.js';

describe('findCardDb', () => {
  it('names the directory it looked in when there is no database', () => {
    expect(() => findCardDb('/nonexistent/mtga')).toThrow(MtgaNotFoundError);
    try {
      findCardDb('/nonexistent/mtga');
    } catch (error) {
      expect((error as MtgaNotFoundError).pathsTried).toEqual([
        '/nonexistent/mtga/MTGA_Data/Downloads/Raw',
      ]);
    }
  });
});

describe('mtgaRootCandidates', () => {
  it('always ends at the default Steam library', () => {
    const candidates = mtgaRootCandidates();
    expect(candidates.at(-1)).toMatch(/\.steam\/steam\/steamapps\/common\/MTGA$/);
  });
});
