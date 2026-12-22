import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests',
  timeout: 30_000,
  fullyParallel: true,
  // Real-time DSP: too many at once would test the scheduler instead.
  workers: 3,
  use: {
    baseURL: 'http://localhost:4173',
    viewport: { width: 1400, height: 800 },
    launchOptions: {
      // Set CHROME to use an installed browser instead of Playwright's own.
      executablePath: process.env.CHROME || undefined,
      args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--enable-unsafe-swiftshader'],
    },
  },
  projects: [
    { name: 'features', testIgnore: 'realtime.spec.ts' },
    { name: 'realtime', testMatch: 'realtime.spec.ts', dependencies: ['features'] },
  ],
  webServer: { command: 'npx vite preview --port 4173 --strictPort', port: 4173, reuseExistingServer: true },
});
