// The page and the Claude session talking through the server: frames over the session's socket, answers by POST.
import type { Page } from "@playwright/test";

import { expect, go, test } from "./fixtures";

type Message = { id: string; from: string; text: string; state: string };

const panel = (page: Page) => page.getByRole("complementary", { name: "Claude" });

test("Send to Claude under a GitHub thread quotes the thread, and Claude's answer shows on the page", async ({ page, session, gh }) => {
  const listener = await session.listen();
  await go(page, "#128/diff");
  const thread = page.locator('[id="t-gh-T_1"]');
  await thread.getByRole("button", { name: "Reply" }).click();
  await thread.getByRole("textbox", { name: "Reply" }).pressSequentially("Is a 301 enough here?");
  await thread.getByRole("button", { name: "Send to Claude" }).click();

  const frame = await listener.next(/Is a 301 enough here\?/);
  expect(frame).toContain("src/posts.ts:R4");
  expect(frame).toContain("@bkoh");
  expect(frame).toContain("Should we keep a redirect");

  const messages = await session.get<Message[]>("messages");
  const asked = messages.find(m => m.text.includes("Is a 301 enough here?"));
  expect(asked).toBeDefined();
  await session.post("replies", { replyTo: asked?.id, state: "answered", text: "Use a `308`, so it keeps the method." });
  await expect(page.getByText("so it keeps the method.")).toBeVisible();
  expect(gh.callsWith("--method POST")).toHaveLength(0);
});

test("a chat from the Claude panel reaches the session, and its answer settles the thread", async ({ page, session, gh }) => {
  const listener = await session.listen();
  await page
    .getByRole("banner")
    .getByRole("button", { name: /^Claude/ })
    .click();
  await panel(page).getByRole("button", { name: "Ask Claude about the review as a whole" }).click();
  const box = page.getByRole("textbox", { name: "Ask Claude about this review" });
  await box.pressSequentially("Is this safe to merge?");
  await page.keyboard.press("Enter");

  const frame = await listener.next(/Is this safe to merge\?/);
  expect(frame).toMatch(/^\[review page\] chat m\d+/);
  const id = frame.match(/chat (m\d+)/)?.[1];
  await session.post("replies", { replyTo: id, state: "working" });
  await session.post("replies", { replyTo: id, state: "answered", text: "Not yet: lint is failing on CI." });
  await expect(panel(page).getByText("Not yet: lint is failing on CI.")).toBeVisible();
  expect(gh.callsWith("--method POST")).toHaveLength(0);
});

test("how a step went at an earlier commit says so on its thread", async ({ page, session }) => {
  const listener = await session.listen();
  await page.getByRole("button", { name: "Ask Claude to try them" }).click();
  const id = (await listener.next(/ step by hand/)).match(/^\s*-?\s*(m\d+)/m)?.[1];
  await session.post("replies", { replyTo: id, tried: "passed", text: "The old link still opens." });
  await page
    .getByRole("banner")
    .getByRole("button", { name: /^Claude/ })
    .click();
  await expect(panel(page).getByText("Claude tried it: passed", { exact: true })).toBeVisible();

  await page.route(/\/api\/review$/, async route => {
    const response = await route.fetch();
    const review = await response.json();
    review.layers.at(-1).meta.headSha = "1".repeat(40);
    await route.fulfill({ response, json: review });
  });
  await page.reload();
  await page
    .getByRole("banner")
    .getByRole("button", { name: /^Claude/ })
    .click();
  await expect(panel(page).getByText("Claude tried it: passed, before the latest changes")).toBeVisible();
});
