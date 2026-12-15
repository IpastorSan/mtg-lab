/**
 * The summaries `cards test` and `cards ingest` print, on three cards: one
 * clean, one whose only failure is the line it records as `unsupported`, and one
 * whose translation is wrong. The second is `partial` — accepted, waiting on the
 * engine — and must never be counted with the third, which waits on a person.
 */

import { describe, expect, it } from 'vitest';

import type { CardDef } from '@mtg-lab/engine-client';

import type { IngestedCard } from '../compile/ingest.js';
import type { CardReview, ClassifiedFailure, ReviewStatus } from '../compile/tests/review.js';
import type { TestedCard } from '../compile/tests/session.js';
import { render as renderIngest } from './ingest.js';
import { render as renderTests } from './tests.js';

function review(name: string, status: ReviewStatus, failures: ClassifiedFailure[]): CardReview {
  return { name, key: `test:${name}`, scenarios: [], skipped: [], failures, status, markdown: '' };
}

const REVIEWS = [
  review('clean', 'supported', []),
  review('gap-only', 'partial', [{ kind: 'vocabulary-gap', test: 'cast', failures: [] }]),
  review('wrong', 'needs-review', [{ kind: 'card-compile-wrong', test: 'cast', failures: [] }]),
];

function tested(it: CardReview): TestedCard {
  const card = { key: it.key, name: it.name } as CardDef;
  return { card, review: it, compiles: 1, written: 0, report: null };
}

function ingested(it: CardReview): IngestedCard {
  return { dir: `${it.name}--00000000`, status: it.status, violations: [], review: it };
}

/** The value of one row of a `table` (`  <value>  <label>`), by its label. */
function row(text: string, label: string): string | undefined {
  const line = text.split('\n').find((it) => it.endsWith(`  ${label}`));
  return line?.trim().split(/\s+/)[0];
}

describe('the summaries count partial apart from needs-review', () => {
  it('in `cards test`', () => {
    const text = renderTests(REVIEWS.map(tested), false, false);
    expect(row(text, 'cards supported')).toBe('1');
    expect(row(text, 'cards partial (a vocabulary gap)')).toBe('1');
    expect(row(text, 'cards needing review')).toBe('1');
    expect(text).toContain('wrong (card-compile-wrong)');
    expect(text).not.toContain('gap-only (');
  });

  it('in `cards ingest`', () => {
    const text = renderIngest([
      ...REVIEWS.map(ingested),
      { dir: 'bad--00000000', status: 'rejected', violations: [], review: null },
    ]);
    expect(text).toMatch(/gap-only--00000000\s+partial/);
    expect(text).toContain('1 supported, 1 partial, 1 needs-review, 1 rejected');
  });
});

describe('`cards ingest` never calls an untested card supported in silence', () => {
  const played = {
    scenario: { name: 'cast', setup: { players: [{}, {}] } },
    source: 'baseline' as const,
    passed: true,
    failures: [],
    refused: null,
  };

  it('says why a card has no committed scenario, and counts it', () => {
    const untested = {
      ...review('scatter', 'supported', []),
      skipped: [{ what: 'cast', why: 'the target is on the stack' }],
    };
    const text = renderIngest([ingested(untested)]);
    expect(text).toMatch(
      /scatter--00000000\s+supported\s+0\/0 scenarios; none committed — cast: the target is on the stack/,
    );
    expect(text).toContain(
      '1 supported, 0 partial, 0 needs-review, 0 rejected, 1 with no committed scenario',
    );
  });

  it("counts a card whose only scenario was dropped as the generator's mistake", () => {
    const dropped = {
      ...review('gate', 'supported', [{ kind: 'test-wrong', test: 'cast', failures: [] }]),
      scenarios: [{ ...played, passed: false }],
    };
    expect(renderIngest([ingested(dropped)])).toContain(
      '"cast" failed for a reason not the card\'s',
    );
  });

  it('says nothing more for a card with a committed scenario', () => {
    const text = renderIngest([
      ingested({ ...review('bear', 'supported', []), scenarios: [played] }),
    ]);
    expect(text).not.toContain('none committed');
    expect(text).not.toContain('with no committed scenario');
  });
});
