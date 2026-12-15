/**
 * The agent route's export half: one self-contained Markdown bundle per card,
 * written for a Claude Code subagent to translate by hand.
 *
 * This is a **transport, not a second compiler**. A bundle carries exactly what
 * the API route's request carries — the same printed facts, the same numbered
 * oracle lines, MTGA's classification, the same few-shot neighbours picked by
 * the same corpus, the rules section of the same `prompts/compiler.md` and the
 * same vocabulary — and `ingest.ts` puts what comes back through the same
 * validators and the same test generator. The only differences are the ones the
 * transport forces: a subagent writes a file rather than a structured-output
 * answer, so the bundle spells out the file's name and the parts of it the
 * subagent must copy rather than write.
 *
 * Everything here is deterministic — no clock, no absolute path, no set order —
 * so exporting the same cards twice writes the same bytes, and a diff of a bundle
 * directory means the card or the contract moved.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { repoRoot, type CardDef } from '@mtg-lab/engine-client';

import { buildBundle, withFewShots, type CompileBundle } from './bundle.js';
import { COMPILED_DIR, compiledFileName } from './cache.js';
import { agentCompilerVersion, assembleCard, metaFrom, type MetaOptions } from './carddef.js';
import { EXAMPLE_CARDS, EXAMPLE_DIR, PROMPT_DIR, promptVersion } from './prompt.js';
import type { CompiledCorpus } from './corpus.js';
import type { CardOutcome } from './run.js';
import type { CardSource, CompileInput } from './source.js';
import { TOKEN_DIR, jsonFilesIn } from './tests/bridge.js';

/** The file a bundle is written as, inside its card's directory. */
export const BUNDLE_FILE = 'bundle.md';

/** The file the subagent writes, next to the bundle. */
export const CARD_FILE = 'card.json';

/** Once per export directory: the batch protocol. */
export const README_FILE = 'README.md';

/** Once per export directory: the DSL, as `mtg-engine schema --vocabulary` prints it. */
export const VOCABULARY_FILE = 'VOCABULARY.md';

/** Once per export directory: the five hand-written cards the API's system prompt shows. */
export const EXAMPLES_FILE = 'EXAMPLES.md';

/** Once per export directory: the token catalogue `createToken` names. */
export const TOKENS_FILE = 'TOKENS.md';

/** Where `cards ingest` writes what went wrong, so the next pass reads it in the bundle. */
export const FAILURES_HEADING = '## Last ingest failures';

/** How many bundles one subagent is handed at a time; see `docs/compiler.md`. */
export const BATCH_SIZE = 25;

/**
 * The `meta` the agent route stamps on what it writes, and therefore its cache
 * key. No `model`: the subagent's model is whatever the session runs on, and a
 * key that moved with it would recompile every card on a model upgrade.
 */
export function agentMetaOptions(sourceHash: string, schemaVersion: number): MetaOptions {
  return { compilerVersion: agentCompilerVersion(promptVersion()), schemaVersion, sourceHash };
}

/** `<slug>--<id8>`: the compiled file's name without `.json`, so the two sort together. */
export function bundleDirName(name: string, oracleId: string): string {
  return compiledFileName(name, oracleId).replace(/\.json$/, '');
}

/**
 * The card the subagent starts from: every field it must not write already
 * filled in, and `abilities` empty. Ingest re-assembles the card from the card
 * source and checks the copy against it, so this is a convenience and not a
 * trust boundary.
 */
export function cardSkeleton(
  input: CompileInput,
  sourceHash: string,
  schemaVersion: number,
): CardDef {
  return assembleCard(input, [], metaFrom(agentMetaOptions(sourceHash, schemaVersion)));
}

/** One card to export: its bundle (with neighbours) and the lines that kept it off the fast path. */
export interface AgentBundleItem {
  readonly bundle: CompileBundle;
  readonly blockers: readonly string[];
}

/**
 * The bundles a compile run leaves for the agent route: one per card it would
 * have asked the model about, with the neighbours the API request would carry.
 * Called after the run, so the corpus already holds every card it compiled.
 */
export function agentBundleItems(
  outcomes: readonly CardOutcome[],
  source: CardSource,
  corpus: CompiledCorpus,
): AgentBundleItem[] {
  return outcomes
    .filter((outcome) => outcome.route === 'would-ask')
    .flatMap((outcome) => {
      const input = source.get(outcome.name);
      return input === null
        ? []
        : [{ bundle: withFewShots(buildBundle(input), corpus), blockers: outcome.blockers }];
    });
}

