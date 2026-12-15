/**
 * Clef answers kept on disk, one file per (text, questions) pair, so asking the
 * same thing twice — the eval rerun, the same search again in a session — costs
 * nothing. The key is a hash of both: rewording a question asks again, and so
 * does anything that changes the text (the ask, the deck, the candidates).
 */
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { Answer, Classifier, Question } from '@mtg-lab/cards/clef';

/** Where the retrieval caches live; one directory per use under it. */
export const RETRIEVAL_CACHE_ROOT = join(homedir(), '.cache', 'mtg-lab');

export interface CachedClassification {
  readonly answers: Readonly<Record<string, Answer>>;
  /** What this call cost; 0 when it came from the cache. */
  readonly costUsd: number;
  readonly cached: boolean;
}

/** What one cache file holds; `state` is kept to read a file by eye. */
interface CacheEntry {
  readonly state: string;
  readonly answers: Readonly<Record<string, Answer>>;
}

/** Ask `classifier`, or answer from `cacheDir` when it was asked this before. */
export async function classifyCached(
  classifier: Classifier,
  state: string,
  questions: Readonly<Record<string, Question>>,
  cacheDir: string,
): Promise<CachedClassification> {
  const key = createHash('sha256')
    .update(`${JSON.stringify(questions)}\n${state}`)
    .digest('hex');
  const path = join(cacheDir, `${key}.json`);
  const hit = await readEntry(path);
  if (hit !== null) return { answers: hit.answers, costUsd: 0, cached: true };
  const result = await classifier.classify(state, questions);
  const entry: CacheEntry = { state, answers: result.answers };
  await mkdir(cacheDir, { recursive: true });
  await writeFile(path, JSON.stringify(entry));
  return { answers: result.answers, costUsd: result.costUsd, cached: false };
}

async function readEntry(path: string): Promise<CacheEntry | null> {
  const body = await readFile(path, 'utf8').catch(() => null);
  if (body === null) return null;
  try {
    return JSON.parse(body) as CacheEntry;
  } catch {
    return null; // A half-written file is worth asking again, not crashing over.
  }
}
