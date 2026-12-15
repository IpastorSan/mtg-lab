import { describe, expect, it } from 'vitest';

import { cardDocument, createEmbedder } from './embed.js';
import { EMBEDDING_DIMENSIONS } from './vec.js';

describe('cardDocument', () => {
  it('joins name, type line, mana cost and oracle text', () => {
    expect(
      cardDocument({
        name: 'Shock',
        typeLine: 'Instant',
        manaCost: '{R}',
        oracleText: 'Shock deals 2 damage to any target.',
      }),
    ).toBe('Shock. Instant. {R}. Shock deals 2 damage to any target.');
  });

  it('leaves out the parts a card does not have', () => {
    expect(
      cardDocument({
        name: 'Forest',
        typeLine: 'Basic Land — Forest',
        manaCost: '',
        oracleText: '({T}: Add {G}.)',
      }),
    ).toBe('Forest. Basic Land — Forest. ({T}: Add {G}.)');
  });

  it('puts each face of a double-faced card on its own line', () => {
    expect(
      cardDocument({
        name: 'Front // Back',
        typeLine: 'Creature — Human // Creature — Werewolf',
        manaCost: '{1}{G} // ',
        oracleText: 'Daybound\n//\nNightbound',
      }),
    ).toBe('Front. Creature — Human. {1}{G}. Daybound\nBack. Creature — Werewolf. Nightbound');
  });
});

// Downloads bge-small-en-v1.5 (~130 MB) into ~/.cache/mtg-lab/models the first
// time, so it only runs when asked: MTG_LAB_MODEL_TESTS=1.
describe.skipIf(process.env['MTG_LAB_MODEL_TESTS'] !== '1')('createEmbedder', () => {
  it('returns one unit-length 384-float vector per text', { timeout: 300_000 }, async () => {
    const embedder = await createEmbedder();
    const vectors = await embedder.embed([
      'Shock. Instant. {R}. Shock deals 2 damage to any target.',
      'Opt. Instant. {U}. Scry 1. Draw a card.',
    ]);

    expect(vectors).toHaveLength(2);
    for (const vector of vectors) {
      expect(vector).toBeInstanceOf(Float32Array);
      expect(vector).toHaveLength(EMBEDDING_DIMENSIONS);
      const norm = Math.hypot(...vector);
      expect(norm).toBeCloseTo(1, 4);
    }
  });
});
