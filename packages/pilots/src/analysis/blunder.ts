/**
 * The blunder annotator: one decision, one model call, one verdict.
 *
 * The rubric is mage-bench's. A reviewer model is shown a single decision — the
 * board two turn cycles before it, what happened since, the position and the
 * legal answers at the moment it was made, and the answer the pilot gave — and
 * is **not** shown how the game ended, so it judges the decision rather than the
 * result. It answers `null` or a blunder with a severity, and nothing else: the
 * answer is schema-checked, a malformed one gets exactly one retry with the
 * error attached, and a second failure is recorded as a failure rather than
 * guessed at.
 *
 * Everything here is pure but the call: the prompt is a function of the inputs
 * (snapshot-tested), the verdict reader is a function of the text, and the index
 * is arithmetic over the verdicts. Replaying a game to each decision is the
 * arena's job (`packages/arena/src/annotate.ts`), because only it holds a bridge.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Decision, DecisionRequest, PlayerView } from '@mtg-lab/engine-client';
import { z } from 'zod';

import { type ChatClient, type ReasoningEffort } from '../openrouter.js';
import { NO_USAGE, type TokenUsage, addUsage } from '../pricing.js';
import { type OracleSource, renderBoard, renderContext, renderDecision } from '../render.js';

/** How bad a blunder is, mildest first. */
export const SEVERITIES = ['minor', 'major', 'game-losing'] as const;

/** One of {@link SEVERITIES}. */
export type Severity = (typeof SEVERITIES)[number];

/** How long a blunder's prose may run; a verdict is a sentence or two, not an essay. */
const PROSE_LIMIT = 800;

/** A blunder, as the reviewer described it. */
export interface Blunder {
  readonly severity: Severity;
  readonly description: string;
  readonly action_taken: string;
  readonly better_line: string;
}

/** `null` for a sound decision, a {@link Blunder} for a bad one. */
export type Verdict = Blunder | null;

const prose = z.string().trim().min(1).max(PROSE_LIMIT);

const blunderSchema = z.strictObject({
  severity: z.enum(SEVERITIES),
  description: prose,
  action_taken: prose,
  better_line: prose,
});

/** The reviewer's answer, wrapped: a structured-output schema has to be an object. */
const answerSchema = z.strictObject({ blunder: blunderSchema.nullable() });

/**
 * The answer's JSON Schema, for the provider's structured output.
 *
 * Written out rather than generated, because strict mode on OpenAI's models
 * wants every property required and no bounds it does not support; the zod
 * schema above is the real check, with the length limits, and runs either way.
 */
export const VERDICT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['blunder'],
  properties: {
    blunder: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          additionalProperties: false,
          required: ['severity', 'description', 'action_taken', 'better_line'],
          properties: {
            severity: { type: 'string', enum: [...SEVERITIES] },
            description: { type: 'string' },
            action_taken: { type: 'string' },
            better_line: { type: 'string' },
          },
        },
      ],
    },
  },
} as const;

/** An answer that is not a verdict, with the reason in words the retry can be shown. */
export class VerdictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VerdictError';
  }
}

/**
 * Read the reviewer's answer.
 *
 * Takes `{"blunder": …}`, which is what the schema asks for, and also a bare
 * `null` or a bare blunder object, which is the rubric's own shape and what a
 * model that ignored the wrapper writes; anything else is a {@link VerdictError}.
 */
