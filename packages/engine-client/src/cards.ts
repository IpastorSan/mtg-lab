/**
 * Checking a card against the schema, here rather than over the wire.
 *
 * The bridge's `validate_card` is the authority — it runs the same serde types
 * the engine plays with, plus the cross-field rules a schema cannot express. But
 * the card compiler will write thousands of cards and wants to know *while it is
 * writing one* whether a shape is even legal, and a model's structured output is
 * steered by this very schema, so having `ajv` in process is worth its weight:
 * a wrong `kind` is caught in the loop that produced it, without a round trip.
 *
 * Read it as a fast filter, never as permission: a card that passes here still
 * goes through `validate_card` before a game is played with it.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// The named export, not the default one: `ajv` is CommonJS, and this workspace
// does not turn on `esModuleInterop`, so a default import would be the module
// namespace rather than the class. Node resolves the name at runtime too.
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js';

import { repoRoot } from './binary.js';
import type { CardDef } from './generated/card-def.js';
import type { SchemaBundle, Violation } from './types.js';

/** Where the committed bundle sits, relative to the repository root. */
const SCHEMA_PATH = 'packages/engine-client/src/generated/schema.json';

/** The bundle, read once. */
let bundle: SchemaBundle | undefined;

/** The compiled `CardDef` validator, built once. */
let validator: ValidateFunction | undefined;

/**
 * The schemas `pnpm engine-client gen-types` last wrote.
 *
 * Read from disk rather than `import`ed: a 140 kB JSON literal in the type
 * graph is a real cost to every `tsc` run in the workspace, and nothing here
 * needs the compiler to know the shape of a schema.
 */
export function schemaBundle(): SchemaBundle {
  bundle ??= JSON.parse(readFileSync(join(repoRoot(), SCHEMA_PATH), 'utf8')) as SchemaBundle;
  return bundle;
}

/**
 * Everything `ajv` finds wrong with a card; empty means the shape is right.
 *
 * "Right" is strict: the DSL denies unknown fields and closes every `kind` list,
 * so a hallucinated `"kind": "drainLife"` or a stray `"lifelink": true` is a
 * violation here and not something that quietly loads.
 */
export function cardDefViolations(card: unknown): Violation[] {
  const validate = cardValidator();
  if (validate(card)) return [];
  return (validate.errors ?? []).map(toViolation);
}

/** Whether a value is a card the DSL can express. */
export function isCardDef(card: unknown): card is CardDef {
  return cardValidator()(card);
}

/** The `CardDef` validator, compiled on first use. */
function cardValidator(): ValidateFunction {
  validator ??= new Ajv2020({ allErrors: true, strict: true }).compile(schemaBundle().cardDef);
  return validator;
}

/** An `ajv` error, in the shape the bridge reports its own violations in. */
function toViolation(error: ErrorObject): Violation {
  const path = error.instancePath === '' ? '' : error.instancePath.slice(1).replaceAll('/', '.');
  return { path, message: error.message ?? 'is not what the schema allows' };
}
