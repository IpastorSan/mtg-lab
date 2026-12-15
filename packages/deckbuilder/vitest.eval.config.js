// The retrieval eval: real pool, real Clef calls, so never part of `pnpm test`.
// Same aliases as the unit tests, a different set of files.
import { defineConfig, mergeConfig } from 'vitest/config';

import base from './vitest.config.js';

export default mergeConfig(base, defineConfig({ test: { include: ['eval/**/*.eval.ts'] } }));
