/** `cards search` — hybrid search over the pool, from the terminal. */

import { parseArgs } from 'node:util';

import { CARD_COLORS } from '../pool/options.js';
import type { Color } from '../search/filters.js';
import { searchCards, type SearchResult } from '../search/search.js';
import { openVecDb } from '../search/vec.js';
import { isRole, ROLES } from '../tags/tagger.js';
import { DB_OPTION, type CliCommand } from './command.js';

const DECK_COLORS: readonly string[] = CARD_COLORS.filter((color) => color !== 'C');

/** `WB` → `['W', 'B']`, refusing anything that is not a colour letter. */
export function parseColors(text: string): Color[] {
  const letters = [...text.toUpperCase()];
  const unknown = letters.filter((letter) => !DECK_COLORS.includes(letter));
  if (unknown.length > 0) {
    throw new Error(`--colors takes letters from WUBRG, not '${unknown.join('')}'`);
  }
  return [...new Set(letters as Color[])];
}

/** `removal-creature,sweeper` → the roles, refusing one `cards tag` never writes. */
export function parseRoles(text: string): string[] {
  const roles = text
    .split(',')
    .map((role) => role.trim())
    .filter((role) => role !== '');
  const unknown = roles.filter((role) => !isRole(role));
  if (unknown.length > 0) {
    throw new Error(`--roles knows ${ROLES.join(', ')} — not '${unknown.join(', ')}'`);
  }
  return [...new Set(roles)];
}

function parseManaValue(flag: string, text: string | undefined): number | undefined {
  if (text === undefined) return undefined;
  const value = Number(text);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${flag} takes a number, not '${text}'`);
  }
  return value;
}

/** `name · cost · type · owned × · score`, one card a line. */
export function renderResult(result: SearchResult): string {
  if (result.hits.length === 0) return 'No cards match.';
  const lines = result.hits.map(({ card, score, owned }) =>
    [
      card.name,
      card.manaCost === '' ? '—' : card.manaCost,
      card.typeLine,
      `${String(owned)}×`,
      ...(result.mode === 'filter' ? [] : [score.toFixed(4)]),
    ].join(' · '),
  );
  if (result.mode === 'text') {
    lines.push('', 'Words only: the pool has no vectors — run `cards embed`.');
  }
  return lines.join('\n');
}

export const searchCommand: CliCommand = {
  name: 'search',
  describe:
    'hybrid search over the pool: search "<text>" [--colors WB] [--min-mv n] [--max-mv n] ' +
    '[--type T]… [--roles r1,r2 [--all-roles]] [--owned] [--limit 20] [--json] [--db <path>]',

  async run(argv) {
    const { values, positionals } = parseArgs({
      args: [...argv],
      allowPositionals: true,
      options: {
        ...DB_OPTION,
        colors: { type: 'string' },
        'min-mv': { type: 'string' },
        'max-mv': { type: 'string' },
        type: { type: 'string', multiple: true },
        roles: { type: 'string' },
        'all-roles': { type: 'boolean', default: false },
        owned: { type: 'boolean', default: false },
        limit: { type: 'string', default: '20' },
        json: { type: 'boolean', default: false },
      },
    });

    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error(`--limit takes a positive whole number, not '${values.limit}'`);
    }
    const minManaValue = parseManaValue('--min-mv', values['min-mv']);
    const maxManaValue = parseManaValue('--max-mv', values['max-mv']);

    const db = openVecDb(values.db, { readOnly: true });
    try {
      const result = await searchCards(db, {
        query: positionals.join(' '),
        limit,
        filter: {
          ...(values.colors === undefined ? {} : { colors: parseColors(values.colors) }),
          ...(minManaValue === undefined ? {} : { minManaValue }),
          ...(maxManaValue === undefined ? {} : { maxManaValue }),
          ...(values.type === undefined ? {} : { types: values.type }),
          ...(values.roles === undefined
            ? {}
            : {
                roles: parseRoles(values.roles),
                rolesMatch: values['all-roles'] ? 'all' : 'any',
              }),
          ownedOnly: values.owned,
        },
      });
      console.log(values.json ? JSON.stringify(result, null, 2) : renderResult(result));
    } finally {
      db.close();
    }
  },
};
