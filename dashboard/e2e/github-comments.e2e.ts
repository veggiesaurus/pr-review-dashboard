// The pull request's review threads under their lines, and the owner talking on GitHub from the page as their gh login.
import type { Page } from "@playwright/test";

import { expect, go, test } from "./fixtures";

const thread = (page: Page, id: string) => page.locator(`[id="t-gh-${id}"]`);
const card = (page: Page, path: string) => page.locator("article").filter({ has: page.getByRole("button", { name: `Collapse ${path}` }) });
// A line's row in a file's card, by its number on the new side.
const row = (page: Page, path: string, line: number) =>
  card(page, path)
    .getByRole("row")
    .filter({ has: page.getByRole("button", { name: `Comment on line ${line}`, exact: true }) });

test.beforeEach(async ({ page }) => {
  await go(page, "#128/diff");
});

test("threads show under their lines, a resolved one folded and an outdated one at the top of its file", async ({ page }) => {
  const open = thread(page, "T_1");
  await expect(open).toContainText("Should we keep a redirect from /posts/:slug?");
  await expect(open).toContainText("+1, the RSS feed links /posts too.");
  await expect(open.getByRole("button", { name: "👍 2" })).toBeVisible();
  await expect(open.getByRole("button", { name: "👀 1" })).toHaveAttribute("aria-pressed", "true");

  const resolved = thread(page, "T_2");
  await expect(resolved.getByText("Resolved", { exact: true })).toBeVisible();
  await expect(resolved).toContainText("2 comments");
  await expect(resolved).not.toContainText("named constant");

  const outdated = thread(page, "T_4");
  await expect(outdated.getByRole("button", { name: "On GitHub, on an earlier version of line 9" })).toBeVisible();
  await expect(outdated.getByText("Outdated", { exact: true })).toBeVisible();

  await expect(thread(page, "T_3")).toContainText("Why is the first test skipped?");
});

test("Post to GitHub replies on the thread as the owner", async ({ page, gh }) => {
  const open = thread(page, "T_1");
  await open.getByRole("button", { name: "Reply" }).click();
  const box = open.getByRole("textbox", { name: "Reply" });
  await box.pressSequentially("Redirect is in #131 now.");
  await open.getByRole("button", { name: "Post to GitHub" }).click();

  await expect(open).toContainText("Redirect is in #131 now.");
  await expect(open.getByRole("textbox", { name: "Reply" })).toHaveCount(0);
  const [call] = gh.callsWith("--method POST", "repos/acme/blog/pulls/128/comments/1001/replies");
  expect(JSON.parse(call?.input ?? "{}")).toEqual({ body: "Redirect is in #131 now." });
  expect(gh.read().threads[0]?.comments.at(-1)).toMatchObject({ author: "owner", body: "Redirect is in #131 now." });
});

test("Resolve settles the thread on GitHub and Unresolve opens it again", async ({ page, gh }) => {
  const open = thread(page, "T_1");
  await open.getByRole("button", { name: "Resolve" }).click();
  await expect(open.getByText("Resolved", { exact: true })).toBeVisible();
  expect(gh.callsWith("resolveReviewThread", "id=T_1")).toHaveLength(1);
  expect(gh.read().threads[0]?.resolved).toBe(true);

  await open.getByRole("button", { name: "On GitHub" }).click();
  await open.getByRole("button", { name: "Unresolve" }).click();
  await expect(open.getByText("Resolved", { exact: true })).toHaveCount(0);
  expect(gh.read().threads[0]?.resolved).toBe(false);
});

test("the owner adds a reaction and takes theirs away", async ({ page, gh }) => {
  const open = thread(page, "T_1");
  await open.getByRole("button", { name: "Add a reaction on GitHub" }).first().click();
  await page.getByRole("menuitem", { name: "rocket" }).click();
  await expect(open.getByRole("button", { name: "🚀 1" })).toHaveAttribute("aria-pressed", "true");
  expect(gh.callsWith("addReaction", "id=C_1001", "content=ROCKET")).toHaveLength(1);

  await open.getByRole("button", { name: "👀 1" }).click();
  await expect(open.getByRole("button", { name: /^👀/ })).toHaveCount(0);
  expect(gh.callsWith("removeReaction", "id=C_1001", "content=EYES")).toHaveLength(1);
  expect(gh.read().threads[0]?.comments[0]?.reactions?.EYES).toEqual([]);
});

test("Post to GitHub in a line's box comments on that line, on the commit the guide was built from", async ({ page, gh }) => {
  await row(page, "src/slug.ts", 2).getByRole("button", { name: "Comment on line 2", exact: true }).click();
  const box = page.getByRole("textbox", { name: /^Message about/ });
  await box.pressSequentially("Could this be one regex?");
  await page.getByRole("button", { name: "Post to GitHub" }).click();

  await expect(box).toHaveCount(0);
  const [call] = gh.callsWith("--method POST", "repos/acme/blog/pulls/128/comments");
  expect(JSON.parse(call?.input ?? "{}")).toEqual({
    commit_id: gh.read().head,
    path: "src/slug.ts",
    body: "Could this be one regex?",
    line: 2,
    side: "RIGHT",
  });
  await expect(card(page, "src/slug.ts")).toContainText("Could this be one regex?");
});

