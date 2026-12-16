'use server';

import type { CardLookup } from '@/lib/replay/describe';
import { lookUpCards } from '@/lib/replays';

/** More distinct cards than two decks and their tokens could ever hold. */
const MAX_KEYS = 400;

/**
 * Name the cards of a game file opened in the browser. The file itself never
 * reaches the server — only its card keys do, and only to be looked up.
 */
export async function lookUpReplayCards(keys: unknown): Promise<CardLookup> {
  if (!Array.isArray(keys)) return {};
  const distinct = [...new Set(keys.filter((key): key is string => typeof key === 'string'))]
    .filter((key) => key.length <= 128)
    .slice(0, MAX_KEYS);
  return Promise.resolve(lookUpCards(distinct));
}
