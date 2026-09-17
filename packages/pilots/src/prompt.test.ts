/**
 * The system prompt, held to the two things code can check about prose.
 *
 * It has to be **long enough to cache** — Haiku 4.5 silently declines to cache a
 * prefix under 4096 tokens, and the system prompt is the only stable prefix a
 * pilot has, so a well-meaning edit that trims it is a tripled bill with no
 * error message anywhere. And it has to **say the same thing the code does**:
 * the field names it tells the model to fill in are the field names
 * `src/choice.ts` builds a schema out of, and a prompt that drifted from the
 * schema is how a pilot ends up answering a different question.
 */
import { describe, expect, it } from 'vitest';

import { PROMPT_MINIMUM_CHARS, PROMPT_REVISION, pilotPrompt } from './prompt.js';
import { REASONING_LIMIT } from './choice.js';

describe('the prompt is long enough to cache', () => {
  it('clears the floor Haiku 4.5 will not cache below', () => {
    expect(pilotPrompt().text.length).toBeGreaterThanOrEqual(PROMPT_MINIMUM_CHARS);
  });
});

describe('the prompt says what the schema does', () => {
  const text = pilotPrompt().text;

  it('names every field a decision can ask for', () => {
    for (const field of [
      'choice',
      'ids',
      'attackers',
      'blocks',
      'amounts',
      'value',
      'top',
      'rest',
      'yes',
    ]) {
      expect(text, field).toContain(`\`${field}`);
    }
  });

  it('states the reasoning limit the schema enforces', () => {
    expect(text).toContain(`at most ${String(REASONING_LIMIT)} characters`);
  });

  it('teaches keep-or-mulligan rather than yes-or-no', () => {
    expect(text).toContain('`choice=keep`');
    expect(text).toContain('`choice=mulligan`');
    expect(text).toContain('There is no yes and no here.');
  });

  it('warns about the blocks that get an answer refused', () => {
    expect(text).toContain('menace');
    expect(text).toMatch(/blocker first,\s*\n?\s*attacker second/u);
  });

  it('says where power and toughness come from', () => {
    expect(text).toContain('The board line is current; the reference is what was printed.');
  });
});

describe('the version', () => {
  it('is the revision and a hash of the text', () => {
    expect(pilotPrompt().version).toMatch(
      new RegExp(`^${String(PROMPT_REVISION)}-[0-9a-f]{8}$`, 'u'),
    );
  });

  it('is the same every time, because the text is read once', () => {
    expect(pilotPrompt().version).toBe(pilotPrompt().version);
    expect(pilotPrompt()).toBe(pilotPrompt());
  });
});
