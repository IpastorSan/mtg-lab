/**
 * Behaviour tests: scenarios a model writes from the oracle text.
 *
 * A baseline test knows the card's shape and nothing about what it does. A
 * behaviour test is the other half — "Pacifism stops the creature it enchants
 * from attacking", "Vengeful Bloodwitch drains when a creature you control
 * dies" — and only a reader of the text can write one. That reader is
 * `claude-sonnet-5`, asked for two to four scenarios per card, with the compiled
 * abilities in front of it so the scenarios test *this* translation rather than
 * the card as the model remembers it.
 *
 * # Why the answer is not a JSON Schema
 *
 * Everywhere else in this package a model's answer is constrained by a schema
 * built from the engine's own export — and the scenario DSL is the one payload
 * the export does not carry, so there is nothing to build from. Mirroring it by
 * hand would be exactly the second copy of a DSL that `compiler.ts` refuses to
 * make in zod. So the shapes are described in `prompts/scenarios.md`, which is
 * committed and versioned like the compiler's contract, and the answer is
 * checked by the authority that already exists: the engine itself. A scenario
 * serde will not read comes back from `run_scenario` as a refusal, and that
 * refusal is what the model is told when it is asked again (twice at most).
 *
 * Writing one to disk is additive. `data/cards/tests/` holds three kinds of
 * test and this module owns one of them: a file whose name says `human` is never
 * overwritten, because a person wrote it to pin something a model got wrong, and
 * that is the most valuable test in the directory.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type Anthropic from '@anthropic-ai/sdk';
import type { CardDef } from '@mtg-lab/engine-client';

import type { CompilerClient } from '../compiler.js';
import { PROMPT_DIR } from '../prompt.js';
import type { Scenario } from './scenario.js';

/** The model that writes behaviour tests. */
export const BEHAVIOUR_MODEL = 'claude-sonnet-5';

/** How many scenarios a card gets, and the bounds the prompt states. */
export const MIN_SCENARIOS = 2;
export const MAX_SCENARIOS = 4;

/** How many times the answer is asked for, counting the first. */
export const MAX_ANSWERS = 2;

const MAX_TOKENS = 32_000;

/** The committed description of the scenario DSL the model composes in. */
export const SCENARIO_PROMPT_PATH = join(PROMPT_DIR, 'scenarios.md');

/** What the model was asked for, per card. */
export interface BehaviourAnswer {
  readonly scenarios: readonly Scenario[];
  readonly notes: string;
  /** How many requests it took; 2 means the first answer was refused. */
  readonly attempts: number;
  /** What was wrong with each refused answer, in order. */
  readonly refused: readonly string[];
}

/** The scenario the model was told to write, as the user turn spells it. */
export function behaviourTurn(card: CardDef): string {
  return [
    `# Write scenarios for: ${card.name}`,
    '',
    '## Printed',
    '',
    `- type line: ${card.printed.typeLine}`,
    `- mana cost: ${card.printed.manaCost ?? '(none)'}`,
    ...(card.printed.power !== undefined && card.printed.power !== null
      ? [`- power/toughness: ${card.printed.power}/${card.printed.toughness ?? '?'}`]
      : []),
    '',
    '## Oracle text',
    '',
    '```',
    card.printed.oracleText,
    '```',
    '',
    '## The compiled abilities, which are what the scenarios are testing',
    '',
    '```json',
    JSON.stringify(card.abilities, null, 2),
    '```',
    '',
    `Write ${String(MIN_SCENARIOS)} to ${String(MAX_SCENARIOS)} scenarios that would fail if any of`,
    'those abilities said something the oracle text does not, and pass if they are right.',
    'Answer with a JSON object: `{"scenarios": [...], "notes": "..."}`, and nothing else.',
  ].join('\n');
}

/** The system block: the scenario DSL, read once and cached on disk. */
export function scenarioPrompt(): string {
  return readFileSync(SCENARIO_PROMPT_PATH, 'utf8');
}

/**
 * Ask the model for a card's behaviour scenarios.
 *
 * The answer is validated by shape here and by the engine at the call site: a
 * scenario whose JSON is not one is dropped with the reason, and the model gets
 * one more attempt with those reasons in front of it. Two attempts, the same
 * budget the compiler gives a card, because an answer that is not scenarios
 * twice is a card that needs a human rather than a third request.
 */
