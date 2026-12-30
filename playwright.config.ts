import { defineConfig, devices } from '@playwright/test';

// Playwright smoke-test layer for Anchorworks.
// Runs a single Chromium project against the production preview server
// (`vite preview`) to keep the surface area small. Vitest (the unit-test
// runner) still owns deep coverage of pure lib code; these e2e checks only
// guard end-to-end regressions like "splash never hides" or "palette won't
// open".
//
// E2E_PORT moves the preview server: two checkouts running the suite side by
// side would otherwise reuse each other's server — and test the other's build.
const port = Number(process.env.E2E_PORT) || 4173;

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 30_000,
  retries: 1,
  // The preview server is a long-lived process; reuse it locally so iterating
  // on a single test doesn't pay the build + boot cost each run. CI always
  // builds from scratch.
  webServer: {
    command: `npm run build && npm run preview -- --port ${port}`,
    port,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
  use: {
    baseURL: `http://localhost:${port}`,
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: 'retain-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    // Opt-in Firefox project for the roving/focus divergence audit (Firefox
    // keeps focus on a button that becomes disabled while focused; Chromium
    // makes it unfocusable, so the shared kit's active-index fallback is
    // observable only here). Gated behind RUN_FIREFOX so the default
    // local/CI invocation (`npx playwright test` / `npm run e2e`) stays
    // Chromium-only:
    //   RUN_FIREFOX=1 npx playwright test                        (both)
    //   RUN_FIREFOX=1 npx playwright test --project=firefox      (Firefox)
    ...(process.env.RUN_FIREFOX
      ? [{ name: 'firefox', use: { ...devices['Desktop Firefox'] } }]
      : []),
  ],
});
