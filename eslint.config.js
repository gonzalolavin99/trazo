// @ts-check
import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import tseslint from 'typescript-eslint';

/** Sources of nondeterminism that must be injected into the engine (CONTRIBUTING.md). */
const impureGlobals = [
  { object: 'Date', property: 'now', message: 'crdt must be deterministic: inject a clock.' },
  { object: 'Math', property: 'random', message: 'crdt must be deterministic: inject an RNG.' },
  {
    object: 'crypto',
    property: 'getRandomValues',
    message: 'crdt must be deterministic: inject an RNG.',
  },
  {
    object: 'crypto',
    property: 'randomUUID',
    message: 'crdt must be deterministic: inject an RNG.',
  },
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/*.d.ts',
      '**/.stryker-tmp/**',
      '**/reports/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      globals: { ...globals.node },
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
      eqeqeq: ['error', 'always'],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', ignoreRestSiblings: true },
      ],
    },
  },
  {
    files: ['apps/web/src/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    files: ['**/*.js', '**/*.mjs'],
    ...tseslint.configs.disableTypeChecked,
  },
  {
    files: ['apps/web/public/sw.js'],
    languageOptions: { globals: { ...globals.serviceworker } },
  },
  {
    // packages/crdt is pure: no IO, no dependencies, no ambient nondeterminism.
    files: ['packages/crdt/src/**/*.ts'],
    ignores: ['packages/crdt/src/**/*.test.ts', 'packages/crdt/src/testing.ts'],
    rules: {
      'no-restricted-properties': ['error', ...impureGlobals],
      'no-restricted-globals': [
        'error',
        'process',
        'window',
        'document',
        'fetch',
        'setTimeout',
        'setInterval',
      ],
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { regex: '^(?!\\.)', message: 'crdt has zero dependencies: relative imports only.' },
          ],
        },
      ],
    },
  },
  prettier,
);
