// Root flat config. Every package re-exports this file, so there is one rule set
// for the whole workspace and `eslint .` from the root lints all of it.
import js from '@eslint/js';
import nextConfigs from 'eslint-config-next/core-web-vitals';
import tseslint from 'typescript-eslint';

/**
 * The rules of the hooks, and Next's own, for `apps/web` only.
 *
 * `eslint-config-next` is taken apart rather than spread in, for two reasons.
 * Its parser — Babel for everything, then typescript-eslint again for
 * `.ts`/`.tsx` — would drop the `projectService` the type-checked rules below
 * need, and the parser is already right for the whole workspace. And three of
 * the five plugins it carries (react, jsx-a11y, import) declare ESLint 9 at the
 * latest and throw on 10, so only the two that support it are registered:
 * `react-hooks`, which is the half of the React rules that catches real bugs,
 * and `@next/next`, which is the only thing here that knows about Next at all.
 */
const WEB_PLUGINS = ['react-hooks', '@next/next'];

function nextRulesFor(...names) {
  const chosen = names.map((name) => {
    const config = nextConfigs.find((candidate) => candidate.name === name);
    if (config === undefined) throw new Error(`eslint-config-next has no ${name} config`);
    return config;
  });

  const plugins = Object.assign({}, ...chosen.map((config) => config.plugins ?? {}));
  const rules = Object.assign({}, ...chosen.map((config) => config.rules ?? {}));
  const kept = (name) => WEB_PLUGINS.some((plugin) => name.startsWith(`${plugin}/`));

  return {
    name: 'mtg-lab/web',
    files: ['apps/web/**/*.{ts,tsx}'],
    plugins: Object.fromEntries(WEB_PLUGINS.map((plugin) => [plugin, plugins[plugin]])),
    // The app is not at the root of the repo, and `@next/next` looks for the
    // router directory relative to it.
    settings: { next: { rootDir: 'apps/web' } },
    rules: Object.fromEntries(Object.entries(rules).filter(([name]) => kept(name))),
  };
}

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.next/**',
      // Written by `next typegen`, and not to our rules.
      'apps/web/next-env.d.ts',
      'target/**',
      'data/**',
      'docs/**',
      // Generated from the engine's JSON Schema; `tsc` is the gate that matters
      // for it, and a lint rule it broke could only be fixed in the generator.
      // Matched from anywhere because ESLint 10 resolves a config's patterns
      // against that config's own directory, and every package re-exports this.
      '**/src/generated/**',
      // `design/` holds one-off asset-generation scripts that run against a scratch
      // node_modules outside the repo, so they are in no tsconfig and type-aware
      // linting cannot resolve them.
      'design/**',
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
  nextRulesFor('next', 'next/core-web-vitals'),
  {
    // Config files, which no tsconfig includes and no type information covers.
    files: ['**/*.js', '**/*.mjs', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
    languageOptions: { parserOptions: { projectService: false, project: false } },
  },
);
