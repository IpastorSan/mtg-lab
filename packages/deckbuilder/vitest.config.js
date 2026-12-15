// Point vitest at the sibling packages' sources rather than their `dist/`, for
// the reason `packages/arena/vitest.config.js` gives. The bare `@mtg-lab/cards`
// is matched exactly, so its subpaths still reach their own aliases.
import { join } from 'node:path';

import { defineConfig } from 'vitest/config';

/** Where the sibling packages live. */
const packages = join(import.meta.dirname, '..');

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@mtg-lab\/cards$/, replacement: join(packages, 'cards/src/index.ts') },
      { find: '@mtg-lab/cards/options', replacement: join(packages, 'cards/src/pool/options.ts') },
      { find: '@mtg-lab/cards/clef', replacement: join(packages, 'cards/src/tags/clef.ts') },
      { find: '@mtg-lab/cards/tags', replacement: join(packages, 'cards/src/tags/tagger.ts') },
      { find: '@mtg-lab/cards/support', replacement: join(packages, 'cards/src/compile/cache.ts') },
      { find: '@mtg-lab/cards/search', replacement: join(packages, 'cards/src/search/index.ts') },
      { find: '@mtg-lab/cards/decks', replacement: join(packages, 'cards/src/compile/decks.ts') },
      { find: '@mtg-lab/cards/starters', replacement: join(packages, 'cards/src/cli/starters.ts') },
      { find: '@mtg-lab/engine-client', replacement: join(packages, 'engine-client/src/index.ts') },
      { find: '@mtg-lab/arena', replacement: join(packages, 'arena/src/index.ts') },
      { find: '@mtg-lab/pilots', replacement: join(packages, 'pilots/src/index.ts') },
    ],
  },
});
