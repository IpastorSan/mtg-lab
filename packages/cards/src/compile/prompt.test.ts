/**
 * The prompt, and the one thing about it that can rot on its own.
 *
 * `prompts/vocabulary.md` is a **committed copy** of what `mtg-engine schema
 * --vocabulary` prints. A copy is what the compiler needs — the prompt has to be
 * byte-stable for caching, and a clone with no Rust toolchain still has to be
 * able to typecheck and test this package — but a copy is also exactly the thing
 * that silently stops being true the first time somebody adds a verb.
 *
 * So the copy is gated: this suite builds the engine and compares the two byte
 * for byte, the same arrangement `apps/web` uses for its token stylesheet. The
 * `cargo build` makes it the slow suite in the package, and that is the price of
 * the copy being trustworthy.
 */

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { buildEngineBinary, repoRoot, resolveEngineBinary } from '@mtg-lab/engine-client';

import { buildBundle } from './bundle.js';
import { PROMPT_DIR, PROMPT_REVISION, cardTurn, promptVersion, systemPrompt } from './prompt.js';
import { toCompileInput } from './source.js';

/** A cold `cargo build` is minutes; a warm one is a moment. */
const BUILD_TIMEOUT_MS = 900_000;

const root = repoRoot();

describe('the committed vocabulary', () => {
  it(
    'is what the engine prints today',
    () => {
      buildEngineBinary(root);
      const printed = execFileSync(resolveEngineBinary(root), ['schema', '--vocabulary'], {
        encoding: 'utf8',
      });
      const committed = readFileSync(join(PROMPT_DIR, 'vocabulary.md'), 'utf8');
      expect(committed).toBe(printed);
    },
    BUILD_TIMEOUT_MS,
  );
});

describe('systemPrompt', () => {
  const prompt = systemPrompt(root);

  it('leaves no placeholder unfilled', () => {
    expect(prompt).not.toContain('{{');
  });

  it('carries the whole vocabulary, so the model can only compose', () => {
    expect(prompt).toContain('## Keyword');
    expect(prompt).toContain('### `unsupported`');
  });

  it('carries the worked examples as cards the engine really loads', () => {
    for (const name of ['Serra Angel', 'Shock', 'Pacifism', 'Bake into a Pie']) {
      expect(prompt).toContain(name);
    }
  });

  it('is the same string every time, which is what makes it cacheable', () => {
    expect(systemPrompt(root)).toBe(prompt);
  });

  it('is versioned by revision and by content, so a forgotten bump still counts', () => {
    expect(promptVersion(root)).toMatch(new RegExp(`^${String(PROMPT_REVISION)}-[0-9a-f]{8}$`));
  });
});

describe('cardTurn', () => {
  const bundle = buildBundle(
    toCompileInput({
      id: 'scry-1',
      oracle_id: 'oracle-1',
      name: 'Cloudkin Seer',
      set: 'm20',
      set_type: 'core',
      collector_number: '54',
      rarity: 'common',
      layout: 'normal',
      mana_cost: '{2}{U}',
      cmc: 3,
      type_line: 'Creature — Bird Wizard',
      oracle_text: 'Flying\nWhen this creature enters, draw a card.',
      colors: ['U'],
      color_identity: ['U'],
      keywords: ['Flying'],
      power: '2',
      toughness: '1',
      legalities: { standard: 'legal' },
      games: ['arena'],
      digital: false,
      promo: false,
      released_at: '2019-07-12',
    })!,
  );

  it('numbers the oracle lines it wants translated', () => {
    const turn = cardTurn(bundle);
    expect(turn).toContain('1. Flying');
    expect(turn).toContain('2. When this creature enters, draw a card.');
  });

  it('gives the printed facts the model may not invent', () => {
    expect(cardTurn(bundle)).toContain('- mana cost: {2}{U}');
  });

  it('is the same turn for the same bundle', () => {
    expect(cardTurn(bundle)).toBe(cardTurn(bundle));
  });
});
