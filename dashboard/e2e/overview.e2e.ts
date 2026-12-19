// What the Overview reads from GitHub besides the live panel: previews of the issues and PRs the text names, and the
// pull request's artifacts. A preview is a hover card, which has no role of its own.
import { expect, test } from "./fixtures";

test("an issue the description names previews on hover", async ({ page, gh }) => {
  const description = page.getByRole("region", { name: "Description" });
  await description.getByRole("link", { name: "#97" }).hover();
  const card = page.locator("[data-slot=hover-card-content]").filter({ hasText: "Old /posts links 404 after the move" });
  await expect(card).toBeVisible();
  await expect(card).toContainText("bkoh");
  expect(gh.callsWith("query Ref(", "number=97")).toHaveLength(1);
});

test("a merged pull request the description names previews as merged", async ({ page }) => {
  await page.getByRole("region", { name: "Description" }).getByRole("link", { name: "#94" }).hover();
  const card = page.locator("[data-slot=hover-card-content]").filter({ hasText: "Redirect /posts to /blog" });
  await expect(card).toContainText(/merged/i);
});

test("artifacts list under the description: markdown opens in the page, HTML links to GitHub", async ({ page }) => {
  const artifacts = page.getByRole("region", { name: "Artifacts" });
  await artifacts.getByText("Coverage report").click();
  await expect(artifacts.getByRole("table")).toContainText("src/slug.ts");
  await expect(artifacts).toContainText("Total: 96%");
  const lighthouse = artifacts.getByRole("link", { name: /Lighthouse/ });
  await expect(lighthouse).toHaveAttribute("href", "https://github.com/acme/blog/pull/128/artifacts/2");
  await expect(lighthouse).toContainText("not the latest commit");
});

test.describe("when GitHub has no artifacts for the pull request", () => {
  test.use({ github: { artifacts: [] } });

  test("the list is left out", async ({ page }) => {
    await expect(page.getByRole("region", { name: "Description" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Artifacts" })).toHaveCount(0);
  });
});
