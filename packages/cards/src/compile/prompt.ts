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
 * The version is part of the cache key on disk, and is a revision number plus a
 * hash of the rendered text, because either alone is a trap — `packages/pilots`
 * versions its own prompt the same way and for the same reason. A hand-set
 * number goes stale the moment somebody edits `compiler.md` and forgets, and
 * every card on disk then reads as current under a contract that no longer
 * exists; a bare hash says two runs differ but not which came first.
 */

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { repoRoot, type CardDef } from '@mtg-lab/engine-client';

import type { CompileBundle } from './bundle.js';
import type { CompileInput } from './source.js';

/**
 * Bump this when the contract changes in a way a reader should be told about.
 * An edit you forget to bump for is still caught — the hash below moves — so
 * this is for the humans reading a diff of `data/cards/compiled/`.
 */
export const PROMPT_REVISION = 1;

/** How much of the hash the version carries; enough to tell revisions apart. */
const HASH_LENGTH = 8;

/**
 * Where the prompt sources live, relative to this module.
 *
 * Resolved from `import.meta.dirname` rather than from the repository root, so
 * the same path works from `src/` and from `dist/` — `tsc` does not copy
 * Markdown, and the CLI runs from the build.
 */
export const PROMPT_DIR = join(import.meta.dirname, '..', '..', 'prompts');

/**
 * The hand-written cards the contract shows as worked examples.
 *
 * Read from the engine's own example directory rather than pasted into the
 * Markdown, so an example cannot drift from a card the engine actually loads.
 * Five, covering one shape each: a keyword creature, a targeted spell, an Aura's
 * statics, a spell that makes a token, and a dies-trigger.
 */
export const EXAMPLE_CARDS = [
  'serra-angel',
  'shock',
  'pacifism',
  'bake-into-a-pie',
  'vengeful-bloodwitch',
] as const;

/**
 * Where those examples live, relative to the repository root. Exported because
 * the CLI seeds the compiler's corpus from the same directory, and two literals
 * that must move together are one literal too many.
 */
export const EXAMPLE_DIR = 'engine/crates/carddsl/examples';

/** The rendered contract, read and assembled once per process. */
let cachedSystem: string | undefined;

/**
 * The system prompt: the contract, the worked examples and the whole DSL
 * vocabulary, as one string.
 *
 * `root` is resolved inside rather than as a default argument: `repoRoot()`
 * walks the filesystem, this is called once per attempt per card, and a default
 * argument is evaluated even when the memo below is about to be returned.
 *
 * @throws if the committed vocabulary or the contract is missing
 */
export function systemPrompt(root?: string): string {
  cachedSystem ??= renderSystemPrompt(root ?? repoRoot());
  return cachedSystem;
}

/** `<revision>-<hash of the rendered prompt>`, e.g. `1-3f2a9c04`. */
export function promptVersion(root?: string): string {
  const hash = createHash('sha256').update(systemPrompt(root)).digest('hex').slice(0, HASH_LENGTH);
  return `${String(PROMPT_REVISION)}-${hash}`;
}

function renderSystemPrompt(root: string): string {
  const contract = readFileSync(join(PROMPT_DIR, 'compiler.md'), 'utf8');
  const vocabulary = readFileSync(join(PROMPT_DIR, 'vocabulary.md'), 'utf8');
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
