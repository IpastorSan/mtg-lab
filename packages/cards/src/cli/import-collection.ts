/** `cards import-collection` — load the exporter's collection file into the pool. */

import { resolve } from 'node:path';
import { parseArgs } from 'node:util';

import {
  checkAnchors,
  EXIT_ANCHOR_MISMATCH,
  parseAnchor,
  type AnchorResult,
} from '../collection/anchors.js';
import {
  type CollectionEntry,
  readCollectionFile,
  writeCollection,
  type ImportResult,
} from '../collection/import.js';
import { migrate, openPoolDb } from '../db/schema.js';
import { CliExit, DB_OPTION, type CliCommand } from './command.js';
import { preview, table } from './render.js';

function render(
  file: string,
  entries: readonly CollectionEntry[],
  result: ImportResult,
  anchors: readonly AnchorResult[],
): string {
  const names = new Map(entries.map((entry) => [entry.grpId, entry.name]));
  const unknown = result.unknownGrpIds.map((grpId) =>
    [String(grpId), names.get(grpId)].filter(Boolean).join('  '),
  );
  const lines = [
    `Imported ${file}`,
    table([
      ['rows', String(result.rows)],
      ['copies', String(result.totalCopies)],
      ['not in the pool', String(result.unknownGrpIds.length)],
    ]),
  ];
  if (result.unknownGrpIds.length > 0) {
    lines.push('', preview('grp_ids not in the pool', unknown));
  }
  if (anchors.length > 0) {
    const ok = anchors.filter((anchor) => anchor.status === 'ok').length;
    lines.push(
      '',
      `Anchors ${String(ok)}/${String(anchors.length)}`,
      ...anchors.map(
        (anchor) =>
          `  ${anchor.status === 'ok' ? 'ok ' : 'BAD'}  ${anchor.name}: expected ` +
          `${String(anchor.expected)}, found ${String(anchor.found)} (${anchor.source})`,
      ),
    );
  }
  return lines.join('\n');
}

export const importCollectionCommand: CliCommand = {
  name: 'import-collection',
  describe: 'load an exporter collection file <file> [--anchor "Name:count"]… [--db] [--json]',

  run(argv) {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        ...DB_OPTION,
        anchor: { type: 'string', multiple: true, default: [] },
        json: { type: 'boolean', default: false },
      },
    });
    const [file, ...extra] = positionals;
    if (file === undefined || extra.length > 0) {
      throw new Error('expected exactly one collection file');
    }
    // Parse everything before touching the database, so a typo writes nothing.
    const wanted = values.anchor.map(parseAnchor);
    const entries = readCollectionFile(file);

    const db = openPoolDb(values.db, { create: false });
    let anchors: AnchorResult[];
    let result: ImportResult;
    try {
      migrate(db);
      result = writeCollection(db, entries, file);
      anchors = checkAnchors(db, wanted, entries);
    } finally {
      db.close();
    }

    console.log(
      values.json
        ? JSON.stringify({ file: resolve(file), ...result, anchors }, null, 2)
        : render(file, entries, result, anchors),
    );
    // The import stands either way — the anchors judge the file, not the write.
    if (anchors.some((anchor) => anchor.status === 'bad')) {
      throw new CliExit(EXIT_ANCHOR_MISMATCH, 'anchor counts do not match');
    }
  },
};
