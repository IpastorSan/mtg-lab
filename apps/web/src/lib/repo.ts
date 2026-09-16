import 'server-only';

/**
 * Finding the repository's data files from wherever the app was started.
 *
 * `next dev` runs with the working directory at `apps/web`, a script run from
 * the repo root has it two levels up, and a build server may have it somewhere
 * else again — so walk up looking for the file rather than hard-coding a depth.
 */

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The nearest existing `<ancestor>/<relativePath>`, searching upwards from the
 * working directory. Throws with the path it was looking for, because the fix is
 * always to build or restore that file.
 */
export function repoFile(relativePath: string): string {
  let directory = process.cwd();
  for (;;) {
    // The bundler traces filesystem reads so it can ship what a build touched.
    // It cannot follow this one, and would answer by tracing the entire repo
    // into the output; these files are read at request time from a checkout
    // that is already there, so tell it not to try.
    const candidate = join(/* turbopackIgnore: true */ directory, relativePath);
    if (existsSync(candidate)) return candidate;
    const parent = resolve(directory, '..');
    if (parent === directory) {
      throw new Error(`no ${relativePath} in any directory above ${process.cwd()}`);
    }
    directory = parent;
  }
}
