// The workspace packages resolve to `dist/` for consumers and to `src/` for
// TypeScript, which leaves vitest needing a build the test gate does not run.
// Point it at the sources instead, so the tests exercise the working tree rather
// than whatever was last built — the same reason `packages/pilots` has this file.
//
// `@mtg-lab/cards`' subpaths are aliased one by one rather than by the
// bare package name: an alias matches a specifier or a specifier plus a slash,
// so aliasing the package would send `@mtg-lab/cards/support` to
// `<index.ts>/support`.
import { join } from 'node:path';

import { defineConfig } from 'vitest/config';

/** Where the sibling packages live. */
const packages = join(import.meta.dirname, '..');

export default defineConfig({
  resolve: {
    alias: {
      '@mtg-lab/cards/clef': join(packages, 'cards/src/tags/clef.ts'),
      '@mtg-lab/cards/support': join(packages, 'cards/src/compile/cache.ts'),
      '@mtg-lab/cards/decks': join(packages, 'cards/src/compile/decks.ts'),
      '@mtg-lab/cards/starters': join(packages, 'cards/src/cli/starters.ts'),
      '@mtg-lab/engine-client': join(packages, 'engine-client/src/index.ts'),
      '@mtg-lab/pilots': join(packages, 'pilots/src/index.ts'),
    },
  },
});
