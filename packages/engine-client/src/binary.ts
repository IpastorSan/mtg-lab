/**
 * Where `mtg-engine` is.
 *
 * One answer for the client, the type generator and the tests, because "which
 * binary did that come from?" is a question worth never having to ask: an
 * `MTG_ENGINE_BIN` that points somewhere stale looks exactly like a protocol
 * change, and so does a `target/debug` build from last week.
 */
import { existsSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';

/** The environment variable that overrides everything below. */
export const ENGINE_BINARY_ENV = 'MTG_ENGINE_BIN';

/** The name cargo gives the bridge. */
const BINARY_NAME = 'mtg-engine';

/** Where cargo puts it, in the order they are considered. */
const PROFILES = ['debug', 'release'] as const;

/** A file that marks the repository root. */
const ROOT_MARKER = 'pnpm-workspace.yaml';

/**
 * The repository root, found by walking up from `from`.
 *
 * @throws if there is no repository above `from`
 */
export function repoRoot(from: string = import.meta.dirname): string {
  for (let directory = from; ; directory = dirname(directory)) {
    if (existsSync(join(directory, ROOT_MARKER))) return directory;
    if (dirname(directory) === directory) {
      throw new Error(`no ${ROOT_MARKER} above ${from}: this is not an mtg-lab checkout`);
    }
  }
}

/**
 * The `mtg-engine` binary to spawn.
 *
 * `MTG_ENGINE_BIN` wins when it is set, and is an error when it points at
 * nothing — an override that silently falls back is how you end up testing the
 * wrong build. Otherwise the **most recently built** of `target/debug` and
 * `target/release` is taken, so switching profiles needs no ceremony.
 *
 * @throws if nothing has been built and nothing is pointed at
 */
export function resolveEngineBinary(root: string = repoRoot()): string {
  const override = process.env[ENGINE_BINARY_ENV];
  if (override !== undefined && override !== '') {
    if (!existsSync(override)) {
      throw new Error(`${ENGINE_BINARY_ENV} is set to ${override}, which does not exist`);
    }
    return override;
  }

  const built = PROFILES.map((profile) => join(root, 'target', profile, BINARY_NAME))
    .filter((path) => existsSync(path))
    .sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
  const newest = built[0];
  if (newest === undefined) {
    throw new Error(
      `no ${BINARY_NAME} in ${join(root, 'target')}: run \`mise exec -- cargo build\`, ` +
        `or point ${ENGINE_BINARY_ENV} at one`,
    );
  }
  return newest;
}
