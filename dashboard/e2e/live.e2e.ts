// The Overview's live panel, which reads the pull request from GitHub through gh.
import { expect, test } from "./fixtures";

const live = (page: import("@playwright/test").Page) => page.getByRole("region", { name: "Live from GitHub and Linear" });
const group = (page: import("@playwright/test").Page, bucket: string) => live(page).locator(`details[data-group="${bucket}"]`);

test("shows the pull request's checks, the required ones nothing reported, and its reviews", async ({ page }) => {
  await expect(group(page, "fail")).toContainText("lint");
  await expect(group(page, "expected")).toContainText("security/snyk (acme)");
  await expect(group(page, "pending")).toContainText("e2e (chromium)");
  await expect(group(page, "pass").getByRole("listitem")).toHaveCount(4);
  await expect(live(page).getByRole("listitem").filter({ hasText: "alice-w" })).toContainText("approved");
  await expect(live(page).getByRole("listitem").filter({ hasText: "bkoh" })).toContainText("asked for changes");
  await expect(live(page).getByRole("listitem").filter({ hasText: "web-platform" })).toContainText("asked to review");
});

test("Ask GitHub again reads the checks again", async ({ page, gh }) => {
  await expect(group(page, "fail")).toContainText("lint");
  gh.set(s => {
    for (const check of s.checks) {
      if (check.kind === "run") {
        check.status = "COMPLETED";
        check.conclusion = check.conclusion === "SKIPPED" ? "SKIPPED" : "SUCCESS";
      }
    }
  });
  await live(page).getByRole("button", { name: "Ask GitHub again" }).click();
  await expect(group(page, "fail")).toHaveCount(0);
  await expect(group(page, "pending")).toHaveCount(0);
  await expect(group(page, "pass").getByRole("listitem")).toHaveCount(6);
});

test("the owner turns the pull request into a draft and back", async ({ page, gh }) => {
  const badge = live(page).getByRole("button", { name: /change whether this pull request is ready for review/ });
  await expect(badge).toHaveAccessibleName(/^Open:/);
  await badge.click();
  await page.getByRole("menuitem", { name: /Draft/ }).click();
  await expect(badge).toHaveAccessibleName(/^Draft:/);
  expect(gh.callsWith("pr ready 128", "--repo acme/blog", "--undo")).toHaveLength(1);
  expect(gh.read().draft).toBe(true);

  await badge.click();
  await page.getByRole("menuitem", { name: /Open/ }).click();
  await expect(badge).toHaveAccessibleName(/^Open:/);
  expect(gh.read().draft).toBe(false);
});

test.describe("when gh refuses the draft toggle", () => {
  test.use({ github: { readyRefusal: "GraphQL: Resource not accessible by integration (markPullRequestReadyForReview)" } });

  test("the panel says why and keeps the state", async ({ page, allowErrors }) => {
    allowErrors(/status of 502/);
    const badge = live(page).getByRole("button", { name: /change whether this pull request is ready for review/ });
    await badge.click();
    await page.getByRole("menuitem", { name: /Draft/ }).click();
    await expect(live(page)).toContainText("Resource not accessible by integration");
    await expect(badge).toHaveAccessibleName(/^Open:/);
  });
});

test.describe("a merged pull request", () => {
  test.use({ github: { state: "MERGED", decision: "APPROVED", mergeState: "UNKNOWN" } });

  test("shows as merged, with no draft toggle", async ({ page }) => {
    await expect(live(page)).toContainText(/merged/i);
    await expect(live(page).getByRole("button", { name: /change whether this pull request is ready for review/ })).toHaveCount(0);
  });
});

test.describe("when GitHub can't be read", () => {
  test.use({ github: { failures: [{ match: "query Live(", stderr: "error connecting to api.github.com" }] } });

  test("the panel says so and the rest of the page still works", async ({ page }) => {
    await expect(live(page)).toContainText("error connecting to api.github.com");
    await expect(page.getByRole("region", { name: "Description" })).toContainText("Post links move from");
  });
});
