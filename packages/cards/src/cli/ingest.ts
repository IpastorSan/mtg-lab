/**
 * `cards ingest <dir>` — the agent route's way back in.
 *
 * Reads the `card.json` a subagent wrote next to each bundle that
 * `cards compile --agent-bundles <dir>` exported, and holds it to the API
 * route's own checks and tests (`compile/ingest.ts` says which, and in what
 * order). One line per card, and exit 1 while any card is rejected or
 * `needs-review`, so a coordinating agent can loop on the exit code.
 */

import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { EngineClient, repoRoot, schemaBundle } from '@mtg-lab/engine-client';

import { COMPILED_DIR } from '../compile/cache.js';
import { failed, ingestDir, type IngestedCard } from '../compile/ingest.js';
import { BridgeRunner, FIXTURE_DIR, TOKEN_DIR, jsonFilesIn } from '../compile/tests/bridge.js';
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
        openRunner: async () => {
          await engine.loadCards({
            paths: [
              ...jsonFilesIn(join(root, COMPILED_DIR)),
              ...jsonFilesIn(FIXTURE_DIR),
              ...jsonFilesIn(TOKEN_DIR),
            ],
          });
          return BridgeRunner.attach(engine);
        },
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

/** One row per card: its status, then the first reason it is not done. */
function render(results: readonly IngestedCard[]): string {
  const width = Math.max(...results.map((result) => result.dir.length));
  const statusWidth = Math.max(...results.map((result) => result.status.length));
  return results
    .map((result) => {
      const detail = detailOf(result);
      return `  ${result.dir.padEnd(width)}  ${result.status.padEnd(statusWidth)}  ${detail}`;
    })
    .join('\n');
}

function detailOf(result: IngestedCard): string {
  if (result.status === 'rejected') {
    const first = result.violations[0];
    const more = result.violations.length > 1 ? ` (+${String(result.violations.length - 1)})` : '';
    return first === undefined ? '' : `${first.path} ${first.message}${more}`.trim();
  }
  const scenarios = result.review?.scenarios ?? [];
  const passed = scenarios.filter((scenario) => scenario.passed).length;
  const generatorWrong = (result.review?.failures ?? []).filter(
    (failure) => failure.kind === 'test-wrong',
  ).length;
  return (
    `${String(passed)}/${String(scenarios.length)} scenarios` +
    (generatorWrong === 0
      ? ''
      : ` (${String(generatorWrong)} the generator wrote wrong, not written)`)
  );
}
