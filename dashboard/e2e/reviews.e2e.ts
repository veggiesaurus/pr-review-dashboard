// Reviews the server runs in the background, with stand-ins for `claude` and `agy` (fake/reviewer.ts).
import type { Page } from "@playwright/test";

import { expect, test } from "./fixtures";

const ready = (page: Page) => page.getByRole("region", { name: "Before you mark it ready" });

const efforts = (page: Page, name: string) => page.getByRole("group", { name: `${name}'s review effort`, exact: true });

async function atEffort(page: Page, name: string, effort: string) {
  await ready(page).getByRole("button", { name: "Review options" }).click();
  await efforts(page, name).getByRole("menuitem", { name: effort }).first().click();
}

test.describe("on a touch screen", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });

  test("a thumbs down leaves the keyboard down, so the reasons stay in sight", async ({ page }) => {
    await ready(page).getByRole("button", { name: "Claude Review" }).click();
    await expect(ready(page).getByText("Claude's review (1)")).toBeVisible();
    await ready(page).getByRole("button", { name: "Not useful" }).click();
    await expect(page.getByRole("button", { name: "Already handled" })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "A line on why, if you like" })).not.toBeFocused();
    await expect(page.getByRole("dialog")).toBeFocused();
  });
});

test("Claude and Gemini review side by side, each in its own block, and the session hears of neither", async ({ page, session }) => {
  const listener = await session.listen();
  await ready(page).getByRole("button", { name: "Claude Review" }).click();
  // Claude at work holds its own part of the menu, not Gemini's.
  await ready(page).getByRole("button", { name: "Review options" }).click();
  await expect(efforts(page, "Claude").getByRole("menuitem", { name: "medium" })).toBeDisabled();
  await efforts(page, "Gemini").getByRole("menuitem", { name: "medium" }).click();
  await expect(ready(page).getByText("Read: src/posts.ts")).toBeVisible();
  await expect(ready(page).getByText("Gemini, run 2: read_file: src/posts.ts")).toBeVisible();

  await expect(ready(page).getByText("Claude's review (1)")).toBeVisible();
  await expect(ready(page).getByText("The redirect drops the query string")).toBeVisible();
  // The check refuted what Gemini found, so it is folded away with why.
  await expect(ready(page).getByText("Gemini's review (0)")).toBeVisible();
  await expect(ready(page).getByText("An empty slug redirects to the index")).toBeHidden();
  await ready(page).getByText("1 finding the check refuted").click();
  await expect(ready(page).getByText("An empty slug redirects to the index")).toBeVisible();
  await expect(ready(page).getByText("Refuted: The route needs at least one character.")).toBeVisible();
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

test("Claude and Gemini together give one checked list, and hold up a review by either", async ({ page }) => {
  await atEffort(page, "Claude and Gemini", "high");
  await expect(ready(page).getByText("Claude: Read: src/posts.ts")).toBeVisible();
  await expect(ready(page).getByText("Gemini: read_file: src/posts.ts")).toBeVisible();
  await expect(ready(page).getByRole("button", { name: "Review options" })).toBeDisabled();
  await expect(ready(page).getByText("Claude and Gemini's review (3)")).toBeVisible();
  await expect(ready(page).getByText("Confirmed", { exact: true }).filter({ visible: true })).toHaveCount(2);
  // In sight at first are the one rated high and the one the check would fix before the merge.
  await expect(ready(page).getByText("The redirect drops the query string")).toBeVisible();
  await expect(ready(page).getByText("An old link with a trailing slash isn't matched")).toBeVisible();
  await expect(ready(page).getByText("The slug helper is imported twice")).toBeHidden();
  await ready(page).getByText("1 smaller problem", { exact: true }).click();
  await expect(ready(page).getByText("The slug helper is imported twice")).toBeVisible();
  await ready(page).getByText("1 finding the check refuted").click();
  await expect(ready(page).getByText("An empty slug redirects to the index")).toBeVisible();

  await ready(page).getByRole("button", { name: "Open this finding's thread" }).first().click();
  await expect(page.getByText("Confirmed by a second look: The new URL is built from the slug alone.").first()).toBeVisible();
});
