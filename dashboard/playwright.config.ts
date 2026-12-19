// The e2e tests: the built page against a real server per test, with a fake gh behind it (e2e/fake/gh.ts).
// `bun run build` first, then `bun run e2e`. PRG_E2E_CHROMIUM points at a Chromium of your own, where Playwright's
// download isn't there.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  outputDir: "node_modules/.e2e/results",
  globalSetup: "./e2e/global-setup.ts",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "node_modules/.e2e/report" }]] : "list",
  timeout: 30_000,
  expect: { timeout: 8_000 },
  use: {
    ...devices["Desktop Chrome"],
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
    launchOptions: process.env.PRG_E2E_CHROMIUM ? { executablePath: process.env.PRG_E2E_CHROMIUM } : {},
  },
});
