// ESLint flat config for the JavaScript that is NOT type-checked by tsc:
// build/packaging scripts, Node test harnesses, benchmarks and src/lib .mjs
// helpers. TypeScript sources are gated by `npm run typecheck:ts7` (strict),
// so this config deliberately carries only syntax-level correctness rules —
// they catch real bugs (duplicate keys, dead branches, bad typeof) without
// re-litigating style across a 200k-line codebase.
//
// No parser plugins: ESLint 10's default parser handles the syntax these files
// use, and the private premium submodule is not required.

const rules = {
  'no-dupe-args': 'error',
  'no-dupe-class-members': 'error',
  'no-dupe-else-if': 'error',
  'no-dupe-keys': 'error',
  'no-unreachable': 'error',
  'no-fallthrough': 'error',
  'no-cond-assign': 'error',
  'no-self-assign': 'error',
  'no-self-compare': 'error',
  'no-constant-binary-expression': 'error',
  'no-obj-calls': 'error',
  'no-sparse-arrays': 'error',
  'use-isnan': 'error',
  'valid-typeof': 'error',
  'no-unsafe-negation': 'error',
  'no-unsafe-optional-chaining': 'error',
  'no-async-promise-executor': 'error',
  'no-compare-neg-zero': 'error',
};

export default [
  {
    linterOptions: { reportUnusedDisableDirectives: 'off' },
  },
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'dist-electron/**',
      'graft/**',
      'release/**',
      'premium/**',
      'natively-api/**',
      'ml/**',
      'assets/**',
      'benchmarks/**/fixtures/**',
    ],
  },
  {
    files: ['**/*.mjs'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules,
  },
  {
    files: ['**/*.cjs', 'scripts/**/*.js', 'tests/**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'commonjs' },
    rules,
  },
  {
    files: ['electron/**/*.js', 'src/**/*.js'],
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules,
  },
];
