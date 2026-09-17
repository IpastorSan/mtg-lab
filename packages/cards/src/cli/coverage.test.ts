/**
 * Coverage, on a deck written for the test.
 *
 * The arithmetic is the point — four copies of a card that does not work is four
 * copies, not one — and so is the difference between the verdicts: a `partial`
 * card plays, a `needs-review` card must not be counted as playable, and a card
 * nobody has compiled yet is a third thing again. A deck file is written to a
 * temporary directory rather than read from `data/decks/starters/`, so this test
 * says the same thing whatever the benchmark's decks happen to contain.
 */

import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { cover } from './coverage.js';
import { standardDeckNames, listStandardStarters } from './starters.js';

/** A deck of four-ofs, the way Arena writes one. */
function deckFile(lines: readonly string[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'mtg-deck-'));
  const path = join(dir, 'test.json');
  writeFileSync(
    path,
    JSON.stringify({ name: 'Test Deck', cards: lines.map((line) => `4 [TST:1] ${line}`) }),
  );
  return path;
}

describe('cover', () => {
  it('counts by copy, which is what a deck is made of', () => {
    const path = deckFile(['Fine', 'Fine Too', 'Missing']);
    const report = cover(
      path,
      new Map([
        ['Fine', { name: 'Fine', status: 'supported' }],
        ['Fine Too', { name: 'Fine Too', status: 'supported' }],
      ]),
    );

    expect(report.copies).toBe(12);
    expect(report.playableCopies).toBe(8);
    expect(report.supportedCopies).toBe(8);
    expect(report.missing).toBe(1);
    expect(report.missingCards.map((card) => card.name)).toEqual(['Missing']);
  });

  it('counts a partial card as playable and a needs-review card as not', () => {
    const path = deckFile(['Part', 'Wrong']);
    const report = cover(
      path,
      new Map([
        ['Part', { name: 'Part', status: 'partial', reasons: ['Ward {2}: no ward'] }],
        ['Wrong', { name: 'Wrong', status: 'needs-review' }],
      ]),
    );

    expect(report.playableCopies).toBe(4);
    expect(report.supportedCopies).toBe(0);
    expect(report.needsReview).toBe(1);
    expect(report.reviewCards.map((card) => card.name)).toEqual(['Wrong']);
  });

  it('weights the missing vocabulary by copies in the deck', () => {
    const path = deckFile(['Part', 'Also Part']);
    const report = cover(
      path,
      new Map([
        ['Part', { name: 'Part', status: 'partial', reasons: ['Ward {2}: no ward'] }],
        ['Also Part', { name: 'Also Part', status: 'partial', reasons: ['Ward {2}: no ward'] }],
      ]),
    );

    expect(report.reasons).toEqual([{ reason: 'Ward {2}: no ward', copies: 8 }]);
  });

  it('folds duplicates into one card with four copies', () => {
    const path = deckFile(['Fine', 'Fine', 'Fine', 'Fine']);
    const report = cover(path, new Map([['Fine', { name: 'Fine', status: 'supported' }]]));

    expect(report.cards).toBe(1);
    expect(report.copies).toBe(16);
  });
});

describe('the starter decks', () => {
  it('finds the Standard ones in the README table the scraper wrote', () => {
    const names = standardDeckNames();
    expect(names.length).toBeGreaterThan(0);
    expect(names).toContain('cat-attack');
    expect(names).not.toContain('keep-the-peace');
  });

  it('resolves them to files that exist', () => {
    const files = listStandardStarters();
    expect(files.length).toBe(standardDeckNames().length);
    for (const file of files) expect(file).toMatch(/data\/decks\/starters\/.+\.json$/);
  });
});
