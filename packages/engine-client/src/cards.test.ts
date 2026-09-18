import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { repoRoot } from './binary.js';
import {
  SCHEMA_NAMES,
  cardDefViolations,
  compileSchema,
  isCardDef,
  schemaBundle,
} from './cards.js';

/** The fixture the bridge's own tests play with. */
function forest(): Record<string, unknown> {
  const path = join(repoRoot(), 'engine/crates/bridge/tests/fixtures/forest.json');
  return JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
}

describe('schemaBundle', () => {
  it('carries the five schemas the types are generated from', () => {
    const bundle = schemaBundle();
    expect(bundle.schemaVersion).toBeGreaterThan(0);
    expect(Object.keys(bundle)).toEqual(expect.arrayContaining([...SCHEMA_NAMES]));
  });

  it('exports schemas ajv will compile in strict mode', () => {
    // Strict mode refuses a keyword it does not recognise — `format: "uint32"`
    // is the one schemars keeps trying to add — so compiling every schema is
    // the check that the Rust side's export transform is still doing its job.
    // A title assertion would pass with a schema nothing can use.
    for (const name of SCHEMA_NAMES) expect(() => compileSchema(name)).not.toThrow();
  });
});

describe('cardDefViolations', () => {
  it('accepts the card the engine plays with', () => {
    expect(cardDefViolations(forest())).toEqual([]);
    expect(isCardDef(forest())).toBe(true);
  });

  it('rejects an ability whose kind the DSL does not have', () => {
    // The failure this exists to catch: a model inventing a verb. The card is
    // otherwise perfect, so nothing but the closed `kind` list can refuse it.
    const invented = {
      ...forest(),
      abilities: [{ kind: 'drainLife', text: 'Drain their soul.' }],
    };
    const violations = cardDefViolations(invented);
    expect(violations).not.toEqual([]);
    expect(violations.some((it) => it.path.startsWith('abilities'))).toBe(true);
    expect(isCardDef(invented)).toBe(false);
  });

  it('rejects a field nobody declared', () => {
    const embellished = { ...forest(), lifelink: true };
    expect(cardDefViolations(embellished)).not.toEqual([]);
  });

  it('rejects a card missing something the engine needs', () => {
    const incomplete = forest();
    delete incomplete['printed'];
    expect(cardDefViolations(incomplete)).not.toEqual([]);
  });
});
