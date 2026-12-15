/**
 * `data/cards/compiled/` as a cache, and `data/cards/support.json` as its index.
 *
 * There is no cache file and no manifest: the compiled card *is* the cache
 * entry, because its `meta` already records the four things that decide whether
 * it is still current — the hash of the card facts it was compiled from, the DSL
 * schema version, the prompt version (spelled inside `compilerVersion`) and the
 * model. Hash those four and you have the key; hash them again from what is on
 * disk and you know whether to skip the card. A separate manifest could only get
 * out of step with the files it describes.
 *
 * That is also what makes a re-run free rather than merely cheap: nothing is
 * asked of the model, and nothing is asked of the bridge either.
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CardDef } from '@mtg-lab/engine-client';

import { canonicalJson, slugify } from './text.js';

/** Where compiled cards are committed, relative to the repository root. */
export const COMPILED_DIR = 'data/cards/compiled';

/** Where the support index is committed, relative to the repository root. */
export const SUPPORT_PATH = 'data/cards/support.json';

/** How much of the oracle id goes in a file name. */
const ID_PREFIX = 8;

/** The four things that decide whether a compiled card is still current. */
export interface CacheKeyParts {
  readonly sourceHash: string;
  readonly schemaVersion: number;
  /** `fastpath`, or `llm-p<promptVersion>` — the prompt version lives in here. */
  readonly compilerVersion: string;
  /** Absent when the fast path wrote the card. */
  readonly model?: string | null;
}

/** sha256 of the four, canonically. */
export function cacheKey(parts: CacheKeyParts): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        sourceHash: parts.sourceHash,
        schemaVersion: parts.schemaVersion,
        compilerVersion: parts.compilerVersion,
        model: parts.model ?? null,
      }),
    )
    .digest('hex');
}

/** The key a card on disk was written under, read back out of its `meta`. */
export function cacheKeyOf(card: CardDef): string {
  return cacheKey({
    sourceHash: card.meta.sourceHash,
    schemaVersion: card.meta.schemaVersion,
    compilerVersion: card.meta.compilerVersion,
    model: card.meta.model ?? null,
  });
}

/**
 * `<slug>--<first 8 of the oracle id>.json`.
 *
 * The name is there to be read in a diff and the id is there to make it unique:
 * two cards can share a name across a rename, and the slug alone would collide.
 * Eight hex characters is four billion, which is plenty for 3,479 cards and
 * short enough to leave the name legible.
 */
export function compiledFileName(name: string, oracleId: string): string {
  return `${slugify(name)}--${oracleId.replaceAll('-', '').slice(0, ID_PREFIX)}.json`;
}

/** Where one card's file belongs, under `dir`. */
export function compiledPath(dir: string, name: string, oracleId: string): string {
  return join(dir, compiledFileName(name, oracleId));
}

/** The card already at `path`, or `null` when there is none or it is unreadable. */
export function readCompiled(path: string): CardDef | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as CardDef;
  } catch {
    // A half-written file is worth recompiling over, not crashing over.
    return null;
  }
}

/**
 * Whether the card on disk was compiled under exactly this key.
 *
 * Deliberately an equality and not a comparison: an *older* prompt is as much a
 * reason to recompile as a newer one, because "this was written by something
 * else" is the only thing the key can honestly tell you.
 */
export function isFresh(existing: CardDef | null, key: string): boolean {
  return existing !== null && cacheKeyOf(existing) === key;
}

/**
 * Write one compiled card.
 *
 * Two-space JSON with a trailing newline, which is what `carddsl`'s own examples
 * are written as, so a hand-written card and a compiled one diff the same way.
 * `data/` is outside prettier's reach for exactly this reason.
 */
export function writeCompiled(path: string, card: CardDef): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(card, null, 2)}\n`);
}

/** What `support.json` records about one card. */
export interface SupportEntry {
  readonly name: string;
  readonly status: CardDef['support']['status'];
  /** Present only when the status is not `supported`. */
  readonly reasons?: readonly string[];
}

/** `support.json`: oracle id → verdict, which the deck builder filters on. */
export type SupportIndex = Record<string, SupportEntry>;

export function readSupport(path: string): SupportIndex {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as SupportIndex)
      : {};
  } catch {
    return {};
  }
}

/**
 * Rewrite `support.json` with these cards folded in, keys sorted.
 *
 * Merged rather than replaced, because a run is usually one deck and the file
 * covers every card ever compiled. Sorted because it is committed, and an
 * unsorted map would make every run a diff of the whole file.
 */
export function writeSupport(path: string, cards: readonly CardDef[]): SupportIndex {
  return applySupport(
    path,
    cards.map((card) => ({
      card,
      status: card.support.status,
      ...(card.support.reasons === undefined ? {} : { reasons: card.support.reasons }),
    })),
  );
}

/** One card's verdict, as the review loop (not the compiler) decided it. */
export interface SupportVerdict {
  readonly card: CardDef;
  readonly status: CardDef['support']['status'];
  readonly reasons?: readonly string[];
}

/**
 * Fold reviewed verdicts into `support.json`.
 *
 * The one rule beyond merging: a failing test may only *downgrade* a card the
 * compiler called `supported`. A `partial` card stays partial whatever its tests
 * say, because the two are different facts — `partial` is "a line of this card
 * could not be written in the DSL", and `needs-review` is "the lines that were
 * written do not hold". Overwriting the first with the second would hide the
 * vocabulary gap that `cards gaps` reads out of it.
 */
export function applySupport(path: string, verdicts: readonly SupportVerdict[]): SupportIndex {
  const index = readSupport(path);
  for (const verdict of verdicts) {
    // The compiler's own call on *this* card, not the index's on an older
    // compile of it: a card recompiled once the vocabulary grew has to be able
    // to leave `partial` behind.
    const compiled = verdict.card.support.status;
    const status =
      compiled === 'partial' || compiled === 'unsupported' ? compiled : verdict.status;
    const reasons = verdict.reasons ?? [];
    index[verdict.card.key] = {
      name: verdict.card.name,
      status,
      ...(reasons.length === 0 ? {} : { reasons: [...reasons] }),
    };
  }

  const sorted = Object.fromEntries(
    Object.entries(index).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, `${JSON.stringify(sorted, null, 2)}\n`);
  return sorted;
}
