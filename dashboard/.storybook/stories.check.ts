// Opens every story in the built Storybook and fails on any console error, page error or story that doesn't draw.
// A story tagged "http-errors" shows a failing server on purpose, so its 4xx and 5xx responses are let through.
// `bun run storybook:build`, then `bun run storybook:check`.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

type Entry = { id: string; title: string; name: string; type: string; tags?: string[] };

const index = JSON.parse(readFileSync(join(import.meta.dirname, "..", "storybook-static", "index.json"), "utf8")) as {
  entries: Record<string, Entry>;
};
const stories = Object.values(index.entries).filter(entry => entry.type === "story");

for (const story of stories) {
  test(`${story.title} › ${story.name}`, async ({ page }) => {
    const problems: string[] = [];
    const httpErrors = story.tags?.includes("http-errors") ?? false;
    page.on("pageerror", error => problems.push(`page error: ${error.message}`));
    // A failed request is reported by its address, which the console's own line leaves out.
    page.on("response", response => {
      if (response.status() >= 400 && !httpErrors && !response.url().endsWith("/favicon.ico")) {
        problems.push(`${response.status()} ${response.url()}`);
      }
    });
    page.on("console", message => {
      if (message.type() === "error" && !/^Failed to load resource/.test(message.text())) {
        problems.push(`console: ${message.text()}`);
      }
    });
    await page.goto(`/iframe.html?id=${story.id}&viewMode=story`);
    await expect(page.locator("#storybook-root > *").first()).toBeVisible();
    // Let the queries settle and anything they draw throw, if it is going to. A loading story never settles.
    await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    expect(problems).toEqual([]);
  });
}
