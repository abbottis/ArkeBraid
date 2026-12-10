import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'apps/*/src/**/*.test.{ts,tsx}',
      'packages/*/src/**/*.test.ts',
      'adapters/*/src/**/*.test.ts',
    ],
    environment: 'node',
    testTimeout: 10_000,
    clearMocks: true,
    restoreMocks: true,
  },
});
