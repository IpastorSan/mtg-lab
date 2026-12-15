/**
 * The LLM half of the compiler: one card in, a validated `CardDef` out.
 *
 * Three decisions are worth reading before the code.
 *
 * **The output schema is the engine's.** `output_config.format` takes a raw JSON
 * Schema — `{type: "json_schema", schema}` — and the schema handed over is built
 * from `mtg-engine schema`'s own `cardDef`: its `abilities` property verbatim and
 * its 31 `$defs` carried across whole, wrapped in the two scalars the compiler
 * also wants. So the model is constrained by the same document the Rust types
 * generate and `ajv` validates against, and a verb added in Rust reaches the
 * model the moment `gen-types` is re-run. The zod path (`zodOutputFormat`) is
 * *not* used: mirroring 172 variants in zod would be a second copy of the DSL,
 * and a second copy is the thing this seam exists to avoid.
 *
 * The cost of the raw path is that the SDK cannot type what comes back — its
 * `parsed_output` is `null` unless the format carries a `parse` function — so the
 * text block is parsed here and checked by `ajv` before anything reads a field
 * of it. That check is not a formality: structured output constrains the shape,
 * not the cross-field rules.
 *
 * **Validation is three checks, in widening circles.** `ajv` against the
 * committed schema, which is in-process and catches a hallucinated `kind`; then
 * that every ability's `text` is really part of the card's oracle text, which is
 * the check `carddsl::validate` says belongs to the compiler because only the
 * compiler knows how the text was split; then `validate_card` over the bridge,
 * which runs the engine's own serde types and its cross-field rules. Everything
 * they find goes back to the model in one message — all of it, not the first —
 * and it gets one more attempt. Two attempts total: the review loop that
 * escalates further is MTG-23's.
 *
 * **The client is an interface.** {@link CompilerClient} is the two methods this
 * module uses, so the tests drive the whole path — retry, `partial`, usage
 * accounting — against a canned answer, with no key and no network.
 */

import Anthropic from '@anthropic-ai/sdk';
import {
  cardDefViolations,
  schemaBundle,
  type CardDef,
  type SchemaBundle,
  type ValidateCardResult,
  type Violation,
} from '@mtg-lab/engine-client';

import type { CompileBundle } from './bundle.js';
import {
  assembleCard,
  llmCompilerVersion,
  metaFrom,
  type Ability,
  type Meta,
  type MetaOptions,
} from './carddef.js';
import { cardTurn, promptVersion, systemPrompt } from './prompt.js';
import { stripReminderText } from './text.js';

/** The default compile model. Opus is MTG-23's, on a retry after a failed test. */
export const DEFAULT_MODEL = 'claude-sonnet-5';

/** How many times one card is asked for, counting the first. */
export const MAX_ATTEMPTS = 2;

/**
 * Streaming, so a long answer cannot hit the SDK's HTTP timeout, which means
 * `max_tokens` can be generous: a card with fifteen abilities is long.
 */
const MAX_TOKENS = 64_000;

/**
 * Dollars per million tokens, cached from the Claude API docs on 2026-09-17.
 *
 * Only used to print what a run cost, never to decide anything, so a price that
 * has moved makes a report wrong and nothing else. A model that is not in the
 * table reports no cost rather than a made-up one.
 */
export const MODEL_PRICES: Readonly<Record<string, { input: number; output: number }>> = {
  'claude-sonnet-5': { input: 2, output: 10 },
  'claude-opus-5': { input: 5, output: 25 },
  'claude-haiku-4-5': { input: 1, output: 5 },
};

/** A cache read costs a tenth of an input token. */
export const CACHE_READ_MULTIPLIER = 0.1;

/** A cache write at the five-minute TTL costs a quarter more than one. */
export const CACHE_WRITE_MULTIPLIER = 1.25;

/** What the model is asked to return, and what `ajv` checks it did. */
export interface CompileOutput {
  readonly abilities: readonly Ability[];
  /** One or two sentences for whoever reviews the card. */
  readonly notes: string;
  /** 0–1. Below 0.7 the model is saying a human should look. */
  readonly confidence: number;
}

/**
 * What a failed test tells the model when the card is asked for again.
 *
 * This is the review loop's input: the abilities it wrote last time, the
 * scenarios that did not hold, and what the engine said when they did not. All
 * three, because any one of them alone leaves the model guessing which of the
 * three things it got wrong — the translation, the board, or the rules.
 */
