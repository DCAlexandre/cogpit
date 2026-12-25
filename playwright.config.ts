import { defineConfig } from '@playwright/test'

/**
 * E2E suite: drives the BUILT Electron app (`pnpm build` first — the npm script
 * chains it) against fixture stores in a throwaway HOME. One app instance per
 * suite → single worker, serial specs.
 */
export default defineConfig({
  testDir: 'e2e',
  timeout: 60_000,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure'
  }
})
