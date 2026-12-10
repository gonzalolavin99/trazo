/** The engine's tests alone, for mutation testing (Stryker runs them per mutant). */
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: { include: ['src/**/*.test.ts'] },
});
