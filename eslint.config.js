// Root flat config. Every package re-exports this file, so there is one rule set
// for the whole workspace and `eslint .` from the root lints all of it.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      'target/**',
      'data/**',
      'docs/**',
      // Generated from the engine's JSON Schema; `tsc` is the gate that matters
      // for it, and a lint rule it broke could only be fixed in the generator.
      // Matched from anywhere because ESLint 10 resolves a config's patterns
      // against that config's own directory, and every package re-exports this.
      '**/src/generated/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  },
  {
    files: ['**/*.js'],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
