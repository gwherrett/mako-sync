import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import path from 'path';

export default defineConfig({
  plugins: [react()],
  test: {
    globals: true,
    environment: 'node',
    // mediamonkey/: the Mako Clean add-on's pure rule engine (no MediaMonkey needed)
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'mediamonkey/**/*.{test,spec}.ts'],
    exclude: ['node_modules', 'dist'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'html', 'lcov'],
      reportsDirectory: './coverage',
      include: ['src/services/**/*.ts', 'src/utils/**/*.ts'],
      exclude: [
        'src/**/*.test.ts',
        'src/**/*.spec.ts',
        'src/**/*.mock.ts',
        'src/integrations/**',
        // Browser-only debug utilities (require DOM/localStorage/navigator)
        'src/utils/debugHelpers.ts',
        'src/utils/reloadDebugger.ts',
        'src/utils/serviceWorkerCleanup.ts',
        'src/utils/storageIsolationTest.ts',
        // Type-only files
        'src/services/__tests__/fixtures/eval-types.ts',
      ],
      thresholds: {
        statements: 80,
        branches: 80,
        functions: 80,
        lines: 80,
      },
    },
    setupFiles: ['./src/test/setup.ts'],
  },
  resolve: {
    alias: {
      '@': path.resolve(import.meta.dirname, './src'),
    },
  },
});
