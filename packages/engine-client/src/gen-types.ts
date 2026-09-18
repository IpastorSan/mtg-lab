/**
 * `pnpm engine-client gen-types` — the TypeScript half of the contract.
 *
 * Runs `mtg-engine schema`, writes the bundle out as `generated/schema.json`
 * (what `ajv` validates cards against at runtime) and turns each of its five
 * schemas into a `.ts` file of interfaces. Everything under `generated/` is
 * committed: a clone should typecheck without a Rust toolchain, and a diff in
 * there is the only visible sign that the protocol moved, which is exactly the
 * review you want.
 *
 * Run it whenever a card DSL type, a decision, a view or an event changes on
 * the Rust side. Nothing regenerates on the fly — a build that quietly rewrites its own
 * contract cannot fail a review.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { compile } from 'json-schema-to-typescript';

import { repoRoot, resolveEngineBinary } from './binary.js';
import type { SchemaBundle } from './types.js';

/** The keys of the bundle that carry a schema. */
type SchemaName = Exclude<keyof SchemaBundle, '$id' | 'schemaVersion'>;

/** One schema in the bundle, and the module it becomes. */
interface Target {
  /** Its key in the bundle `mtg-engine schema` prints. */
  readonly key: SchemaName;
  /** The root type's name. */
  readonly name: string;
  /** The file it is written to. */
  readonly file: string;
}

/** The five schemas, in the order the generated files read best. */
const TARGETS: readonly Target[] = [
  { key: 'cardDef', name: 'CardDef', file: 'card-def.ts' },
  { key: 'playerView', name: 'PlayerView', file: 'player-view.ts' },
  { key: 'decisionRequest', name: 'DecisionRequest', file: 'decision-request.ts' },
  { key: 'decision', name: 'Decision', file: 'decision.ts' },
  { key: 'gameEvent', name: 'GameEvent', file: 'game-event.ts' },
];

const root = repoRoot();
const binary = resolveEngineBinary(root);
const output = join(root, 'packages/engine-client/src/generated');

const printed = execFileSync(binary, ['schema'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const bundle = JSON.parse(printed) as Partial<SchemaBundle>;

mkdirSync(output, { recursive: true });
writeFileSync(join(output, 'schema.json'), printed);

for (const target of TARGETS) {
  const schema = bundle[target.key];
  if (schema === undefined) {
    throw new Error(`\`${binary} schema\` printed no \`${target.key}\`; is the binary current?`);
  }
  const source = await compile(schema, target.name, {
    bannerComment: banner(target),
    additionalProperties: false,
    declareExternallyReferenced: true,
  });
  writeFileSync(join(output, target.file), source);
  process.stdout.write(`${target.file}\n`);
}

/** What every generated file says about itself. */
function banner(target: Target): string {
  return [
    '/* eslint-disable */',
    '/**',
    ` * ${target.name}, generated from \`mtg-engine schema\` by \`pnpm engine-client gen-types\`.`,
    ' *',
    ' * Do not edit: the Rust types in `engine/crates` are the original, and the',
    ' * next generation overwrites whatever is here.',
    ' */',
  ].join('\n');
}