export interface RecompileHint {
  readonly previous: readonly Ability[];
  readonly failingTests: readonly {
    readonly test: string;
    readonly failures: readonly { readonly at: string; readonly message: string }[];
  }[];
  readonly engineErrors: readonly string[];
}

/**
 * The slice of the Anthropic SDK this module uses.
 *
 * Structural, so a real `new Anthropic()` satisfies it and a test's stub does
 * too without either knowing about the other.
 */
export interface CompilerClient {
  readonly messages: {
    stream(params: Anthropic.MessageStreamParams): {
      finalMessage(): Promise<Anthropic.Message>;
    };
  };
}

/** The slice of the bridge client the compiler uses: one method. */
export interface CardValidator {
  validateCard(card: unknown): Promise<ValidateCardResult>;
}

/** What one card cost, in tokens and in dollars. */
export interface CompileUsage {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheCreationTokens: number;
  readonly cacheReadTokens: number;
  /** `null` when the model is not in {@link MODEL_PRICES}. */
  readonly costUsd: number | null;
}

/** One card's trip through the model. */
export interface CompileResult {
  readonly card: CardDef;
  readonly output: CompileOutput;
  /** How many requests it took; 2 means the first answer was rejected. */
  readonly attempts: number;
  /** What was wrong with each rejected answer, in order. */
  readonly rejected: readonly (readonly Violation[])[];
  readonly usage: CompileUsage;
}

export interface CompileOptions {
  readonly client: CompilerClient;
  /** The bridge. Optional so a unit test can run without a built engine. */
  readonly validator?: CardValidator | null;
  readonly model?: string;
  /** How hard the model thinks; `high` unless the review loop escalates. */
  readonly effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  /** What the previous attempt got wrong, when this is a repair. */
  readonly recompile?: RecompileHint;
  /** Defaults to the committed bundle `ajv` also validates against. */
  readonly schemas?: SchemaBundle;
  /** Where a per-attempt line goes; silent by default. */
  readonly log?: (message: string) => void;
}

/**
 * Whether a failure means the model is out for the rest of the run, rather than
 * that this one card was hard.
 *
 * The distinction earns its place because the answer is the same for every card
 * after it: a run against a machine with no key should compile what the fast
 * path can take, say once why the rest did not happen, and not print the same
 * 401 twenty-five times. Written as one question with a reason rather than a
 * pile of `isX` predicates, because the next member of the set — spent credit, a
 * rate limit that outlasts the SDK's own retries — wants exactly the same
 * handling and should not need a second latch to get it.
 *
 * Returns the line to report, or `null` when the failure was about the card.
 *
 * Credentials arrive here rather than at construction because the SDK resolves
 * them lazily: a plain `Error` when nothing was configured at all, and an
 * `AuthenticationError` when what was configured was refused.
 */
export function unavailableReason(error: unknown): string | null {
  if (error instanceof Anthropic.AuthenticationError) return 'the API refused these credentials';
  if (error instanceof Anthropic.PermissionDeniedError) return 'these credentials may not do this';
  if (!(error instanceof Error)) return null;
  if (/could not resolve authentication|apiKey|ANTHROPIC_API_KEY/i.test(error.message)) {
    return 'no Anthropic credentials on this machine';
  }
  if (/credit balance|insufficient.quota/i.test(error.message))
    return 'the account is out of credit';
  return null;
}

/** A model answer that was not a card: kept separate from an API failure. */
export class CompileError extends Error {
  readonly violations: readonly Violation[];

  constructor(message: string, violations: readonly Violation[] = []) {
    super(message);
    this.name = 'CompileError';
    this.violations = violations;
  }
}

/**
 * The structured-output schema: the engine's `abilities`, plus two scalars.
 *
 * Built from the bundle rather than written out, so the 172 `kind`s and the 31
 * `$defs` behind them are the ones the engine exported. `$defs` comes across
 * whole because every `$ref` in `abilities` points into it.
 */
export function compileOutputSchema(
  bundle: SchemaBundle = schemaBundle(),
): Record<string, unknown> {
  const cardDef = bundle.cardDef as {
    $defs?: Record<string, unknown>;
    properties: Record<string, unknown>;
  };
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'CompileOutput',
    type: 'object',
    additionalProperties: false,
    required: ['abilities', 'notes', 'confidence'],
    properties: {
      abilities: cardDef.properties['abilities'],
      notes: {
        type: 'string',
        description: 'One or two sentences for a human reviewer, or "" when there is nothing.',
      },
      confidence: {
        type: 'number',
        minimum: 0,
        maximum: 1,
        description: 'How sure you are; below 0.7 asks for a human to look.',
      },
    },
    $defs: cardDef.$defs ?? {},
  };
}

