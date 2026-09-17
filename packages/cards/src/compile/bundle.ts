/**
 * The deterministic input bundle: everything about one card that the compiler
 * reasons over, and the hash that identifies it.
 *
 * The hash is the whole point. `sourceHash` covers **exactly** what the model is
 * shown about the card and nothing else — not the prompt, not the schema
 * version, not the model name, and in particular **not the few-shot
 * neighbours**. Those are the other components of the cache key (`cache.ts`),
 * kept apart so that each answers a different question: a changed `sourceHash`
 * means Scryfall reworded the card, a changed `promptVersion` means we changed
 * our mind about how to ask.
 *
 * Neighbours are excluded because they grow: the corpus gains a card every time
 * the compiler succeeds, so folding them into the key would invalidate every
 * card in the deck on every card in the deck, and nothing would ever be a cache
 * hit.
 */

import { createHash } from 'node:crypto';

import type { CardDef } from '@mtg-lab/engine-client';

import type { CompiledCorpus } from './corpus.js';
import type { CompileInput } from './source.js';
import { canonicalJson, oracleLines } from './text.js';

/** How many already-compiled cards a prompt carries as examples. */
export const FEW_SHOT_LIMIT = 5;

/** One card, ready to be turned into a prompt or handed to the fast path. */
export interface CompileBundle {
  readonly input: CompileInput;
  /**
   * The card's oracle text, split into the lines that become abilities, with
   * reminder text removed. Empty for a vanilla creature or a basic land.
   */
  readonly lines: readonly string[];
  /** sha256 of the canonical JSON of {@link input}. */
  readonly sourceHash: string;
  /** Up to {@link FEW_SHOT_LIMIT} compiled cards like this one. Not hashed. */
  readonly fewShots: readonly CardDef[];
}

/**
 * Bundle one card.
 *
 * Pure apart from the corpus lookup, and the corpus only ever touches
 * `fewShots`, so calling this twice on the same {@link CompileInput} with two
 * different corpora yields the same `sourceHash` both times. That is the
 * property the cache rests on and the one the tests pin.
 */
export function buildBundle(
  input: CompileInput,
  corpus: CompiledCorpus | null = null,
): CompileBundle {
  return {
    input,
    lines: oracleLines(input.oracleText),
    sourceHash: sourceHash(input),
    fewShots: corpus?.neighbours(input) ?? [],
  };
}

/**
 * The same bundle with its few-shot neighbours filled in.
 *
 * Picking neighbours walks the corpus, and only the model path ever reads them —
 * a cached card, a fast-path card and a dry run all throw them away. So a run
 * bundles without a corpus and calls this on the one branch that asks a model.
 * Safe because `sourceHash` deliberately does not cover the neighbours.
 */
export function withFewShots(bundle: CompileBundle, corpus: CompiledCorpus): CompileBundle {
  return { ...bundle, fewShots: corpus.neighbours(bundle.input) };
}

/** sha256 over the canonical JSON of everything the model is told about a card. */
export function sourceHash(input: CompileInput): string {
  return createHash('sha256').update(canonicalJson(input)).digest('hex');
}

/**
 * Roughly how many tokens a piece of prompt comes to.
 *
 * Four characters to a token, which is the usual English approximation and is
 * what `--dry-run` reports with, because `client.messages.countTokens` is an API
 * call and the whole point of a dry run is that it makes none. Good to about
 * 10%, which is the right precision for "is this deck worth $0.30 or $3.00".
 */
export function approximateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}