export function parseVerdict(text: string): Verdict {
  let value: unknown;
  try {
    value = JSON.parse(stripFence(text));
  } catch {
    throw new VerdictError(`the answer is not JSON: ${JSON.stringify(text.slice(0, 120))}`);
  }
  if (value === null) return null;
  const wrapped =
    typeof value === 'object' && !Array.isArray(value) && !('blunder' in value)
      ? { blunder: value }
      : value;
  const parsed = answerSchema.safeParse(wrapped);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join('.') || 'answer'}: ${issue.message}`)
      .join('; ');
    throw new VerdictError(`the answer does not fit the schema: ${issues}`);
  }
  return parsed.data.blunder;
}

/** A model that wrapped its JSON in a markdown fence, unwrapped. */
function stripFence(text: string): string {
  const fenced = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/u.exec(text);
  return fenced?.[1] ?? text;
}

/** The reviewer's instructions, and what to call this revision of them. */
export interface AnnotatorPrompt {
  readonly text: string;
  /** `<revision>-<hash>`, as the pilot's prompt is versioned. */
  readonly version: string;
}

/** Bump when the rubric changes in a way a reader should be told about. */
export const ANNOTATOR_REVISION = 1;

const ANNOTATOR_FILE = join(import.meta.dirname, '..', '..', 'prompts', 'annotator.md');

let cachedPrompt: AnnotatorPrompt | undefined;

/** The system prompt, read once per process. */
export function annotatorPrompt(): AnnotatorPrompt {
  if (cachedPrompt === undefined) {
    const text = readFileSync(ANNOTATOR_FILE, 'utf8');
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 8);
    cachedPrompt = { text, version: `${String(ANNOTATOR_REVISION)}-${hash}` };
  }
  return cachedPrompt;
}

/** Everything one decision's review is written from. */
export interface AnnotationInput {
  /** The seat's view at the start of the turn two turn cycles back, when there was one. */
  readonly earlier?: PlayerView | undefined;
  /** What happened between that board and the decision, one line each. */
  readonly actions: readonly string[];
  /** The seat's view when it was asked. */
  readonly view: PlayerView;
  /** What it was asked. */
  readonly request: DecisionRequest;
  /** What it answered. */
  readonly decision: Decision;
  /** Where card text comes from. */
  readonly oracle: OracleSource;
}

/**
 * The user message for one review.
 *
 * The decision section is the pilot's own render with a fresh card reference,
 * so every card in sight has its text printed once — the reviewer has no earlier
 * messages to have read it in.
 */
export function renderAnnotation(input: AnnotationInput): string {
  const sections: string[] = [];
  if (input.earlier !== undefined) {
    sections.push(`## Board at the start of turn ${String(input.earlier.turn.number)}`);
    sections.push(renderBoard(input.earlier));
    sections.push('');
    sections.push('## What happened since');
    sections.push(input.actions.length === 0 ? '(nothing)' : input.actions.join('\n'));
    sections.push('');
  }
  sections.push(renderDecision(input.view, input.request, renderContext(input.oracle)));
  sections.push('');
  sections.push('## Action taken');
  sections.push(describeDecision(input.request, input.decision));
  return sections.join('\n');
}

/**
 * An answer in words: `choice=land:31 (Play Forest)`.
 *
 * Every id in the answer is printed with the text the request gave it, so the
 * reviewer reads what was done rather than decoding ids against the choices
 * line. Generic over the request on purpose: the labels are every `{id, text}`
 * the request carries, wherever it carries them.
 */
export function describeDecision(request: DecisionRequest, decision: Decision): string {
  const labels = new Map<string, string>();
  collectLabels(request, labels);
  const named = (id: string): string => {
    const text = labels.get(id);
    return text === undefined ? id : `${id} (${text})`;
  };
  const value = (it: unknown): string => {
    if (typeof it === 'string') return named(it);
    if (Array.isArray(it)) return it.length === 0 ? '(none)' : it.map(value).join(', ');
    if (typeof it === 'object' && it !== null) {
      return Object.values(it as Record<string, unknown>)
        .map(value)
        .join(' -> ');
    }
    return String(it);
  };
  return Object.entries(decision)
    .filter(([field]) => field !== 'kind')
    .map(([field, it]) => `${field}=${value(it)}`)
    .join('; ');
}

/** Every `{id, text}` in a request, wherever it sits. */
function collectLabels(value: unknown, labels: Map<string, string>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectLabels(item, labels);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const record = value as Record<string, unknown>;
  if (typeof record['id'] === 'string' && typeof record['text'] === 'string') {
    labels.set(record['id'], record['text']);
  }
  for (const field of Object.values(record)) collectLabels(field, labels);
}

/** What one review came to. */
export interface AnnotationResult {
  /** The verdict, or `undefined` when there was none to be had. */
  readonly verdict: Verdict | undefined;
  /** How many calls it took: 1, or 2 after a retry. */
  readonly attempts: number;
  /** What the calls spent. */
  readonly usage: TokenUsage;
  /** What they cost, in dollars. */
  readonly costUsd: number;
  /** Why there is no verdict, when there is none. */
  readonly error?: string;
}

/** How a review is asked. */
export interface AnnotateOptions {
  /** An OpenRouter model id: `openai/gpt-5-nano`. */
  readonly model: string;
  readonly reasoningEffort?: ReasoningEffort;
  /** Room for the answer, reasoning included. */
  readonly maxTokens?: number;
}

