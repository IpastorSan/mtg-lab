/**
 * What every deck-building tool reads: the pool database, the pool's facts held
 * in memory, and `support.json`. Opened once per session and handed to plain
 * functions, so the pi extension stays wiring and the tools test against the
 * fixture pool.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

import { DEFAULT_DB_PATH } from '@mtg-lab/cards';
import { clefFromEnv, type Classifier } from '@mtg-lab/cards/clef';
import { openVecDb } from '@mtg-lab/cards/search';
import { readSupport, SUPPORT_PATH, type SupportIndex } from '@mtg-lab/cards/support';

import { openPool, type CardPool } from '../pool.js';

export interface ToolContext {
  /** Read-only, with sqlite-vec loaded when the pool has vectors to search. */
  readonly db: DatabaseSync;
  readonly pool: CardPool;
  /** `support.json` as it is now: a session's context re-reads it when the file changes. */
  readonly support: SupportIndex;
  /**
   * Clef, for reading asks and ordering hits — or a function making it on
   * first use. Absent, search is the plain hybrid search.
   */
  readonly classifier?: Classifier | (() => Classifier);
  /** Where Clef's answers are cached (`intent/`, `rerank/` under it); `~/.cache/mtg-lab` by default. */
  readonly cacheRoot?: string;
}

/** The nearest `<ancestor>/<relativePath>` that exists, searching up from `from`. */
export function findUp(from: string, relativePath: string): string | null {
  for (let directory = resolve(from); ; directory = dirname(directory)) {
    const candidate = join(directory, relativePath);
    if (existsSync(candidate)) return candidate;
    if (dirname(directory) === directory) return null;
  }
}

/**
 * The pool database to open: `MTG_LAB_POOL_DB` when set, otherwise the nearest
 * `data/cards.sqlite` above `cwd` — the rule the web app follows.
 *
 * @throws naming the fix when there is none
 */
export function poolDbPath(cwd: string, env: NodeJS.ProcessEnv = process.env): string {
  const override = env['MTG_LAB_POOL_DB'];
  if (override !== undefined && override !== '') return resolve(cwd, override);
  const found = findUp(cwd, DEFAULT_DB_PATH);
  if (found === null) {
    throw new Error(
      `no ${DEFAULT_DB_PATH} above ${cwd} — run \`pnpm cards build\`, or point MTG_LAB_POOL_DB at one`,
    );
  }
  return found;
}

/**
 * `support.json`, read again whenever its modification time moves. A session
 * outlives a compile: the cards a Claude Code session ingests, or the fast
 * path `compile_missing_cards` runs, are in the next answer without a restart.
 */
export function liveSupport(path: string | null): () => SupportIndex {
  let read: { at: number; index: SupportIndex } | null = null;
  return () => {
    if (path === null) return {};
    const at = statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? -1;
    if (read?.at !== at) read = { at, index: at < 0 ? {} : readSupport(path) };
    return read.index;
  };
}

/**
 * Open the pool read-only and read `support.json` from the checkout around
 * `cwd`, again whenever it changes. A missing `support.json` is an empty index
 * — every card then reads "not compiled yet", which is what it means.
 */
export function openToolContext(cwd: string, env: NodeJS.ProcessEnv = process.env): ToolContext {
  const db = openVecDb(poolDbPath(cwd, env), { readOnly: true });
  let clef: Classifier | Error | undefined;
  try {
    const support = liveSupport(findUp(cwd, SUPPORT_PATH));
    return {
      db,
      pool: openPool(db),
      get support() {
        return support();
      },
      // Made on first search, so a session without credentials only loses the
      // Clef steps — and says so — rather than failing to open. A failure is
      // kept too: the credentials do not appear mid-session.
      classifier: () => {
        if (clef === undefined) {
          try {
            clef = clefFromEnv({ cwd });
          } catch (error) {
            clef = error instanceof Error ? error : new Error(String(error));
          }
        }
        if (clef instanceof Error) throw clef;
        return clef;
      },
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

/** What `support.json` says the engine makes of a card; "not compiled yet" when it says nothing. */
export function simulatable(support: SupportIndex, oracleId: string): string {
  return support[oracleId]?.status ?? 'not compiled yet';
}

/**
 * A support status as a search row or a card shows it: `supported`, or what
 * keeps the card out of `simulate_deck` — "not simulatable yet (partial)".
 */
export function simCell(status: string): string {
  return status === 'supported' ? status : `not simulatable yet (${status})`;
}
