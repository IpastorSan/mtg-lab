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

/**
 * Which of the bundle's schemas to check against.
 *
 * Read off {@link SchemaBundle} rather than listed again, so a schema the engine
 * starts exporting is one edit away from being checkable here instead of two —
 * and `cards.test.ts` compiles every one of them under `ajv` strict, which is
 * what catches a keyword the exported schema should not carry.
 */
type SchemaName = Exclude<keyof SchemaBundle, '$id' | 'schemaVersion'>;

/** The bundle, read once. */
let bundle: SchemaBundle | undefined;

/** The compiled validators, one per schema, built on first use. */
const validators = new Map<SchemaName, ValidateFunction>();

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
  return violations('cardDef', card);
}

/** Whether a value is a card the DSL can express. */
export function isCardDef(card: unknown): card is CardDef {
  return validatorFor('cardDef')(card);
}

/**
 * Everything wrong with a question the engine might ask; empty means it is one.
 *
 * For the hand-built request fixtures a renderer is tested against: twelve of
 * the fifteen kinds are ones the engine cannot emit yet, and without this the
 * only thing standing between a fixture and the protocol is a human eye.
 */
export function decisionRequestViolations(request: unknown): Violation[] {
  return violations('decisionRequest', request);
}

/** Everything wrong with an answer to one; empty means the engine would read it. */
export function decisionViolations(decision: unknown): Violation[] {
  return violations('decision', decision);
}

/** Everything wrong with a view of the game; empty means it is one. */
export function playerViewViolations(view: unknown): Violation[] {
  return violations('playerView', view);
}

/** Everything wrong with something the engine says happened. */
export function gameEventViolations(event: unknown): Violation[] {
  return violations('gameEvent', event);
}

/** Every schema in the bundle, for a caller that wants to check them all. */
export const SCHEMA_NAMES = [
  'cardDef',
  'playerView',
  'decisionRequest',
  'decision',
  'gameEvent',
] as const satisfies readonly SchemaName[];

/**
 * Compile one of the bundle's schemas, so a caller can find out that it does.
 *
 * `ajv` in strict mode refuses a keyword it does not know, so "it compiles" is
 * the real assertion about an exported schema — the one thing a title check
 * cannot make.
 */
export function compileSchema(schema: SchemaName): void {
  validatorFor(schema);
}

/** Whatever `ajv` finds wrong with `value` against one of the five schemas. */
function violations(schema: SchemaName, value: unknown): Violation[] {
  const validate = validatorFor(schema);
  if (validate(value)) return [];
  return (validate.errors ?? []).map(toViolation);
}

/**
 * One schema's validator, compiled on first use.
 *
 * An `Ajv` instance each: the five schemas are separate documents that reuse
 * `$id`s between them, and one instance holding them all would reject the second
 * as a duplicate.
 */
function validatorFor(schema: SchemaName): ValidateFunction {
  let compiled = validators.get(schema);
  if (compiled === undefined) {
    compiled = new Ajv2020({ allErrors: true, strict: true }).compile(schemaBundle()[schema]);
    validators.set(schema, compiled);
  }
  return compiled;
}

/** An `ajv` error, in the shape the bridge reports its own violations in. */
function toViolation(error: ErrorObject): Violation {
  const path = error.instancePath === '' ? '' : error.instancePath.slice(1).replaceAll('/', '.');
  return { path, message: error.message ?? 'is not what the schema allows' };
}