/** How a retry is introduced, so the model can see it is one. */
const CORRECTION_HEADER = 'Your last answer was refused: ';

/**
 * Ask for one verdict, retrying once on an answer that is not one.
 *
 * Throws only what the client throws — the caller decides whether an HTTP
 * failure ends the run or just this decision.
 */
export async function annotateDecision(
  client: ChatClient,
  user: string,
  options: AnnotateOptions,
): Promise<AnnotationResult> {
  let usage = NO_USAGE;
  let cost = 0;
  let correction: string | undefined;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const reply = await client.chat({
      model: options.model,
      messages: [
        { role: 'system', content: annotatorPrompt().text },
        {
          role: 'user',
          content: correction === undefined ? user : `${user}\n\n${CORRECTION_HEADER}${correction}`,
        },
      ],
      schema: { name: 'blunder_verdict', schema: VERDICT_JSON_SCHEMA, strict: true },
      ...(options.reasoningEffort === undefined
        ? {}
        : { reasoningEffort: options.reasoningEffort }),
      maxTokens: options.maxTokens ?? 16_000,
    });
    usage = addUsage(usage, reply.usage);
    cost += reply.costUsd ?? 0;
    try {
      return { verdict: parseVerdict(reply.content), attempts: attempt, usage, costUsd: cost };
    } catch (error) {
      if (!(error instanceof VerdictError)) throw error;
      correction = error.message;
    }
  }
  return { verdict: undefined, attempts: 2, usage, costUsd: cost, error: correction ?? 'invalid' };
}

/** One annotated decision, as `game-<i>.annotations.json` stores it. */
export interface DecisionAnnotation {
  /** Its index in the game file's `decisions`. */
  readonly decision: number;
  readonly player: number;
  /** The seat's pilot, as the game file names it. */
  readonly pilot: string;
  readonly turn: number;
  readonly step: string;
  readonly requestKind: DecisionRequest['kind'];
  /** The answer, in words. */
  readonly actionTaken: string;
  /** The verdict; absent when the review failed. */
  readonly verdict?: Verdict;
  readonly attempts: number;
  /** What the review's calls spent, retries included. */
  readonly usage: TokenUsage;
  readonly costUsd: number;
  readonly error?: string;
}

/** Blunders by severity. */
export type SeverityCounts = Record<Severity, number>;

/** One pilot's blunder index. */
export interface PilotBlunderIndex {
  /** Decisions reviewed with a verdict. */
  readonly decisions: number;
  /** Reviews that came back with no verdict, left out of the rates. */
  readonly failed: number;
  /** Blunders found, by severity. */
  readonly blunders: SeverityCounts;
  /** Blunders per 100 reviewed decisions, by severity and in all. */
  readonly per100: SeverityCounts & { readonly total: number };
  /** What the reviews cost, in dollars. */
  readonly costUsd: number;
}

/** The blunder index per pilot, from a run's annotations. */
export function blunderIndex(
  annotations: readonly DecisionAnnotation[],
): Record<string, PilotBlunderIndex> {
  const byPilot = new Map<string, DecisionAnnotation[]>();
  for (const it of annotations) byPilot.set(it.pilot, [...(byPilot.get(it.pilot) ?? []), it]);

  const index: Record<string, PilotBlunderIndex> = {};
  for (const [pilot, list] of [...byPilot].sort(([a], [b]) => a.localeCompare(b))) {
    const judged = list.filter((it) => it.verdict !== undefined);
    const blunders: SeverityCounts = { minor: 0, major: 0, 'game-losing': 0 };
    for (const it of judged) if (it.verdict) blunders[it.verdict.severity] += 1;
    const rate = (count: number): number =>
      judged.length === 0 ? 0 : round((100 * count) / judged.length);
    const total = blunders.minor + blunders.major + blunders['game-losing'];
    index[pilot] = {
      decisions: judged.length,
      failed: list.length - judged.length,
      blunders,
      per100: {
        minor: rate(blunders.minor),
        major: rate(blunders.major),
        'game-losing': rate(blunders['game-losing']),
        total: rate(total),
      },
      costUsd: list.reduce((sum, it) => sum + it.costUsd, 0),
    };
  }
  return index;
}

/** Two decimals: a rate per hundred is read, not computed with. */
function round(value: number): number {
  return Math.round(value * 100) / 100;
}