/**
 * The `meta` the model path stamps on what it writes — and therefore its cache
 * key, since `cache.ts` reads the key back out of `meta`.
 *
 * Exported so the run loop can ask "would this card be current?" *before*
 * spending a request on it, without a second opinion about what the version
 * string is. One definition per route, in the module that writes the file.
 */
export function llmMetaOptions(
  sourceHash: string,
  schemaVersion: number,
  model: string,
): MetaOptions {
  return {
    compilerVersion: llmCompilerVersion(promptVersion()),
    schemaVersion,
    sourceHash,
    model,
  };
}

/**
 * Compile one card with the model, validating and re-asking once.
 *
 * @throws {CompileError} if the last attempt still does not validate
 */
export async function compileWithModel(
  bundle: CompileBundle,
  options: CompileOptions,
): Promise<CompileResult> {
  const model = options.model ?? DEFAULT_MODEL;
  const schemas = options.schemas ?? schemaBundle();
  const log = options.log ?? ((): void => undefined);

  const meta = metaFrom(llmMetaOptions(bundle.sourceHash, schemas.schemaVersion, model));

  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: cardTurn(bundle) }];
  // A repair starts from the answer that failed rather than from nothing: the
  // conversation carries what the model wrote and what the engine did with it,
  // so the only thing it has to work out is which line was wrong.
  if (options.recompile !== undefined) {
    messages.push(
      {
        role: 'assistant',
        content: JSON.stringify({
          abilities: options.recompile.previous,
          notes: '',
          confidence: 1,
        }),
      },
      { role: 'user', content: correction(options.recompile) },
    );
  }
  const rejected: Violation[][] = [];
  const totals = new UsageTotals(model);

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
    const message = await ask(options.client, model, schemas, messages, options.effort ?? 'high');
    totals.add(message.usage);

    const answer = textOf(message);
    const { output, violations } = await check(answer, bundle, meta, options.validator ?? null);
    if (output !== null && violations.length === 0) {
      log(`  ${bundle.input.name}: compiled on attempt ${String(attempt)}`);
      return {
        card: assembleCard(bundle.input, output.abilities, meta),
        output,
        attempts: attempt,
        rejected,
        usage: totals.result(),
      };
    }

    rejected.push([...violations]);
    log(
      `  ${bundle.input.name}: attempt ${String(attempt)} rejected — ` +
        `${String(violations.length)} violation(s)`,
    );
    if (attempt === MAX_ATTEMPTS) {
      throw new CompileError(
        `${bundle.input.name} did not validate after ${String(MAX_ATTEMPTS)} attempts`,
        violations,
      );
    }
    messages.push(
      { role: 'assistant', content: answer },
      { role: 'user', content: retry(violations) },
    );
  }

  // Unreachable: the loop either returns or throws on its last pass.
  throw new CompileError(`${bundle.input.name}: no attempts were made`);
}

/** One request. Streamed so a long answer cannot time the connection out. */
async function ask(
  client: CompilerClient,
  model: string,
  schemas: SchemaBundle,
  messages: readonly Anthropic.MessageParam[],
  effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max',
): Promise<Anthropic.Message> {
  return await client.messages
    .stream({
      model,
      max_tokens: MAX_TOKENS,
      // One block, marked: the contract and the vocabulary are byte-identical
      // for every card in a run, so every card after the first reads them from
      // the cache at a tenth of the price.
      system: [
        {
          type: 'text',
          text: systemPrompt(),
          cache_control: { type: 'ephemeral' },
        },
      ],
      thinking: { type: 'adaptive' },
      output_config: {
        effort,
        format: { type: 'json_schema', schema: compileOutputSchema(schemas) },
      },
      messages: [...messages],
    })
    .finalMessage();
}

/** The text blocks of an answer, joined — a refusal has none, and that shows. */
function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}

interface Checked {
  readonly output: CompileOutput | null;
  readonly violations: readonly Violation[];
}

/**
 * Everything wrong with one answer: bad JSON, a bad shape, a `text` that is not
 * on the card, and whatever the engine itself objects to.
 *
 * The bridge is only asked once the card is otherwise well-formed — it is a
 * round trip, and there is nothing it can add to "that was not JSON".
 */
