// Pilotix lint (ledger P3-05, issues L1). Small on purpose: three rules, all WARNINGS for now — a warning never fails
// `npm run lint` or CI, so nothing has to be rewritten at once. A rule becomes an error only when its warnings are
// gone (its own ledger row). TypeScript (`npm run typecheck`) stays the main check.
//   - no-unused-vars: a name declared and never read (a leftover, or a typo hiding a bug);
//   - no-floating-promises: a promise nobody awaits or catches (its error is lost, its order is unknown);
//   - no-explicit-any: `any` switches the type checker off for that value.
// Rollback: delete this file, the `lint` script and the two devDependencies of the root package.json, and the CI step.
import tseslint from 'typescript-eslint';

export const LINT_FILES = [
  'packages/shared/src/**/*.ts',
  'packages/core/src/**/*.ts',
  'apps/server/src/**/*.ts',
  'apps/web/src/**/*.{ts,tsx}',
];

export const LINT_RULES = {
  '@typescript-eslint/no-unused-vars': ['warn', { args: 'after-used', argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none', ignoreRestSiblings: true }],
  '@typescript-eslint/no-floating-promises': 'warn',
  '@typescript-eslint/no-explicit-any': 'warn',
};

// The web code carries 96 `eslint-disable-next-line react-hooks/exhaustive-deps` comments (written for another lint
// set-up). ESLint stops with an error on a comment naming a rule it does not know, so this stand-in rule — never
// switched on, it checks nothing — lets those comments stay as they are, with no extra package (AGENTS.md §3.11).
const reactHooksStandIn = { rules: { 'exhaustive-deps': { meta: { type: 'suggestion', schema: [] }, create: () => ({}) } } };

export default [
  // only the TypeScript of LINT_FILES is read (plain .js / .mjs files — scripts, extensions, built files — are not)
  { ignores: ['**/dist/**', '**/dist-artifact/**', '**/node_modules/**', 'mobile/**', 'apps/extension/**', 'apps/wa-extension/**', '**/*.js', '**/*.mjs', '**/*.cjs'] },
  {
    files: LINT_FILES,
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { '@typescript-eslint': tseslint.plugin, 'react-hooks': reactHooksStandIn },
    // old `eslint-disable` comments for rules that are not on (yet) are not reported
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: LINT_RULES,
  },
];
