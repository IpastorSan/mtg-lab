#!/usr/bin/env node
/**
 * The `cards` CLI — a dispatcher and nothing else.
 *
 * One module per subcommand under `src/cli/`, each exporting a `CliCommand`,
 * all imported by name here: later issues (`import-collection`, `search`,
 * `compile`…) add one file and one line, and no dynamic glob has to be kept
 * working through the build.
 */

import { buildCommand } from './build.js';
import { compileCommand } from './compile.js';
import { coverageCommand } from './coverage.js';
import { embedCommand } from './embed.js';
import { evalCommand } from './eval.js';
import { gapsCommand } from './gaps.js';
import { importCollectionCommand } from './import-collection.js';
import { ingestCommand } from './ingest.js';
import { searchCommand } from './search.js';
import { statsCommand } from './stats.js';
import { tagCommand } from './tag.js';
import { testCommand } from './tests.js';
import type { CliCommand } from './command.js';
import { CliExit } from './command.js';

const COMMANDS: readonly CliCommand[] = [
  buildCommand,
  statsCommand,
  importCollectionCommand,
  embedCommand,
  searchCommand,
  tagCommand,
  compileCommand,
  testCommand,
  coverageCommand,
  gapsCommand,
  evalCommand,
  ingestCommand,
];

function usage(): string {
  const width = Math.max(...COMMANDS.map((command) => command.name.length));
  const lines = COMMANDS.map((command) => `  ${command.name.padEnd(width)}  ${command.describe}`);
  return ['Usage: cards <command> [options]', '', ...lines].join('\n');
}

async function main(argv: readonly string[]): Promise<number> {
  const [name, ...rest] = argv;
  if (name === undefined || name === 'help' || name === '--help' || name === '-h') {
    console.log(usage());
    return 0;
  }

  const command = COMMANDS.find((candidate) => candidate.name === name);
  if (command === undefined) {
    console.error(`cards: unknown command '${name}'\n\n${usage()}`);
    return 1;
  }

  try {
    await command.run(rest);
    return 0;
  } catch (error) {
    if (error instanceof CliExit) return error.code;
    console.error(`cards ${name}: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

process.exitCode = await main(process.argv.slice(2));
