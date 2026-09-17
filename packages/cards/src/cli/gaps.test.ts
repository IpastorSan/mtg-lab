/**
 * The gap report, on cards small enough to read.
 *
 * The two decisions worth pinning are what a gap is *named* — the proposal's
 * verb, or the reason when the model could not name one — and that twenty cards
 * wanting `exile` are one file rather than twenty. Everything else is a report.
 */

import { describe, expect, it } from 'vitest';

import type { CardDef } from '@mtg-lab/engine-client';

import { collectGaps, gapName, gapReadme } from './gaps.js';

function card(name: string, abilities: CardDef['abilities']): CardDef {
  return {
    key: `test:${name.toLowerCase()}`,
    name,
    printed: {
      manaValue: 1,
      typeLine: 'Creature — Bear',
      types: ['creature'],
      oracleText: '',
    },
    abilities,
    support: { status: 'partial' },
    meta: { compilerVersion: 'llm-p1-abcd', schemaVersion: 2, sourceHash: 'x' },
  };
}

const EXILE = {
  kind: 'unsupported' as const,
  text: 'Exile target creature.',
  reason: 'no `exile` verb',
  proposal: {
    name: 'exile',
    description: 'Move a permanent to exile.',
    exampleParams: { target: { kind: 'object' } },
  },
};

describe('gapName', () => {
  it('is the proposal verb when the model named one', () => {
    expect(gapName(EXILE)).toBe('exile');
  });

  it('falls back to the reason when it did not', () => {
    expect(
      gapName({ kind: 'unsupported', text: 'Ward {2}', reason: 'ward is not implemented' }),
    ).toBe('ward is not implemented');
  });

  it('is nothing at all for a line with neither', () => {
    expect(gapName({ kind: 'unsupported', text: 'Ward {2}', reason: '  ' })).toBeNull();
  });
});

describe('collectGaps', () => {
  it('folds every card that wants one verb into one gap', () => {
    const gaps = collectGaps([
      card('A', [EXILE]),
      card('B', [EXILE]),
      card('C', [{ kind: 'unsupported', text: 'Ward {2}', reason: 'no ward' }]),
    ]);

    expect(gaps.map((gap) => gap.name)).toEqual(['exile', 'no ward']);
    expect(gaps[0]?.cards.map((it) => it.name)).toEqual(['A', 'B']);
    expect(gaps[0]?.description).toBe('Move a permanent to exile.');
    expect(gaps[1]?.description).toBe('');
    expect(gaps[1]?.reasons).toEqual(['no ward']);
  });

  it('keeps one entry per card per line, so a re-print is not two gaps', () => {
    const gaps = collectGaps([card('A', [EXILE, EXILE])]);
    expect(gaps[0]?.cards).toHaveLength(1);
  });

  it('ignores every ability the compiler could express', () => {
    const gaps = collectGaps([
      card('Bear', [{ kind: 'keyword', text: 'Flying', keyword: { kind: 'flying' } }]),
    ]);
    expect(gaps).toEqual([]);
  });
});

describe('gapReadme', () => {
  it('lists the gap, what it would do, and how much of a deck waits on it', () => {
    const gaps = collectGaps([card('A', [EXILE])]);
    const readme = gapReadme(gaps, new Map([['exile', 43]]));
    expect(readme).toContain('| 43 | 1 | `exile` | Move a permanent to exile. |');
  });

  it('says so when there is nothing missing', () => {
    expect(gapReadme([], new Map())).toContain('every line of every compiled card is expressible');
  });
});
