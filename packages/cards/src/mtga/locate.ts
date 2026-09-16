/**
 * Find the MTGA install and the card database it ships.
 *
 * MTGA bundles a full SQLite card DB under
 * `<root>/MTGA_Data/Downloads/Raw/Raw_CardDatabase_*.mtga`, so the whole Arena
 * card pool is readable offline. The install is frequently on a secondary Steam
 * library rather than the default one, hence the `libraryfolders.vdf` walk.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

/** The MTGA install could not be located; `pathsTried` says where we looked. */
export class MtgaNotFoundError extends Error {
  readonly pathsTried: readonly string[];

  constructor(message: string, pathsTried: readonly string[]) {
    const tried = pathsTried.map((path) => `  ${path}`).join('\n');
    super(`${message}\nPaths tried:\n${tried}`);
    this.name = 'MtgaNotFoundError';
    this.pathsTried = [...pathsTried];
  }
}

const RAW_DIR = join('MTGA_Data', 'Downloads', 'Raw');
const CARD_DB_PREFIX = 'Raw_CardDatabase_';
const CARD_DB_SUFFIX = '.mtga';

/** `"path"  "/run/media/.../SteamLibrary"` entries in `libraryfolders.vdf`. */
const VDF_PATH = /"path"\s+"([^"]+)"/g;

function expandUser(path: string): string {
  if (path === '~') return homedir();
  if (path.startsWith('~/')) return join(homedir(), path.slice(2));
  return path;
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function steamLibraryRoots(): string[] {
  const vdf = join(homedir(), '.steam', 'steam', 'steamapps', 'libraryfolders.vdf');
  let text: string;
  try {
    text = readFileSync(vdf, 'utf8');
  } catch {
    return [];
  }
  return [...text.matchAll(VDF_PATH)].map((match) =>
    join(match[1] ?? '', 'steamapps', 'common', 'MTGA'),
  );
}

/** Every place an MTGA install may live, in the order they are checked. */
export function mtgaRootCandidates(): string[] {
  const env = process.env['MTGA_ROOT'];
  return [
    ...(env ? [expandUser(env)] : []),
    ...steamLibraryRoots(),
    join(homedir(), '.steam', 'steam', 'steamapps', 'common', 'MTGA'),
  ];
}

/**
 * The first candidate root that actually holds the raw download directory.
 *
 * @throws {MtgaNotFoundError} when no candidate does.
 */
export function findMtgaRoot(): string {
  const candidates = mtgaRootCandidates();
  const root = candidates.find((candidate) => isDirectory(join(candidate, RAW_DIR)));
  if (root === undefined) {
    throw new MtgaNotFoundError('No MTGA install found', candidates);
  }
  return root;
}

/**
 * The newest `Raw_CardDatabase_*.mtga` under `root` — the client can leave an
 * older one staged next to the one it is actually using.
 *
 * @throws {MtgaNotFoundError} when the raw directory holds no card database.
 */
export function findCardDb(root: string): string {
  const raw = join(root, RAW_DIR);
  let entries: string[];
  try {
    entries = readdirSync(raw);
  } catch {
    throw new MtgaNotFoundError('No card database found', [raw]);
  }

  let newest: { path: string; mtimeMs: number } | undefined;
  for (const entry of entries) {
    if (!entry.startsWith(CARD_DB_PREFIX) || !entry.endsWith(CARD_DB_SUFFIX)) continue;
    const path = join(raw, entry);
    const { mtimeMs } = statSync(path);
    if (newest === undefined || mtimeMs > newest.mtimeMs) newest = { path, mtimeMs };
  }

  if (newest === undefined) {
    throw new MtgaNotFoundError('No card database found', [raw]);
  }
  return newest.path;
}

/** Locate the card database of the installed client in one step. */
export function findMtgaCardDb(): string {
  return findCardDb(findMtgaRoot());
}
