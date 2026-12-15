import type { DatabaseSync } from 'node:sqlite';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { migrate, openPoolDb, readMeta, SCHEMA_VERSION, writeMeta } from './schema.js';

let db: DatabaseSync;

beforeEach(() => {
  db = openPoolDb(':memory:');
  migrate(db);
});

afterEach(() => {
  db.close();
});

function insertCard(oracleId: string, name: string, oracleText: string, keywords: string): void {
  db.prepare(
    `INSERT INTO cards (oracle_id, name, type_line, oracle_text, keywords, scryfall_id)
     VALUES (?, ?, 'Instant', ?, ?, 'scry-1')`,
  ).run(oracleId, name, oracleText, keywords);
}

function matches(query: string): string[] {
  return db
    .prepare('SELECT name FROM cards_fts WHERE cards_fts MATCH ? ORDER BY rank')
    .all(query)
    .map((row) => String(row['name']));
}

describe('migrate', () => {
  it('creates every table the pipeline writes', () => {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((row) => String(row['name']));

    expect(tables).toEqual(
      expect.arrayContaining([
        'cards',
        'printings',
        'abilities',
        'owned',
        'card_tags',
        'card_embed_meta',
        'meta',
        'cards_fts',
      ]),
    );
  });

  it('records the schema version', () => {
    expect(readMeta(db, 'schema_version')).toBe(String(SCHEMA_VERSION));
  });

  it('runs again on an existing database without complaining', () => {
    writeMeta(db, 'built_at', 'yesterday');
    migrate(db);
    expect(readMeta(db, 'built_at')).toBe('yesterday');
  });

  it('gives a card_tags written before confidence existed the column', () => {
    db.exec('DROP TABLE card_tags');
    db.exec(`CREATE TABLE card_tags (
      oracle_id TEXT NOT NULL, tag TEXT NOT NULL, source TEXT NOT NULL,
      PRIMARY KEY (oracle_id, tag, source)) STRICT`);
    migrate(db);
    const columns = db
      .prepare('SELECT name FROM pragma_table_info(?)')
      .all('card_tags')
      .map((row) => row['name']);
    expect(columns).toContain('confidence');
  });

  it('refuses a database written by another schema version', () => {
    writeMeta(db, 'schema_version', '0');

    // Every statement is IF NOT EXISTS, so migrating would silently keep the
    // old shape; say so instead of reading columns that may not be there.
    expect(() => {
      migrate(db);
    }).toThrow(/schema 0/);
  });

  it('cascades printings and abilities away with their card', () => {
    insertCard('oracle-1', 'Shock', 'Shock deals 2 damage to any target.', '[]');
    db.prepare(
      "INSERT INTO printings (grp_id, oracle_id, set_code) VALUES (1, 'oracle-1', 'M19')",
    ).run();
    db.prepare('INSERT INTO abilities (grp_id, ordinal, mtga_ability_id) VALUES (1, 0, 42)').run();

    db.prepare("DELETE FROM cards WHERE oracle_id = 'oracle-1'").run();

    expect(db.prepare('SELECT COUNT(*) AS n FROM printings').get()?.['n']).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM abilities').get()?.['n']).toBe(0);
  });
});

describe('cards_fts', () => {
  it('finds a card by a phrase from its oracle text', () => {
    insertCard('oracle-1', 'Murder', 'Destroy target creature.', '[]');
    insertCard('oracle-2', 'Shock', 'Shock deals 2 damage to any target.', '[]');

    expect(matches('destroy target creature')).toEqual(['Murder']);
  });

  it('indexes the keyword list', () => {
    insertCard(
      'oracle-1',
      'Lyra Dawnbringer',
      'Flying, first strike, lifelink',
      '["Flying","Lifelink"]',
    );

    expect(matches('lifelink')).toEqual(['Lyra Dawnbringer']);
  });

  it('follows the card through an update and a delete', () => {
    insertCard('oracle-1', 'Murder', 'Destroy target creature.', '[]');

    db.prepare(
      "UPDATE cards SET oracle_text = 'Counter target spell.' WHERE oracle_id = 'oracle-1'",
    ).run();
    expect(matches('destroy target creature')).toEqual([]);
    expect(matches('counter target spell')).toEqual(['Murder']);

    db.prepare("DELETE FROM cards WHERE oracle_id = 'oracle-1'").run();
    expect(matches('counter target spell')).toEqual([]);
  });
});
