/** `cards build` — (re)build the pool database from both sources. */

import { parseArgs } from 'node:util';

import { DEFAULT_DB_PATH } from '../db/schema.js';
import { buildPool } from '../pool/build.js';
import { DB_OPTION, type CliCommand } from './command.js';
import { runEmbed } from './embed.js';
import { preview } from './render.js';

export const buildCommand: CliCommand = {
  name: 'build',
  describe: `build the Standard pool into ${DEFAULT_DB_PATH} [--db <path>] [--refresh] [--embed]`,

  async run(argv) {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        ...DB_OPTION,
        refresh: { type: 'boolean', default: false },
        embed: { type: 'boolean', default: false },
      },
    });

    const result = await buildPool({
      dbPath: values.db,
      refresh: values.refresh,
      log: (message) => {
        console.log(message);
      },
    });

    if (result.unmatchedNames.length > 0) {
      console.log(preview('Pool cards with no Arena printing', result.unmatchedNames));
    }
    console.log(
      `Wrote ${result.dbPath}: ${String(result.cards)} cards, ` +
        `${String(result.printings)} printings, ${String(result.abilities)} abilities ` +
        `in ${(result.durationMs / 1000).toFixed(1)}s`,
    );

    if (values.embed) await runEmbed(result.dbPath, false);
  },
};
