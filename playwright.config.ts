import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  use: { ...devices['Pixel 7'], viewport: { width: 375, height: 750 }, trace: 'retain-on-failure' },
  timeout: 60000,
})
