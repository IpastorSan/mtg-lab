// Unit tests for the app's pure modules — the replay timeline today. Only
// `src/**/*.test.ts`: `e2e/*.spec.ts` are Playwright's, and vitest's default
// pattern would pick them up and fail them.
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['src/**/*.test.ts'] },
});
