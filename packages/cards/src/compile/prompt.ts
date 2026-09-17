/**
 * What the model is told, and the seam between the half that never changes and
 * the half that changes every card.
 *
 * That split is the whole design here, because it is what prompt caching costs
 * or saves:
 *
 * - The **system block** is `prompts/compiler.md` with the DSL vocabulary and
 *   five hand-written worked examples rendered into it. It is forty thousand
 *   characters, it is identical for every card in a run, and it carries
 *   `cache_control`. Everything in it is read off disk from committed files, so
 *   there is no clock, no id and no set iteration order in it that could quietly
 *   make it a different string on the next call and turn every cache hit into a
 *   cache write.
 * - The **user turn** is one card: its printed facts, its oracle lines, MTGA's
 *   classification of them, and the few-shot neighbours the corpus picked. The
 *   neighbours live here rather than in the system block precisely *because* they
 *   change — they grow as the corpus does, and a growing system block caches
 *   nothing.
 *
 * `PROMPT_VERSION` is part of the cache key on disk. Bump it whenever
 * `compiler.md`, the examples, or the shape of the card turn below changes in a
 * way that could change the answer; a card compiled under an older prompt is
 * then recompiled rather than trusted.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot, type CardDef } from '@mtg-lab/engine-client';

import type { CompileBundle } from './bundle.js';
import type { CompileInput } from './source.js';

/**
 * The version of the contract below. Bump on any edit to `compiler.md`, to
 * {@link EXAMPLE_CARDS}, or to how a card is described in {@link cardTurn}.
 */
export const PROMPT_VERSION = 1;

/** Where the prompt sources live, relative to the repository root. */
export const PROMPT_DIR = 'packages/cards/src/compile/prompts';

/**
 * The hand-written cards the contract shows as worked examples.
 *
 * Read from the engine's own example directory rather than pasted into the
 * Markdown, so an example cannot drift from a card the engine actually loads.
 * Five, covering one shape each: a keyword creature, a targeted spell, an Aura's
 * statics, a spell that makes a token, and a dies-trigger.
 */
const EXAMPLE_CARDS = [
  'serra-angel',
  'shock',
  'pacifism',
  'bake-into-a-pie',
  'vengeful-bloodwitch',
] as const;

/** Where those examples live, relative to the repository root. */
const EXAMPLE_DIR = 'engine/crates/carddsl/examples';

/** The rendered contract, read and assembled once per process. */
let cachedSystem: string | undefined;

/**
 * The system prompt: the contract, the worked examples and the whole DSL
 * vocabulary, as one string.
 *
 * @throws if the committed vocabulary or the contract is missing
 */
export function systemPrompt(root: string = repoRoot()): string {
  cachedSystem ??= renderSystemPrompt(root);
  return cachedSystem;
}

function renderSystemPrompt(root: string): string {
  const contract = readFileSync(join(root, PROMPT_DIR, 'compiler.md'), 'utf8');
  const vocabulary = readFileSync(join(root, PROMPT_DIR, 'vocabulary.md'), 'utf8');
  const examples = EXAMPLE_CARDS.map((slug) => renderExample(root, slug)).join('\n\n');
  return contract.replace('{{EXAMPLES}}', examples).replace('{{VOCABULARY}}', vocabulary.trim());
}

/** One example card as the prompt shows it: its oracle text, then its abilities. */
function renderExample(root: string, slug: string): string {
  const card = JSON.parse(readFileSync(join(root, EXAMPLE_DIR, `${slug}.json`), 'utf8')) as CardDef;
  const output = { abilities: card.abilities, notes: '', confidence: 1 };
  return [
    `### ${card.name} — ${card.printed.typeLine}`,
    '',
    '```',
    card.printed.oracleText,
    '```',
    '',
    '```json',
    JSON.stringify(output, null, 2),
    '```',
  ].join('\n');
}

/**
 * The user turn for one card: everything known about it, then the neighbours.
 *
 * Written as Markdown rather than as JSON because half of it is prose already —
 * the oracle text, MTGA's category names — and a model reading a card reads this
 * more reliably than a nested object. The facts are the bundle's, so two calls
 * about the same card produce the same turn.
 */
export function cardTurn(bundle: CompileBundle): string {
  const { input } = bundle;
  const sections = [
    `# Compile: ${input.name}`,
    '',
    printedFacts(input),
    '',
    '## Oracle lines',
    '',
    bundle.lines.length === 0
      ? '(none — this card prints no rules text)'
      : bundle.lines.map((line, index) => `${String(index + 1)}. ${line}`).join('\n'),
  ];

  if (input.mtga.length > 0) {
    sections.push(
      '',
      "## MTG Arena's classification of those lines",
      '',
      input.mtga
        .map((line) => `- \`${line.category}\` (sub ${String(line.subCategory)}) — ${line.text}`)
        .join('\n'),
    );
  }

  if (bundle.fewShots.length > 0) {
    sections.push('', '## Cards like this one, already compiled', '', neighbours(bundle.fewShots));
  }

  sections.push(
    '',
    `Return the \`abilities\` of ${input.name}, one per oracle line above, in that order.`,
  );
  return sections.join('\n');
}

function printedFacts(input: CompileInput): string {
  const rows: [string, string][] = [
    ['name', input.name],
    ['mana cost', input.manaCost === '' ? '(none)' : input.manaCost],
    ['type line', input.typeLine],
  ];
  if (input.power !== null || input.toughness !== null) {
    rows.push(['power/toughness', `${input.power ?? '?'}/${input.toughness ?? '?'}`]);
  }
  if (input.loyalty !== null) rows.push(['loyalty', input.loyalty]);
  if (input.keywords.length > 0) rows.push(['keywords', input.keywords.join(', ')]);
  if (input.layout !== 'normal') rows.push(['layout', input.layout]);
  if (input.faces.length > 1) {
    rows.push(['faces', input.faces.map((face) => face.name).join(' // ')]);
  }
  return ['## Printed', '', ...rows.map(([key, value]) => `- ${key}: ${value}`)].join('\n');
}

function neighbours(cards: readonly CardDef[]): string {
  return cards
    .map((card) =>
      [
        `### ${card.name} — ${card.printed.typeLine}`,
        '',
        '```json',
        JSON.stringify({ abilities: card.abilities }, null, 2),
        '```',
      ].join('\n'),
    )
    .join('\n\n');
}
