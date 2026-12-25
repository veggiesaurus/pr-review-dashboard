// Reviews the server runs in the background, with stand-ins for `claude` and `agy` (fake/reviewer.ts).
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

const ready = (page: Page) => page.getByRole("region", { name: "Before you mark it ready" });

const efforts = (page: Page, name: string) => page.getByRole("group", { name: `${name}'s review effort` });

async function atEffort(page: Page, name: string, effort: string) {
  await ready(page).getByRole("button", { name: "Review options" }).click();
  await efforts(page, name).getByRole("menuitem", { name: effort }).first().click();
}

test("Claude and Gemini review side by side, each in its own block, and the session hears of neither", async ({ page, session }) => {
  const listener = await session.listen();
  await ready(page).getByRole("button", { name: "Claude Review" }).click();
  // Claude at work holds its own part of the menu, not Gemini's.
  await ready(page).getByRole("button", { name: "Review options" }).click();
  await expect(efforts(page, "Claude").getByRole("menuitem", { name: "medium" })).toBeDisabled();
  await efforts(page, "Gemini").getByRole("menuitem", { name: "medium" }).click();
  await expect(ready(page).getByText("Read: src/posts.ts")).toBeVisible();
  await expect(ready(page).getByText("read_file: src/posts.ts")).toBeVisible();

  await expect(ready(page).getByText("Claude's review (1)")).toBeVisible();
  await expect(ready(page).getByText("Gemini's review (1)")).toBeVisible();
  await expect(ready(page).getByText("The redirect drops the query string")).toBeVisible();
  await expect(ready(page).getByText("An empty slug redirects to the index")).toBeVisible();
  expect(listener.frames.filter(frame => /review \d+ requested/.test(frame))).toEqual([]);
});

test("a review that can't run says why, and one that is running can be cancelled", async ({ page }) => {
  await atEffort(page, "Gemini", "low");
  await expect(ready(page).getByText("Gemini's review didn't finish")).toBeVisible();
  await expect(ready(page).getByText(/Individual quota reached/)).toBeVisible();

  await atEffort(page, "Claude", "xhigh");
  await ready(page).getByRole("button", { name: "Cancel" }).click();
  await expect(ready(page).getByText("Claude's review didn't finish")).toBeVisible();
  await expect(ready(page).getByRole("button", { name: "Claude Review" })).toBeEnabled();
});
