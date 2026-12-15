/** `cards stats` — what the pool database currently holds. */

import { parseArgs } from 'node:util';

import { openPoolDb } from '../db/schema.js';
import { readPoolStats, type PoolStats } from '../pool/stats.js';
import { DB_OPTION, type CliCommand } from './command.js';
import { percent, preview, table } from './render.js';

function render(dbPath: string, stats: PoolStats): string {
  const lines = [
    `${dbPath}  schema ${stats.schemaVersion ?? '?'}  built ${stats.builtAt ?? 'never'}`,
    '',
    table([
      ['cards', String(stats.cards)],
      ['printings', String(stats.printings)],
      ['abilities', String(stats.abilities)],
      [
        'standard legal',
        `${String(stats.legalStandard)} (${percent(stats.legalStandard, stats.cards)})`,
      ],
      ['universes beyond', String(stats.universesBeyond)],
      ['no arena printing', String(stats.unmatched.length)],
    ]),
    '',
    'Cards per set',
    table(stats.sets.map((set) => [set.setCode, String(set.cards)] as const)),
  ];

  if (stats.owned.printings > 0) {
    lines.push(
      '',
      `Collection  ${stats.owned.file ?? '?'}  imported ${stats.owned.importedAt ?? '?'}`,
      table([
        ['printings owned', String(stats.owned.printings)],
        ['copies', String(stats.owned.copies)],
        [
          'copies in the pool',
          `${String(stats.owned.poolCopies)} (${percent(stats.owned.poolCopies, stats.owned.copies)})`,
        ],
        [
          'pool cards owned',
          `${String(stats.owned.cardsCovered)} / ${String(stats.cards)} (${percent(stats.owned.cardsCovered, stats.cards)})`,
        ],
      ]),
    );
  }

  if (stats.unmatched.length > 0) {
    lines.push('', preview('No Arena printing', stats.unmatched));
  }

  return lines.join('\n');
}

export const statsCommand: CliCommand = {
  name: 'stats',
  describe: 'what the pool database holds [--db <path>] [--json]',

  run(argv) {
    const { values } = parseArgs({
      args: [...argv],
      options: { ...DB_OPTION, json: { type: 'boolean', default: false } },
    });

    const db = openPoolDb(values.db, { create: false });
    try {
      const stats = readPoolStats(db);
      console.log(
        values.json
          ? JSON.stringify({ dbPath: values.db, ...stats }, null, 2)
          : render(values.db, stats),
      );
    } finally {
      db.close();
    }
  },
};
