import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'crdt', include: ['packages/crdt/src/**/*.test.ts'] } },
      { test: { name: 'protocol', include: ['packages/protocol/src/**/*.test.ts'] } },
      {
        test: {
          name: 'server',
          include: ['apps/server/test/**/*.test.ts'],
          testTimeout: 20_000,
          hookTimeout: 30_000,
        },
      },
      {
        test: {
          name: 'web',
          include: ['apps/web/src/**/*.test.{ts,tsx}'],
          environment: 'happy-dom',
        },
      },
      { test: { name: 'sim', include: ['packages/sim/src/**/*.test.ts'], testTimeout: 60_000 } },
      { test: { name: 'bench', include: ['packages/bench/src/**/*.test.ts'] } },
      { test: { name: 'scripts', include: ['scripts/**/*.test.mjs'] } },
    ],
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts', 'apps/*/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/index.ts', '**/testing.ts'],
      // docs/PLAN.md §11: the engine is held to a higher bar than the rest.
      thresholds: { 'packages/crdt/src/**': { lines: 95, branches: 90 } },
    },
  },
});
