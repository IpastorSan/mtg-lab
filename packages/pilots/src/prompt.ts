/**
 * The system prompt, and the version stamped on everything it produced.
 *
 * It lives in `prompts/pilot.md` rather than in a template literal because it is
 * the largest single thing in the project that a human has to read and edit, and
 * a markdown file is reviewable in a way that a 400-line string is not. It is
 * read once and cached: the text has to be byte-identical from one decision to
 * the next or prompt caching stops working, and re-reading a file every decision
 * is an invitation for it not to be.
 *
 * The version is a revision number the author bumps plus a hash of the text,
 * because either alone is a trap. A hand-set version goes stale the moment
 * somebody edits the prompt and forgets; a bare hash tells you two runs differ
 * but not which came first. Together they say both, and every line of the
 * decision log carries one, so a fine-tuning set built from months of games can
 * still be split by which prompt produced it.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { CACHE_MINIMUM_TOKENS } from './pricing.js';

/** Bump this when the prompt changes in a way a reader should be told about. */
export const PROMPT_REVISION = 2;

/** How much of the hash the version carries; enough to tell revisions apart. */
const HASH_LENGTH = 8;

/** The pessimistic end of the usual characters-per-token range for English prose. */
const CHARS_PER_TOKEN = 4;

/**
 * The floor the prompt is written to clear, in characters.
 *
 * Haiku 4.5 will not cache a prefix shorter than its minimum — silently, with no
 * error and a zero in `cache_creation_input_tokens` — and the system prompt is
 * the only stable prefix a pilot has. A prompt this long clears that floor with
 * room to spare even at the pessimistic tokens-per-character ratio, and the test
 * that asserts it is what stops a future edit from quietly trimming the prompt
 * below the line and tripling the bill.
 */
export const PROMPT_MINIMUM_CHARS = CACHE_MINIMUM_TOKENS['claude-haiku-4-5'] * CHARS_PER_TOKEN;

/** The pilot's system prompt, and what to call this revision of it. */
export interface PilotPrompt {
  /** The text, as the model is given it. */
  readonly text: string;
  /** `<revision>-<hash>`, e.g. `1-3f2a9c04`. */
  readonly version: string;
}

/** Where the markdown lives, relative to this module in both `src/` and `dist/`. */
const PROMPT_FILE = join(import.meta.dirname, '..', 'prompts', 'pilot.md');

let cached: PilotPrompt | undefined;

/** The system prompt, read once per process. */
export function pilotPrompt(): PilotPrompt {
  cached ??= load();
  return cached;
}

/** Read it and version it. */
function load(): PilotPrompt {
  return versionedPrompt(PROMPT_FILE, PROMPT_REVISION);
}

/** A prompt file and its `<revision>-<hash>` version; the annotator's rubric is versioned the same way. */
export function versionedPrompt(file: string, revision: number): PilotPrompt {
  const text = readFileSync(file, 'utf8');
  const hash = createHash('sha256').update(text).digest('hex').slice(0, HASH_LENGTH);
  return { text, version: `${String(revision)}-${hash}` };
}
