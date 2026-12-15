/** `cards tag` — role, speed and archetype tags for the pool, from Clef. */

import { parseArgs } from 'node:util';

import { migrate, openPoolDb } from '../db/schema.js';
import { clefFromEnv } from '../tags/clef.js';
import { labelledPredictions, scoreRoles, type RoleScore } from '../tags/labels.js';
import { DEFAULT_TAG_CACHE_DIR, tagPool, type TagPoolResult } from '../tags/tagger.js';
import { DB_OPTION, type CliCommand } from './command.js';

/** The run in two lines, then one line per tag. */
export function renderTagResult(result: TagPoolResult): string {
  const { inputTokens } = result.usage;
  return [
    `Tagged ${String(result.cards)} cards in ${(result.durationMs / 1000).toFixed(1)}s: ` +
      `${String(result.asked)} asked, ${String(result.cached)} from the cache`,
    `Cost: $${result.costUsd.toFixed(4)} for ${String(inputTokens)} input tokens ` +
      `(logged to ${DEFAULT_TAG_CACHE_DIR}/cost.log)`,
    '',
    ...Object.entries(result.tagCounts).map(
      ([tag, count]) => `  ${tag.padEnd(22)} ${String(count).padStart(5)}`,
    ),
  ].join('\n');
}

const percent = (value: number | null) =>
  value === null ? '   —' : `${(value * 100).toFixed(0).padStart(3)}%`;

/** A Markdown table of precision and recall per role, false positives named. */
export function renderScores(scores: readonly RoleScore[]): string {
  return [
    '| role | precision | recall | tagged | labelled | false positives |',
    '| --- | ---: | ---: | ---: | ---: | --- |',
    ...scores.map(
      (score) =>
        `| ${score.role} | ${percent(score.precision)} | ${percent(score.recall)} | ` +
        `${String(score.predicted)} | ${String(score.labelled)} | ${score.falsePositives.join(', ')} |`,
    ),
  ].join('\n');
}

export const tagCommand: CliCommand = {
  name: 'tag',
  describe:
    'tag pool cards with roles, speed and archetype via Clef [--limit N] [--force] [--eval] ' +
    '[--db <path>]',

  async run(argv) {
    const { values } = parseArgs({
      args: [...argv],
      options: {
        ...DB_OPTION,
        limit: { type: 'string' },
        force: { type: 'boolean', default: false },
        eval: { type: 'boolean', default: false },
      },
    });
    const limit = values.limit === undefined ? undefined : Number(values.limit);
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) {
      throw new Error(`--limit takes a positive whole number, not '${String(values.limit)}'`);
    }

    const db = openPoolDb(values.db, { create: false });
    migrate(db);
    try {
      if (!values.eval) {
        const result = await tagPool(db, {
          classifier: () => clefFromEnv(),
          force: values.force,
          ...(limit === undefined ? {} : { limit }),
          log: (message) => {
            console.log(message);
          },
        });
        console.log(renderTagResult(result));
        console.log('');
      }
      console.log(renderScores(scoreRoles(labelledPredictions(db))));
    } finally {
      db.close();
    }
  },
};