/**
 * The rules section of the API route's contract, verbatim.
 *
 * Read out of `prompts/compiler.md` rather than restated, so a rule added for
 * the model reaches the subagent too, and a rule edit moves `promptVersion` for
 * both routes at once.
 */
export function contractRules(): string {
  const contract = readFileSync(join(PROMPT_DIR, 'compiler.md'), 'utf8');
  const start = contract.indexOf('## The rules');
  const end = contract.indexOf('## Worked examples');
  if (start === -1 || end === -1) throw new Error('prompts/compiler.md has lost its rules section');
  return contract.slice(start + '## The rules'.length, end).trim();
}

/** The whole bundle for one card, as Markdown. */
export function renderBundle(
  item: AgentBundleItem,
  schemaVersion: number,
  exportDir: string,
): string {
  const { bundle, blockers } = item;
  const { input } = bundle;
  const dirName = bundleDirName(input.name, input.oracleId);
  const skeleton = cardSkeleton(input, bundle.sourceHash, schemaVersion);

  const sections = [
    `# Compile: ${input.name}`,
    '',
    `Translate this card's oracle text into the card DSL and write the result to`,
    `\`${dirName}/${CARD_FILE}\`, next to this file. The DSL is \`../${VOCABULARY_FILE}\`, five`,
    `worked examples are \`../${EXAMPLES_FILE}\`, the tokens you may create are`,
    `\`../${TOKENS_FILE}\`, and the batch protocol is \`../${README_FILE}\`.`,
    '',
    '## Printed',
    '',
    printedRows(input),
    '',
    '## Oracle text, verbatim',
    '',
    "Every ability's `text` must be a piece of this, character for character (reminder text",
    'in parentheses may be left out).',
    '',
    '```',
    input.oracleText === '' ? '(no rules text)' : input.oracleText,
    '```',
    '',
    '## Oracle lines',
    '',
    bundle.lines.length === 0
      ? '(none — this card prints no rules text)'
      : bundle.lines.map((line, index) => `${String(index + 1)}. ${line}`).join('\n'),
  ];

  if (input.faces.length > 1) {
    sections.push('', '## Faces', '');
    for (const face of input.faces) {
      sections.push(
        `### ${face.name} — ${face.typeLine}${face.manaCost === '' ? '' : ` — ${face.manaCost}`}`,
        '',
        '```',
        face.oracleText,
        '```',
        '',
      );
    }
    sections.pop();
  }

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

  if (blockers.length > 0) {
    sections.push(
      '',
      '## Why the fast path did not take it',
      '',
      'No compiled card has translated these lines yet:',
      '',
      blockers.map((line) => `- ${line}`).join('\n'),
    );
  }

  sections.push('', '## The rules', '', contractRules(), '', '## Writing it down', '', AGENT_RULES);

  if (bundle.fewShots.length > 0) {
    sections.push(
      '',
      '## Cards like this one, already compiled',
      '',
      'Picked by the same corpus the API route uses. They are correct: follow their style and reuse',
      'their shapes wherever a line says the same thing. `meta` is left out because yours is fixed',
      'below.',
      '',
      fewShots(bundle.fewShots),
    );
  }

  sections.push(
    '',
    `## Output: \`${dirName}/${CARD_FILE}\``,
    '',
    'This, with `abilities` filled in — one per oracle line above, in that order. Copy every',
    'other field exactly as it is here.',
    '',
    '```json',
    JSON.stringify(skeleton, null, 2),
    '```',
    '',
    'Then run, from the repository root:',
    '',
    '```bash',
    `mise exec -- pnpm cards ingest ${exportDir} --card ${dirName}`,
    '```',
    '',
  );
  return sections.join('\n');
}

/**
 * What the agent route adds to the shared rules: the parts a structured-output
 * answer never had to be told, because the schema enforced them.
 */
