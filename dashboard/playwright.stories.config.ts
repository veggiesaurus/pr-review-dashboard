// The stories check: every story in the built Storybook opens without an error. See .storybook/stories.check.ts.
import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: ".storybook",
  testMatch: "stories.check.ts",
  outputDir: "node_modules/.e2e/stories",
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [["list"]] : "list",
  webServer: { command: "bun .storybook/serve.ts", url: "http://127.0.0.1:6007/index.json", reuseExistingServer: !process.env.CI },
  use: {
    ...devices["Desktop Chrome"],
    baseURL: "http://127.0.0.1:6007",
    launchOptions: process.env.PRG_E2E_CHROMIUM ? { executablePath: process.env.PRG_E2E_CHROMIUM } : {},
  },
});