async function check(
  answer: string,
  bundle: CompileBundle,
  meta: Meta,
  validator: CardValidator | null,
): Promise<Checked> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { output: null, violations: [{ path: '', message: `not JSON: ${reason}` }] };
  }

  const shape = outputViolations(parsed);
  if (shape.length > 0) return { output: null, violations: shape };
  const output = parsed as CompileOutput;

  const card = assembleCard(bundle.input, output.abilities, meta);
  return { output, violations: await cardViolations(card, bundle.input.oracleText, validator) };
}

/**
 * Everything wrong with a card whose abilities a model or a subagent wrote, in
 * widening circles: `ajv` (led by any `kind` the vocabulary has never heard
 * of), then `text ⊂ oracle`, then — only once the card is otherwise
 * well-formed, because it is a round trip — the engine's `validate_card`.
 *
 * Both routes call this on a card assembled from the card source, so the only
 * thing in it that can be wrong is `abilities`.
 */
export async function cardViolations(
  card: CardDef,
  oracleText: string,
  validator: CardValidator | null,
): Promise<Violation[]> {
  const shape = cardDefViolations(card);
  const violations = [
    ...(shape.length === 0 ? [] : inventedKinds(card.abilities, 'abilities')),
    ...shape.map(underAbilities),
    ...oracleTextViolations(card.abilities, oracleText),
  ];
  if (violations.length > 0) return violations;
  const engine = await validator?.validateCard(card);
  return engine === undefined || engine.valid ? [] : [...engine.violations];
}

/** Every `kind` the card schema spells anywhere, read off its structure once. */
let knownKinds: ReadonlySet<string> | undefined;

function kindsIn(schema: unknown, into: Set<string>): Set<string> {
  if (Array.isArray(schema)) {
    for (const item of schema) kindsIn(item, into);
  } else if (schema !== null && typeof schema === 'object') {
    const kind = (schema as { properties?: { kind?: { const?: unknown; enum?: unknown } } })
      .properties?.kind;
    if (typeof kind?.const === 'string') into.add(kind.const);
    if (Array.isArray(kind?.enum)) {
      for (const value of kind.enum) if (typeof value === 'string') into.add(value);
    }
    for (const inner of Object.values(schema)) kindsIn(inner, into);
  }
  return into;
}

/**
 * The `kind`s in a value that the vocabulary has never heard of, by path.
 *
 * `ajv` does report them, but as a `oneOf` miss against every variant at once —
 * a dozen lines per bad `kind`, none of which says "this word is made up". This
 * goes first so the line that names the problem is the one that is read.
 *
 * A `proposal` is left alone: its `exampleParams` sketch the verb the vocabulary
 * lacks, so an unknown `kind` there is the point, not a mistake.
 */
export function inventedKinds(value: unknown, path = ''): Violation[] {
  knownKinds ??= kindsIn(schemaBundle().cardDef, new Set());
  const known = knownKinds;
  const walk = (node: unknown, at: string): Violation[] => {
    if (Array.isArray(node))
      return node.flatMap((item, index) => walk(item, `${at}[${String(index)}]`));
    if (node === null || typeof node !== 'object') return [];
    return Object.entries(node).flatMap(([key, inner]) => {
      if (key === 'proposal') return [];
      const here = at === '' ? key : `${at}.${key}`;
      return key === 'kind' && typeof inner === 'string' && !known.has(inner)
        ? [{ path: here, message: `${JSON.stringify(inner)} is not a kind in the vocabulary` }]
        : walk(inner, here);
    });
  };
  return walk(value, path);
}

/** The two scalars `ajv` does not see, because they are not part of a card. */
function outputViolations(value: unknown): Violation[] {
  if (value === null || typeof value !== 'object') {
    return [{ path: '', message: 'the answer is not an object' }];
  }
  const output = value as Partial<CompileOutput>;
  const violations: Violation[] = [];
  if (!Array.isArray(output.abilities)) {
    violations.push({ path: 'abilities', message: 'missing, or not a list' });
  }
  if (typeof output.notes !== 'string') violations.push({ path: 'notes', message: 'missing' });
  if (typeof output.confidence !== 'number') {
    violations.push({ path: 'confidence', message: 'missing, or not a number' });
  }
  return violations;
}

/**
 * `ajv` validates the whole card, so its paths are `abilities[0]…`; the model
 * only wrote the abilities, and a violation it cannot locate is a violation it
 * cannot fix. A path outside `abilities` means this module built `printed` or
 * `meta` wrong, which is a bug here and is reported as one.
 */
