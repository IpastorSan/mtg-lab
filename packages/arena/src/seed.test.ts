/**
 * The seed derivation, and the two properties it has to have.
 *
 * One game per index, and the same game every time: a benchmark is reproducible
 * from `--seed` and `--games` alone, or a broken game cannot be handed to
 * anybody. The FNV-1a vectors below are the standard ones, which is the point of
 * using the standard prime — the engine's own `hash_seed` multiplies by a
 * different constant (see `seed.ts`), so these numbers are the ones any FNV-1a
 * implementation would produce rather than the ones the engine would.
 */
import { describe, expect, it } from 'vitest';

import { gameSeed, hashSeed } from './seed.js';

describe('a match seed and an index', () => {
  it('folds a seed string the way FNV-1a does', () => {
    // The published test vectors: the offset basis for the empty string, and
    // the two values every FNV implementation is checked against.
    expect(hashSeed('')).toBe(0xcbf2_9ce4_8422_2325n);
    expect(hashSeed('a')).toBe(0xaf63_dc4c_8601_ec8cn);
    expect(hashSeed('foobar')).toBe(0x85944171f73967e8n);
    expect(hashSeed('benchmark')).toBe(hashSeed('benchmark'));
    expect(hashSeed('benchmark')).not.toBe(hashSeed('benchmarks'));
  });

  it('gives one game per index, and the same game every time', () => {
    expect(gameSeed('benchmark', 0)).toBe(gameSeed('benchmark', 0));
    expect(gameSeed('benchmark', 0)).not.toBe(gameSeed('benchmark', 1));
    expect(gameSeed('benchmark', 0)).not.toBe(gameSeed('other', 0));
    // Adjacent indices must not produce adjacent shuffles: that is what the
    // splitmix64 finaliser in front of the multiply is for.
    expect(gameSeed('benchmark', 1)).not.toBe(gameSeed('benchmark', 2));
  });

  it('formats a seed the way a state hash is formatted', () => {
    expect(gameSeed('benchmark', 0)).toMatch(/^[0-9a-f]{16}$/u);
  });

  it('keeps the seed it was compiled with', () => {
    // A stored replay names a game by its seed, so this number changing would
    // silently point every existing recording at a different game. They are
    // goldens, not truths: if the derivation is ever meant to move, these are
    // the lines that have to be deleted deliberately.
    expect(gameSeed('benchmark', 0)).toBe('b3d6f71fc703aa1c');
    expect(gameSeed('benchmark', 1)).toBe('faa77cdad9f089f3');
    expect(gameSeed('bench', 0)).toBe('13b552ffdfe829fb');
    // Two seeds, two games: the string is folded, not truncated.
    expect(gameSeed('bench', 0)).not.toBe(gameSeed('benchmark', 0));
  });
});
