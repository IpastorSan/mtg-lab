/** The contract every `cards` subcommand module satisfies. */

import { DEFAULT_DB_PATH } from '../db/schema.js';

export interface CliCommand {
  /** The word after `cards`. */
  readonly name: string;
  /** One line, printed by `cards help`. */
  readonly describe: string;
  /** Everything after the subcommand name. Throw to fail the command. */
  run(argv: readonly string[]): void | Promise<void>;
}

/**
 * `--db`, spread into each subcommand's `parseArgs` options. Every command that
 * touches the pool takes it, and they must agree on the default.
 */
export const DB_OPTION = { db: { type: 'string', default: DEFAULT_DB_PATH } } as const;

/**
 * A failure with an exit code of its own, for a command whose callers tell
 * failures apart — `import-collection`'s 14 is the exporter's anchor mismatch.
 * Throw it once the output is printed; the dispatcher exits with `code` and
 * prints nothing more.
 */
export class CliExit extends Error {
  constructor(
    readonly code: number,
    message: string,
  ) {
    super(message);
  }
}
