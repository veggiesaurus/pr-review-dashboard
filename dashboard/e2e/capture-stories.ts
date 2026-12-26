// Records what the page reads from the server, with the fake gh behind it, into .storybook/data/rich.json, which the
// stories serve through MSW. Run it again after a change to the API or the fixture: `bun run stories:capture`.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium } from "@playwright/test";

import { scenario } from "./fake/github";
import globalSetup from "./global-setup";
import { headOf, startServer } from "./server";

const out = resolve(import.meta.dirname, "..", ".storybook", "data", "rich.json");
const cleanup = globalSetup();
const dir = mkdtempSync(join(tmpdir(), "prg-capture-"));
const scenarioPath = join(dir, "scenario.json");
writeFileSync(scenarioPath, JSON.stringify(scenario(headOf("rich"))));
const server = await startServer({ data: "rich", scenario: scenarioPath, log: join(dir, "calls.jsonl") });
const browser = await chromium.launch(process.env.PRG_E2E_CHROMIUM ? { executablePath: process.env.PRG_E2E_CHROMIUM } : {});
const captured: Record<string, unknown> = {};
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on("response", async response => {
    const url = new URL(response.url());
    if (response.request().method() !== "GET" || !url.pathname.startsWith("/api/") || !response.ok()) {
      return;
    }
    if (!(response.headers()["content-type"] ?? "").includes("json")) {
      return;
    }
    captured[`${url.pathname.slice(5)}${url.search}`] = await response.json().catch(() => null);
  });
  await page.goto(server.link);
  await page.getByRole("banner").waitFor();
  await page.waitForLoadState("networkidle");
  for (const ref of ["#97", "#94", "#131"]) {
    await page.getByRole("main").getByRole("link", { name: ref, exact: true }).first().hover();
    await page.waitForLoadState("networkidle");
  }
  await page.getByRole("tab", { name: "Changes", exact: true }).click();
  await page.getByRole("group", { name: "Show the changes" }).getByRole("button", { name: "Files", exact: true }).click();
  await page.waitForLoadState("networkidle");
  await page
    .getByRole("banner")
    .getByRole("button", { name: /^Claude/ })
    .click();
  await page.waitForLoadState("networkidle");
} finally {
  await browser.close();
  await server.stop();
  rmSync(dir, { recursive: true, force: true });
  cleanup();
}
// The fixture's absolute paths and the day it was built are of no use to a story.
const sorted = Object.fromEntries(Object.entries(captured).sort(([a], [b]) => a.localeCompare(b)));
const text = JSON.stringify(sorted, null, 2).replaceAll(fixtureRoot(), "/fixture");
writeFileSync(out, `${text}\n`);
console.log(`wrote ${Object.keys(captured).length} responses to ${out}`);

function fixtureRoot() {
  return process.env.PRG_E2E_FX ?? "\u0000";
}
