/** `cards embed` — bring the pool's vectors up to date with its cards. */

import { parseArgs } from 'node:util';

import { embedPool } from '../search/build.js';
import { openVecDb } from '../search/vec.js';
import { DB_OPTION, type CliCommand } from './command.js';

/** Embed what changed in the pool at `dbPath`; `cards build --embed` ends here too. */
export async function runEmbed(dbPath: string, force: boolean): Promise<void> {
  const db = openVecDb(dbPath, { create: false });
  try {
    const result = await embedPool(db, {
      force,
      log: (message) => {
        console.log(message);
      },
    });
    console.log(
      `Embedded ${String(result.embedded)} cards with ${result.model} ` +
        `(${String(result.unchanged)} unchanged, ${String(result.removed)} removed) ` +
        `in ${(result.durationMs / 1000).toFixed(1)}s`,
    );
  } finally {
    db.close();
  }
}

export const embedCommand: CliCommand = {
  name: 'embed',
  describe: 'embed new and changed pool cards into cards_vec [--db <path>] [--force]',

  async run(argv) {
    const { values } = parseArgs({
      args: [...argv],
      options: { ...DB_OPTION, force: { type: 'boolean', default: false } },
    });
    await runEmbed(values.db, values.force);
  },
};
