/**
 * `cards import-collection` end to end on a database file: the import stands
 * whatever the anchors say, and a mismatch fails with the exporter's code.
 */

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { migrate, openPoolDb } from '../db/schema.js';
import { CliExit } from './command.js';
import { importCollectionCommand } from './import-collection.js';

let dir: string;
let dbPath: string;
let file: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'mtg-lab-import-'));
  dbPath = join(dir, 'cards.sqlite');
  const db = openPoolDb(dbPath);
  migrate(db);
  db.close();
  file = join(dir, 'collection.json');
  writeFileSync(
    file,
    JSON.stringify({ meta: {}, cards: [{ grp_id: 68499, name: 'Dream Eater', count: 1 }] }),
  );
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

async function run(...anchors: string[]): Promise<void> {
  await importCollectionCommand.run([
    file,
    '--db',
    dbPath,
    ...anchors.flatMap((anchor) => ['--anchor', anchor]),
  ]);
}

describe('import-collection', () => {
  it('passes when the anchors match', async () => {
    await expect(run('Dream Eater:1')).resolves.toBeUndefined();
  });

  it('exits 14 on a mismatch, after importing', async () => {
    const failure = run('Dream Eater:2');
    await expect(failure).rejects.toBeInstanceOf(CliExit);
    await expect(failure).rejects.toMatchObject({ code: 14 });
    const db = openPoolDb(dbPath, { create: false });
    expect(db.prepare('SELECT count FROM owned').all()).toEqual([{ count: 1 }]);
    db.close();
  });
});