function underAbilities(violation: Violation): Violation {
  return violation.path.startsWith('abilities')
    ? violation
    : { ...violation, message: `${violation.message} (compiler bug: not written by the model)` };
}

/**
 * Every ability's `text` must be part of the card's printed oracle text.
 *
 * This is the check `carddsl::validate` deliberately leaves to the compiler: it
 * needs to know how the oracle text was split into lines, and the Rust side does
 * not. It is the cheapest catch there is for a model translating a card it
 * half-remembers — the abilities may be perfectly shaped and belong to a
 * different card.
 */
export function oracleTextViolations(
  abilities: readonly Ability[],
  oracleText: string,
): Violation[] {
  const haystack = collapse(stripReminderText(oracleText));
  const violations: Violation[] = [];
  for (const [index, ability] of abilities.entries()) {
    const needle = collapse(stripReminderText(ability.text));
    if (needle === '') {
      violations.push({ path: `abilities[${String(index)}].text`, message: 'is empty' });
    } else if (!haystack.includes(needle)) {
      violations.push({
        path: `abilities[${String(index)}].text`,
        message: `${JSON.stringify(ability.text)} is not part of this card's oracle text`,
      });
    }
  }
  return violations;
}

/** Fold whitespace and case so a line matches however it was re-wrapped. */
function collapse(text: string): string {
  return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** Violations as Markdown bullets, `path` first: what both routes hand back. */
export function violationBullets(violations: readonly Violation[]): string[] {
  return violations.map((violation) =>
    violation.path === ''
      ? `- ${violation.message}`
      : `- \`${violation.path}\`: ${violation.message}`,
  );
}

/** The message that goes back with the violations, in band. */
function retry(violations: readonly Violation[]): string {
  return [
    'That did not validate. Every problem found, not just the first:',
    '',
    ...violationBullets(violations),
    '',
    'Fix all of them and return the whole object again. If a line cannot be expressed',
    'in the vocabulary, make it an `unsupported` ability rather than approximating it.',
  ].join('\n');
}

/**
 * What the review loop says when the tests, not the schema, are the problem.
 *
 * Deliberately not a second copy of `retry`: nothing here is a violation, and
 * telling the model it "did not validate" would send it looking for a shape
 * error that is not there. What it gets instead is the board the engine built,
 * what the engine said about it, and the instruction that matters — the card
 * passed every check before this one and the text is not the thing to change.
 */
function correction(hint: RecompileHint): string {
  const lines = [
    'Your translation of this card passed every schema and engine check, but the',
    'scenarios generated from it do not hold. The engine played them and said:',
    '',
  ];
  for (const test of hint.failingTests) {
    lines.push(`- **${test.test}**`);
    for (const failure of test.failures) {
      lines.push(`  - \`${failure.at}\`: ${failure.message}`);
    }
  }
  for (const error of hint.engineErrors) lines.push(`- the engine said: ${error}`);
  lines.push(
    '',
    'The tests are generated from the printed facts and the oracle text, so all of',
    'them are claims the card makes. Work out which ability is wrong and return the',
    'whole object again, with the corrected abilities. Do not change the oracle text.',
    'If the behaviour really cannot be expressed in the vocabulary, say so with an',
    '`unsupported` ability carrying a `proposal` rather than approximating it.',
  );
  return lines.join('\n');
}

/** Tokens and dollars, summed across the attempts one card took. */
class UsageTotals {
  #input = 0;
  #output = 0;
  #cacheCreation = 0;
  #cacheRead = 0;
  readonly #model: string;

  constructor(model: string) {
    this.#model = model;
  }

  add(usage: Anthropic.Usage): void {
    this.#input += usage.input_tokens;
    this.#output += usage.output_tokens;
    this.#cacheCreation += usage.cache_creation_input_tokens ?? 0;
    this.#cacheRead += usage.cache_read_input_tokens ?? 0;
  }

  /** The three input kinds bill differently, which is why they are counted apart. */
  result(): CompileUsage {
    const price = MODEL_PRICES[this.#model];
    const costUsd =
      price === undefined
        ? null
        : (this.#input * price.input +
            this.#cacheCreation * price.input * CACHE_WRITE_MULTIPLIER +
            this.#cacheRead * price.input * CACHE_READ_MULTIPLIER +
            this.#output * price.output) /
          1_000_000;
    return {
      inputTokens: this.#input,
      outputTokens: this.#output,
      cacheCreationTokens: this.#cacheCreation,
      cacheReadTokens: this.#cacheRead,
      costUsd,
    };
  }
}
