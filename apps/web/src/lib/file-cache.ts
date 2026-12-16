/**
 * What a JSON file on disk came to, kept until the file changes.
 *
 * Benchmarks and replays are thousands of files nobody rewrites, and a listing
 * should not parse them all on every visit: an entry is reused while the
 * file's mtime and size are what they were when it was read. A file that does
 * not parse is remembered too, as the sentence saying why, so a broken file
 * costs one read rather than one per request.
 *
 * Node's `fs` and nothing else, so the readers built on it can be unit-tested
 * outside the server.
 */

import { readFileSync, statSync } from 'node:fs';

type Cached = { stamp: string; value: unknown };

const handle = globalThis as typeof globalThis & {
  __mtgLabFileCache?: Map<string, Cached>;
};

/**
 * `parse` applied to the file's JSON, or the reason it could not be: a
 * sentence, never a throw. `kind` keeps two readings of one file apart.
 */
export function readCached<T>(
  file: string,
  kind: string,
  parse: (value: unknown) => T,
): T | string {
  const cache = (handle.__mtgLabFileCache ??= new Map<string, Cached>());
  let stamp: string;
  try {
    const stats = statSync(file);
    stamp = `${String(stats.mtimeMs)}:${String(stats.size)}`;
  } catch {
    return `${file} does not exist`;
  }
  const key = `${kind}:${file}`;
  const cached = cache.get(key);
  if (cached?.stamp === stamp) return cached.value as T | string;
  let value: T | string;
  try {
    value = parse(JSON.parse(readFileSync(file, 'utf8')));
  } catch (error) {
    value = error instanceof Error ? error.message : String(error);
  }
  cache.set(key, { stamp, value });
  return value;
}
