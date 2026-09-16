/**
 * Where `mtg-engine` is.
 *
 * One answer for the client, the type generator and the tests, because "which
 * binary did that come from?" is a question worth never having to ask: an
 * `MTG_ENGINE_BIN` that points somewhere stale looks exactly like a protocol
 * change, and so does a `target/debug` build from last week.
 */
import { execFileSync } from 'node:child_process';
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

/**
 * Build the engine, so that whoever spawns it next spawns this working tree.
 *
 * Every suite that talks to a real bridge calls this first, and that is the
 * whole point: a green integration run must not be able to mean "passed against
 * last week's binary". It lives here rather than in a test file because there is
 * now more than one such suite, and two copies of the mise-then-cargo fallback
 * would be two things to keep in step.
 *
 * Skipped when `MTG_ENGINE_BIN` says which binary to use — that is the contract
 * of the override, and building something else would defeat it.
 *
 * @throws if neither `mise` nor `cargo` is reachable, or the build fails
 */
export function buildEngineBinary(root: string = repoRoot()): void {
  if ((process.env[ENGINE_BINARY_ENV] ?? '') !== '') return;
  const attempts = [
    { command: 'mise', args: ['exec', '--', 'cargo', 'build', '--bin', BINARY_NAME] },
    { command: 'cargo', args: ['build', '--bin', BINARY_NAME] },
  ];
  for (const { command, args } of attempts) {
    try {
      execFileSync(command, args, { cwd: root, stdio: 'pipe' });
      return;
    } catch (error) {
      if (isMissing(error)) continue;
      throw new Error(`\`${command} ${args.join(' ')}\` failed:\n${outputOf(error)}`, {
        cause: error,
      });
    }
  }
  throw new Error(
    `neither mise nor cargo is on PATH: build ${BINARY_NAME}, or set ${ENGINE_BINARY_ENV}`,
  );
}

/** Whether a spawn failed because the command is not installed. */
function isMissing(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'ENOENT';
}

/** Whatever a failed build said, on both streams. */
function outputOf(error: unknown): string {
  const failure = error as { stderr?: unknown; stdout?: unknown } | null;
  return [failure?.stdout, failure?.stderr]
    .map((stream) => (Buffer.isBuffer(stream) ? stream.toString('utf8') : ''))
    .join('')
    .trim();
}
