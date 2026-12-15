/**
 * Assembling the halves of a `CardDef`.
 *
 * A compiled card is two halves with very different provenance: `printed`,
 * copied verbatim from the card source, and `abilities`, which the fast path or
 * the model wrote. Keeping the copying here means there is one place where the
 * printed half is built, and no path through the compiler where a model's output
 * could reach it.
 *
 * Optional fields are *omitted* rather than set to null when they are empty.
 * `exactOptionalPropertyTypes` makes that the only legal way to build them in
 * TypeScript, and it keeps a committed card file down to what the card actually
 * has, which is what makes a diff in `data/cards/compiled/` readable.
 */

import type { CardDef } from '@mtg-lab/engine-client';

import type { CompileInput } from './source.js';

/** An ability of a compiled card, as the generated types spell it. */
export type Ability = CardDef['abilities'][number];

/** One thing that happens as a spell or an ability resolves. */
export type Effect = Extract<Ability, { kind: 'spell' }>['effects'][number];

/** The printed half of a compiled card. */
export type Printed = CardDef['printed'];

/** The provenance block: the compiler's cache key, spelled out. */
export type Meta = CardDef['meta'];

/** What the compiler managed to express, and why it is not all of it. */
export type Support = CardDef['support'];

/** The version string the fast path stamps on what it writes. */
export const FAST_PATH_VERSION = 'fastpath';

/** The version string a person's card carries — the engine's examples and the tokens. */
export const HANDWRITTEN_VERSION = 'handwritten';

/**
 * How the LLM path names itself: the prompt version is part of the name, so
 * `meta` alone is enough to recompute the cache key of a card on disk.
 */
export function llmCompilerVersion(promptVersion: string): string {
  return `llm-p${promptVersion}`;
}

/**
 * How the agent route names itself: the same contract, a different transport.
 *
 * A Claude Code subagent translating an exported bundle answers to the same
 * prompt version as the API route, so a contract edit invalidates both; the
 * prefix only says which door the card came in by.
 */
export function agentCompilerVersion(promptVersion: string): string {
  return `agent-p${promptVersion}`;
}

/** The printed characteristics, copied across and never invented. */
export function printedFrom(input: CompileInput): Printed {
  const printed: Printed = {
    manaValue: Math.round(input.manaValue),
    typeLine: input.typeLine,
    // Cast rather than validated: these came out of the card source, and `ajv`
    // is about to check every one of them against the schema's own enum.
    types: [...input.types] as Printed['types'],
    oracleText: input.oracleText,
  };
  // Assigned rather than spread: `exactOptionalPropertyTypes` makes an absent
  // key and a key holding `undefined` different things, and a conditional
  // spread produces the second.
  if (input.manaCost !== '') printed.manaCost = input.manaCost;
  if (input.colors.length > 0) printed.colors = [...input.colors] as NonNullable<Printed['colors']>;
  if (input.subtypes.length > 0) printed.subtypes = [...input.subtypes];
  if (input.supertypes.length > 0) {
    printed.supertypes = [...input.supertypes] as NonNullable<Printed['supertypes']>;
  }
  if (input.power !== null) printed.power = input.power;
  if (input.toughness !== null) printed.toughness = input.toughness;
  if (input.loyalty !== null) printed.loyalty = input.loyalty;
  return printed;
}

/**
 * The verdict on a set of abilities.
 *
 * One rule, and it is the one `docs/plan.md` states: a card with any
 * `unsupported` ability is `partial`, whatever else it managed, and each such
 * ability contributes its reason. A card with none is `supported` — until its
 * generated tests say otherwise, which is MTG-23's `needs-review`.
 */
export function supportFor(abilities: readonly Ability[]): Support {
  const reasons = abilities
    .filter((ability) => ability.kind === 'unsupported')
    .map((ability) => `${ability.text}: ${ability.reason}`);
  return reasons.length === 0
    ? { status: 'supported' }
    : { status: 'partial', reasons: [...new Set(reasons)] };
}

export interface MetaOptions {
  readonly compilerVersion: string;
  readonly schemaVersion: number;
  readonly sourceHash: string;
  /** Absent when the fast path or a human wrote the card. */
  readonly model?: string;
}

export function metaFrom(options: MetaOptions): Meta {
  const meta: Meta = {
    compilerVersion: options.compilerVersion,
    schemaVersion: options.schemaVersion,
    sourceHash: options.sourceHash,
  };
  if (options.model !== undefined) meta.model = options.model;
  return meta;
}

/** The two halves, joined. */
export function assembleCard(
  input: CompileInput,
  abilities: readonly Ability[],
  meta: Meta,
): CardDef {
  return {
    key: input.oracleId,
    name: input.name,
    printed: printedFrom(input),
    abilities: [...abilities],
    support: supportFor(abilities),
    meta,
  };
}
