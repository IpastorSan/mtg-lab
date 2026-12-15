/**
 * `cards ingest <dir>` — the agent route's way back in.
 *
 * Reads the `card.json` a subagent wrote next to each bundle that
 * `cards compile --agent-bundles <dir>` exported, and holds it to the API
 * route's own checks and tests (`compile/ingest.ts` says which, and in what
 * order). One line per card, and exit 1 while any card is rejected or
 * `needs-review`, so a coordinating agent can loop on the exit code.
 */

import { parseArgs } from 'node:util';

import { EngineClient, repoRoot, schemaBundle } from '@mtg-lab/engine-client';

import { INGEST_STATUSES, failed, ingestDir, type IngestedCard } from '../compile/ingest.js';
import { BridgeRunner } from '../compile/tests/bridge.js';
import { generatorWrong, uncommittedReason } from '../compile/tests/review.js';
import { DB_OPTION, type CliCommand } from './command.js';
import { openSource } from './compile.js';

const OPTIONS = {
  ...DB_OPTION,
  card: { type: 'string', multiple: true },
  source: { type: 'string', default: 'pool' },
} as const;

export const ingestCommand: CliCommand = {
  name: 'ingest',
  describe:
    'validate, test and commit the card.json files of an agent bundle dir <dir> [--card <slug--id8> …]',

  async run(argv) {
    const { values, positionals } = parseArgs({
      args: [...argv],
      options: OPTIONS,
      allowPositionals: true,
    });
    const [dir] = positionals;
    if (dir === undefined || positionals.length !== 1) {
      throw new Error('give the bundle directory: cards ingest <dir>');
    }

    const root = repoRoot();
    const { source, close } = openSource(values);
    // The bridge is not optional here the way it is for `compile`: a card the
    // engine never validated and never played is not ingested, it is copied.
    const engine = EngineClient.start();
    try {
      const results = await ingestDir(dir, {
        root,
        source,
        schemaVersion: schemaBundle().schemaVersion,
        validator: engine,
        openRunner: () => BridgeRunner.attachLoaded(engine, root),
        ...(values.card === undefined ? {} : { only: values.card }),
        log: (line) => console.log(line),
      });
      if (results.length === 0) throw new Error(`no card.json under ${dir}`);

      console.log(render(results));
      const open = failed(results);
      if (open.length > 0) {
        throw new Error(
          `${String(open.length)} card(s) not accepted; their bundle.md now ends with what to fix`,
        );
      }
    } finally {
      close();
      await engine.stop();
    }
  },
};

/**
 * One row per card — its status, then the first reason it is not done — and a
 * count by status, so `partial` (accepted, waiting on the engine) is never
 * read as `needs-review` (waiting on the next pass). A card with no committed
 * scenario says why on its row and is counted apart, so a `supported` that was
 * never played is never read as one that was.
 */
export function render(results: readonly IngestedCard[]): string {
  const width = Math.max(...results.map((result) => result.dir.length));
  const statusWidth = Math.max(...results.map((result) => result.status.length));
  let untested = 0;
  const rows = results.map((result) => {
    const none = result.review === null ? null : uncommittedReason(result.review);
    if (none !== null) untested += 1;
    const detail = detailOf(result, none);
    return `  ${result.dir.padEnd(width)}  ${result.status.padEnd(statusWidth)}  ${detail}`;
  });
  const counts = INGEST_STATUSES.map(
    (status) => `${String(results.filter((result) => result.status === status).length)} ${status}`,
  );
  if (untested > 0) counts.push(`${String(untested)} with no committed scenario`);
  return [...rows, '', `  ${counts.join(', ')}`].join('\n');
}

/** A row's detail; `none` is why the card has no committed scenario, if it has none. */
function detailOf(result: IngestedCard, none: string | null): string {
  if (result.status === 'rejected') {
    const first = result.violations[0];
    const more = result.violations.length > 1 ? ` (+${String(result.violations.length - 1)})` : '';
    return first === undefined ? '' : `${first.path} ${first.message}${more}`.trim();
  }
  const scenarios = result.review?.scenarios ?? [];
  const passed = scenarios.filter((scenario) => scenario.passed).length;
  const wrong = result.review === null ? 0 : generatorWrong(result.review).size;
  return (
    `${String(passed)}/${String(scenarios.length)} scenarios` +
    (wrong === 0 ? '' : ` (${String(wrong)} the generator wrote wrong, not written)`) +
    (none === null ? '' : `; none committed — ${none}`)
  );
}