const AGENT_RULES = [
  `- Write one JSON file, \`${CARD_FILE}\`: the skeleton at the bottom of this bundle with`,
  '  `abilities` filled in. Never change `key`, `name`, `printed`, `support` or `meta` — ingest',
  '  rebuilds `printed` from the card database and recomputes `support`, and rejects a card',
  '  whose copy of them differs. There is no `notes` or `confidence` field: say what you were',
  '  unsure about in your report to whoever handed you the batch.',
  `- Compose only from \`../${VOCABULARY_FILE}\`. Every \`kind\` must be spelled as it is there;`,
  '  there are no new `kind`s, and an unknown one is rejected before anything else is read.',
  '  The vocabulary is the whole DSL: a shape it does not list (a selector field, a reference)',
  "  is a gap, and the engine's source will not turn up a hidden one.",
  '- A line the vocabulary cannot express is `{"kind": "unsupported", "text": …, "reason": …,',
  '  "proposal": {"name": …, "description": …, "exampleParams": …}}`. Always give the `proposal`:',
  '  `cards gaps` folds them into the list of verbs the engine needs next.',
  `- Tokens are named from \`../${TOKENS_FILE}\` (\`token:goblin\`, \`token:food\`, …), and a`,
  '  token that is not there is an `unsupported` line: match colour, type, power/toughness and',
  '  abilities, not just the creature type.',
  `- Ingest runs \`ajv\`, then \`text ⊂ oracle\`, then the engine's \`validate_card\`, then the`,
  '  generated baseline tests. Anything it rejects is appended to this file under',
  `  \`${FAILURES_HEADING}\`; fix exactly that and write the file again.`,
].join('\n');

function printedRows(input: CompileInput): string {
  const rows: [string, string][] = [
    ['name', input.name],
    ['oracle id', input.oracleId],
    ['mana cost', input.manaCost === '' ? '(none)' : input.manaCost],
    ['type line', input.typeLine],
  ];
  if (input.power !== null || input.toughness !== null) {
    rows.push(['power/toughness', `${input.power ?? '?'}/${input.toughness ?? '?'}`]);
  }
  if (input.loyalty !== null) rows.push(['loyalty', input.loyalty]);
  if (input.keywords.length > 0) rows.push(['keywords', input.keywords.join(', ')]);
  if (input.layout !== 'normal') rows.push(['layout', input.layout]);
  return rows.map(([key, value]) => `- ${key}: ${value}`).join('\n');
}

function fewShots(cards: readonly CardDef[]): string {
  return cards
    .map((card) => {
      const shown: Partial<CardDef> = { ...card };
      delete shown.meta;
      return [
        `### ${card.name} — ${card.printed.typeLine}`,
        '',
        '```json',
        JSON.stringify(shown, null, 2),
        '```',
      ].join('\n');
    })
    .join('\n\n');
}

/** The batch protocol, written once per export directory. */
export function renderReadme(dirNames: readonly string[], exportDir: string): string {
  return [
    '# Agent compile batch',
    '',
    `${String(dirNames.length)} card(s) the fast path could not compile, one directory each. Each`,
    `directory holds a \`${BUNDLE_FILE}\`: everything known about the card, the rules, the`,
    `neighbouring cards already compiled, and the exact \`${CARD_FILE}\` to write. The DSL is`,
    `\`${VOCABULARY_FILE}\`, next to this file, with \`${EXAMPLES_FILE}\` and \`${TOKENS_FILE}\`.`,
    '',
    '## Protocol',
    '',
    `1. Read \`${VOCABULARY_FILE}\`, \`${EXAMPLES_FILE}\` and \`${TOKENS_FILE}\` once.`,
    `2. For every directory below, read its \`${BUNDLE_FILE}\` and write \`${CARD_FILE}\` next to it.`,
    '   Translate every bundle; a line you cannot express is an `unsupported` ability with a',
    '   `proposal`, never a skipped card.',
    '3. From the repository root, run:',
    '',
    '   ```bash',
    `   mise exec -- pnpm cards ingest ${exportDir}`,
    '   ```',
    '',
    '   It validates every card, copies the good ones into `' + COMPILED_DIR + '/`, generates',
    '   and runs their baseline tests, and prints one line per card. It exits 1 while any card',
    '   is rejected or `needs-review`.',
    `4. For each card it did not accept, read the \`${FAILURES_HEADING}\` section it appended to`,
    `   that card's \`${BUNDLE_FILE}\`, fix \`${CARD_FILE}\`, and run ingest again. Repeat until`,
    '   it exits 0, or until a card has failed three passes — then leave it and name it in your',
    '   report.',
    '5. Report: which cards are `supported`, which are `partial` (and the proposals you made),',
    '   and which you gave up on.',
    '',
    '## Cards',
    '',
    ...dirNames.map((name) => `- \`${name}/\``),
    '',
  ].join('\n');
}

