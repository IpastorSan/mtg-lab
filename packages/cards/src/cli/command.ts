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
