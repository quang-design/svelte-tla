import { defineConfig } from 'vitest/config';

export default defineConfig({
  ssr: {
    resolve: {
      conditions: ['browser'],
      externalConditions: ['browser']
    }
  },
  test: {
    include: ['tests/**/*.test.ts'],
    execArgv: ['--conditions=browser'],
    pool: 'forks',
    fileParallelism: false
  }
});