/** The five worked examples, rendered from the same cards the API's system prompt shows. */
export function renderExamples(root: string = repoRoot()): string {
  const examples = EXAMPLE_CARDS.map((slug) => {
    const card = JSON.parse(
      readFileSync(join(root, EXAMPLE_DIR, `${slug}.json`), 'utf8'),
    ) as CardDef;
    return [
      `## ${card.name} — ${card.printed.typeLine}`,
      '',
      '```',
      card.printed.oracleText,
      '```',
      '',
      '```json',
      JSON.stringify(card.abilities, null, 2),
      '```',
    ].join('\n');
  });
  return [
    '# Worked examples',
    '',
    "Hand-written cards the engine's own tests load: one shape each — keywords, a targeted spell,",
    "an Aura's statics, a spell that makes a token, a dies-trigger. Only `abilities` is shown,",
    'because that is the only part you write.',
    '',
    examples.join('\n\n'),
    '',
  ].join('\n');
}

/** The token catalogue, one row per entry, so a `createToken` names one that exists. */
export function renderTokens(root: string = repoRoot()): string {
  const rows = jsonFilesIn(join(root, TOKEN_DIR)).map((path) => {
    const token = JSON.parse(readFileSync(path, 'utf8')) as CardDef;
    const { printed } = token;
    const pt = printed.power === undefined ? '' : `${printed.power}/${printed.toughness ?? '?'}`;
    const abilities = token.abilities.map((ability) => ability.text).join(' / ');
    return `| \`${token.key}\` | ${printed.typeLine} | ${(printed.colors ?? []).join('')} | ${pt} | ${abilities} |`;
  });
  return [
    '# Token catalogue',
    '',
    '`createToken` takes one of these keys. A token a card makes that is not here is an',
    '`unsupported` line, with a proposal naming the token it would need.',
    '',
    '| Key | Type line | Colours | P/T | Abilities |',
    '| --- | --- | --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

/**
 * Every file a batch consists of, by path relative to the export directory.
 *
 * Pure, so the tests can pin it and `--dry-run` can list it; `exportDir` is
 * only quoted in the ingest commands the files tell the subagent to run.
 */
export function exportFiles(
  items: readonly AgentBundleItem[],
  schemaVersion: number,
  exportDir: string,
): Map<string, string> {
  const names = items.map((item) =>
    bundleDirName(item.bundle.input.name, item.bundle.input.oracleId),
  );
  const files = new Map<string, string>([
    [README_FILE, renderReadme(names, exportDir)],
    [VOCABULARY_FILE, readFileSync(join(PROMPT_DIR, 'vocabulary.md'), 'utf8')],
    [EXAMPLES_FILE, renderExamples()],
    [TOKENS_FILE, renderTokens()],
  ]);
  items.forEach((item, index) => {
    files.set(join(names[index] ?? '', BUNDLE_FILE), renderBundle(item, schemaVersion, exportDir));
  });
  return files;
}

/**
 * Write a batch.
 *
 * A `card.json` already in a card's directory is left alone — re-exporting a
 * half-done batch must not throw away work — but `bundle.md` is rewritten, which
 * also clears its last failures: a fresh export is a fresh context.
 */
export function writeAgentBundles(
  dir: string,
  items: readonly AgentBundleItem[],
  schemaVersion: number,
): void {
  for (const [path, content] of exportFiles(items, schemaVersion, dir)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), content);
  }
}

/**
 * Replace a bundle's `## Last ingest failures` section, or drop it when there
 * are none. Last, not all: a second pass needs what is wrong now, and a
 * history of fixed mistakes would read as more to fix.
 */
export function recordFailures(bundlePath: string, failures: readonly string[]): void {
  let text: string;
  try {
    text = readFileSync(bundlePath, 'utf8');
  } catch {
    return;
  }
  const at = text.indexOf(`\n${FAILURES_HEADING}\n`);
  const base = at === -1 ? text : `${text.slice(0, at).replace(/\n+$/, '')}\n`;
  const next =
    failures.length === 0 ? base : `${base}\n${FAILURES_HEADING}\n\n${failures.join('\n')}\n`;
  if (next !== text) writeFileSync(bundlePath, next);
}