export async function behaviourScenarios(
  card: CardDef,
  options: {
    readonly client: CompilerClient;
    readonly model?: string;
    /** The bridge's `run_scenario`, for checking a scenario the engine will read. */
    readonly check?: ((scenario: Scenario) => Promise<string | null>) | null;
    readonly log?: (message: string) => void;
  },
): Promise<BehaviourAnswer> {
  const log = options.log ?? ((): void => undefined);
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: behaviourTurn(card) }];
  const refused: string[] = [];

  for (let attempt = 1; attempt <= MAX_ANSWERS; attempt += 1) {
    const message = await options.client.messages
      .stream({
        model: options.model ?? BEHAVIOUR_MODEL,
        max_tokens: MAX_TOKENS,
        system: [{ type: 'text', text: scenarioPrompt(), cache_control: { type: 'ephemeral' } }],
        thinking: { type: 'adaptive' },
        output_config: {
          effort: 'high',
          format: { type: 'json_schema', schema: answerSchema() },
        },
        messages: [...messages],
      })
      .finalMessage();

    const answer = textOf(message);
    const parsed = parseAnswer(answer);
    if (typeof parsed === 'string') {
      refused.push(parsed);
      log(`  ${card.name}: behaviour answer ${String(attempt)} refused — ${parsed}`);
      if (attempt === MAX_ANSWERS) return { scenarios: [], notes: '', attempts: attempt, refused };
      messages.push(
        { role: 'assistant', content: answer },
        { role: 'user', content: retryScenarios([parsed]) },
      );
      continue;
    }

    const complaints = await complaintsAbout(parsed.scenarios, options.check ?? null);
    if (complaints.length === 0) {
      return { scenarios: parsed.scenarios, notes: parsed.notes, attempts: attempt, refused };
    }
    refused.push(...complaints);
    log(
      `  ${card.name}: behaviour answer ${String(attempt)} refused — ${complaints.length} problem(s)`,
    );
    if (attempt === MAX_ANSWERS)
      return { scenarios: [], notes: parsed.notes, attempts: attempt, refused };
    messages.push(
      { role: 'assistant', content: answer },
      { role: 'user', content: retryScenarios(complaints) },
    );
  }

  return { scenarios: [], notes: '', attempts: MAX_ANSWERS, refused };
}

/**
 * The structured-output schema: two scalars and a list of objects.
 *
 * Deliberately open about what a scenario *is* — the engine checks that, and it
 * is the only thing that can. What the schema pins is what this module needs to
 * read: a `scenarios` array and a `notes` string, so the answer arrives as an
 * object rather than as prose with a JSON block somewhere inside it.
 */
export function answerSchema(): Record<string, unknown> {
  return {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    title: 'BehaviourTests',
    type: 'object',
    additionalProperties: false,
    required: ['scenarios', 'notes'],
    properties: {
      scenarios: {
        type: 'array',
        minItems: MIN_SCENARIOS,
        maxItems: MAX_SCENARIOS,
        items: {
          type: 'object',
          required: ['name', 'setup'],
          properties: {
            name: { type: 'string' },
            card: { type: 'string' },
            setup: { type: 'object' },
            steps: { type: 'array' },
            expect: { type: 'array' },
          },
        },
      },
      notes: { type: 'string', description: 'One line per scenario, or "" when there is nothing.' },
    },
  };
}

/** What the model answered, or why it is not an answer. */
function parseAnswer(answer: string): { scenarios: Scenario[]; notes: string } | string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer);
  } catch (error) {
    return `not JSON: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (parsed === null || typeof parsed !== 'object') return 'the answer is not an object';
  const output = parsed as { scenarios?: unknown; notes?: unknown };
  if (!Array.isArray(output.scenarios)) return '`scenarios` is missing, or not a list';
  if (typeof output.notes !== 'string') return '`notes` is missing';
  if (output.scenarios.length < MIN_SCENARIOS) {
    return `only ${String(output.scenarios.length)} scenario(s); at least ${String(MIN_SCENARIOS)} were asked for`;
  }

  const scenarios: Scenario[] = [];
  for (const [index, value] of output.scenarios.entries()) {
    const wrong = scenarioViolations(value);
    if (wrong !== null) {
      return `scenarios[${String(index)}] ${wrong}`;
    }
    scenarios.push(value as Scenario);
  }
  return { scenarios, notes: output.notes };
}

/**
 * What is wrong with one scenario before the engine ever sees it.
 *
 * The shallow half of the check: a scenario with no name or no setup is not one,
 * and asking the bridge would waste a round trip to say so. Everything below
 * this — a step the DSL does not have, a board that cannot be built — is the
 * engine's answer, which is the authoritative one.
 */
function scenarioViolations(value: unknown): string | null {
  if (value === null || typeof value !== 'object') return 'is not an object';
  const scenario = value as Partial<Scenario>;
  if (typeof scenario.name !== 'string' || scenario.name === '') return 'has no `name`';
  if (scenario.setup === null || typeof scenario.setup !== 'object') return 'has no `setup`';
  const players = (scenario.setup as { players?: unknown }).players;
  if (!Array.isArray(players) || players.length < 2) return 'needs two seats in `setup.players`';
  return null;
}

/** Ask the engine whether it will read each scenario. */
async function complaintsAbout(
  scenarios: readonly Scenario[],
  check: ((scenario: Scenario) => Promise<string | null>) | null,
): Promise<string[]> {
  if (check === null) return [];
  const complaints: string[] = [];
  for (const scenario of scenarios) {
    const refused = await check(scenario);
    if (refused !== null) complaints.push(`${scenario.name}: the engine refused it — ${refused}`);
  }
  return complaints;
}

/** The message that goes back with the complaints, in band. */
function retryScenarios(complaints: readonly string[]): string {
  return [
    'Those scenarios cannot be run. Every problem found:',
    '',
    ...complaints.map((complaint) => `- ${complaint}`),
    '',
    'Return the whole object again with every problem fixed, staying inside the',
    'scenario DSL in the system prompt.',
  ].join('\n');
}

/** The text blocks of an answer, joined — a refusal has none, and that shows. */
function textOf(message: Anthropic.Message): string {
  return message.content
    .filter((block) => block.type === 'text')
    .map((block) => block.text)
    .join('');
}
