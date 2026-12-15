// `@mtg-lab/engine-client` resolves to `dist/` for consumers and to `src/` for
// TypeScript, which leaves vitest needing a build that the test gate does not
// run. Point it at the sources instead: the tests then exercise the working
// tree rather than whatever was last built, which is what they are for.
import { join } from 'node:path';

import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@mtg-lab/cards/clef': join(import.meta.dirname, '../cards/src/tags/clef.ts'),
      '@mtg-lab/engine-client': join(import.meta.dirname, '../engine-client/src/index.ts'),
    },
  },
});