test("Add to review keeps comments back until the review is submitted, all at once", async ({ page, gh }) => {
  await row(page, "src/slug.ts", 2).getByRole("button", { name: "Comment on line 2", exact: true }).click();
  await page.getByRole("textbox", { name: /^Message about/ }).pressSequentially("Could this be one regex?");
  await page.getByRole("button", { name: "Add to review" }).click();
  const waiting = card(page, "src/slug.ts").locator("[id^=t-gh-]").filter({ hasText: "Could this be one regex?" });
  await expect(waiting.getByText("In your review, only you can see it")).toBeVisible();

  // With a review open GitHub takes no comment of its own, so only Add to review is offered.
  const open = thread(page, "T_1");
  await open.getByRole("button", { name: "Reply" }).click();
  await open.getByRole("textbox", { name: "Reply" }).pressSequentially("Redirect is in #131 now.");
  await expect(open.getByRole("button", { name: "Post to GitHub" })).toHaveCount(0);
  await open.getByRole("button", { name: "Add to review" }).click();
  await expect(open.getByText("In your review, only you can see it")).toBeVisible();

  await waiting.getByRole("button", { name: "Edit" }).click();
  await waiting.getByRole("textbox", { name: "Edit your comment" }).press("End");
  await waiting.getByRole("textbox", { name: "Edit your comment" }).pressSequentially(" Or two.");
  await waiting.getByRole("button", { name: "Save" }).click();
  await expect(waiting).toContainText("Could this be one regex? Or two.");

  await page.getByRole("button", { name: "Submit review, 2 comments waiting" }).click();
  const dialog = page.getByRole("dialog", { name: "Submit your review of #128" });
  await expect(dialog.getByRole("list", { name: "Comments in the review" }).getByRole("listitem")).toHaveCount(2);
  // The fixture's owner opened the PR.
  await expect(dialog.getByRole("radio", { name: /Approve/ })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Summary" }).pressSequentially("Two small things.");
  await dialog.getByRole("button", { name: "Submit review" }).click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByText("In your review, only you can see it")).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Submit review/ })).toHaveCount(0);
  expect(gh.read().submitted).toEqual([{ event: "COMMENT", body: "Two small things.", comments: 2 }]);
  expect(gh.callsWith("--method POST")).toHaveLength(0);
});

test.describe("on someone else's pull request, with a review started on GitHub", () => {
  test.use({ github: { own: false, draftReview: { id: "R_1", body: "From my phone" } } });

  test("it can be approved with the summary written there, or discarded", async ({ page, gh }) => {
    await page.getByRole("button", { name: "Submit review, 0 comments waiting" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("textbox", { name: "Summary" })).toContainText("From my phone");
    await dialog.getByRole("button", { name: "Discard review" }).click();
    await expect(dialog.getByText("Discard the review?")).toBeVisible();
    await dialog.getByRole("button", { name: "Keep it" }).click();
    await dialog.getByRole("radio", { name: /Approve/ }).check();
    await dialog.getByRole("button", { name: "Submit review" }).click();
    await expect(dialog).toHaveCount(0);
    expect(gh.read().submitted).toEqual([{ event: "APPROVE", body: "From my phone", comments: 0 }]);
  });
});

test.describe("once the pull request has moved past the guide's commit", () => {
  test.use({ github: { liveHead: "1111111111111111111111111111111111111111" } });

  test("a line comment is refused until a rebuild", async ({ page, gh, allowErrors }) => {
    allowErrors(/status of 4\d\d/);
    await row(page, "src/slug.ts", 2).getByRole("button", { name: "Comment on line 2", exact: true }).click();
    await page.getByRole("textbox", { name: /^Message about/ }).pressSequentially("Too late?");
    await page.getByRole("button", { name: "Post to GitHub" }).click();
    await expect(page.getByText("The pull request has moved past the commit this guide was built from")).toBeVisible();
    expect(gh.callsWith("--method POST")).toHaveLength(0);
  });
});

test("@ in a GitHub box offers the pull request's people and writes their login", async ({ page }) => {
  const open = thread(page, "T_1");
  await open.getByRole("button", { name: "Reply" }).click();
  const box = open.getByRole("textbox", { name: "Reply" });
  await box.pressSequentially("Thanks @al");
  await page.getByRole("option", { name: /alice-w/ }).click();
  await expect(box).toContainText("Thanks @alice-w");
});

test("# offers the repo's issues and pull requests", async ({ page }) => {
  const open = thread(page, "T_1");
  await open.getByRole("button", { name: "Reply" }).click();
  const box = open.getByRole("textbox", { name: "Reply" });
  await box.pressSequentially("Same as #Redir");
  await expect(page.getByRole("option", { name: /Redirect old \/posts links to \/blog/ })).toBeVisible();
  await page.getByRole("option", { name: /131/ }).click();
  await expect(box).toContainText("Same as #131");
});

test.describe("with --no-github-comments", () => {
  test.use({ serverArgs: ["--no-github-comments"] });

  test("the threads are read-only: no Post to GitHub, no Resolve, no reactions", async ({ page }) => {
    const open = thread(page, "T_1");
    await expect(open).toContainText("Should we keep a redirect");
    await expect(open.getByRole("button", { name: "Resolve" })).toHaveCount(0);
    await expect(open.getByRole("button", { name: "Add a reaction on GitHub" })).toHaveCount(0);
    await open.getByRole("button", { name: "Reply" }).click();
    await expect(open.getByRole("button", { name: "Send to Claude" })).toBeVisible();
    await expect(open.getByRole("button", { name: "Post to GitHub" })).toHaveCount(0);
  });
});
