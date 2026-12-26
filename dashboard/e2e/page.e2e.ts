// The page itself, away from what any one part of it reads: the notice when the server has gone, the line on how to
// explore a diagram, and the line breaks of what people write.
import type { Locator, Page } from "@playwright/test";

import { expect, go, test } from "./fixtures";

type Diagram = { title: string; source: string; model?: unknown };

const box = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) {
    throw new Error("not drawn");
  }
  return found;
};
const notice = (page: Page) => page.getByRole("alert").filter({ hasText: "Lost the server" });
// How see-through what the page draws behind a notice is: 1 is solid.
const solid = (locator: Locator) =>
  locator.evaluate(element => {
    const canvas = document.createElement("canvas").getContext("2d") as CanvasRenderingContext2D;
    canvas.fillStyle = getComputedStyle(element).backgroundColor;
    canvas.fillRect(0, 0, 1, 1);
    return (canvas.getImageData(0, 0, 1, 1).data[3] as number) / 255;
  });

test.describe("when the server has gone", () => {
  test.beforeEach(({ allowErrors }) => allowErrors(/./));

  test("the outline and the Claude panel start under the notice", async ({ page, dashboard }) => {
    await go(page, "#128/guide");
    await page
      .getByRole("banner")
      .getByRole("button", { name: /^Claude/ })
      .click();
    const outline = page.getByRole("navigation", { name: "Outline" });
    const panel = page.getByRole("complementary", { name: "Claude" });
    // Far enough down that both have stuck under the bar.
    await page.mouse.move(700, 500);
    await page.mouse.wheel(0, 600);
    await expect.poll(async () => Math.round((await box(outline)).y)).toBeLessThan(50);

    await dashboard.stop();
    await expect(notice(page)).toBeVisible({ timeout: 15_000 });
    const said = await box(notice(page));
    const under = said.y + said.height;
    for (const part of [outline, panel]) {
      await expect
        .poll(async () => (await box(part)).y, { message: "the top of what sticks under the bar" })
        .toBeGreaterThanOrEqual(under - 1);
      const { y, height } = await box(part);
      expect(y + height, "its foot, still in view").toBeLessThanOrEqual(901);
    }
  });

  test("on a phone, nothing shows through the notice", async ({ page, dashboard }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await dashboard.stop();
    await expect(notice(page)).toBeVisible({ timeout: 15_000 });
    expect(await solid(notice(page))).toBe(1);
  });

  test("a dashboard stopped from the page says so, and isn't called lost", async ({ page }) => {
    await page.getByRole("button", { name: "Stop the dashboard" }).click();
    await page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(page.getByText("The dashboard has stopped.")).toBeVisible();
    // Longer than the notice waits before it shows.
    await page.waitForTimeout(6500);
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
});

test("how to explore a diagram is said under the first that has parts to explore", async ({ page }) => {
  let titles: string[] = [];
  await page.route(/\/api\/review$/, async route => {
    const response = await route.fetch();
    const review = await response.json();
    const diagrams = review.layers.at(-1).diagrams as Diagram[];
    // One written as Mermaid has no parts to point at.
    Object.assign(diagrams[0] as Diagram, { model: null, source: "flowchart LR\n  A --> B" });
    titles = diagrams.map(diagram => diagram.title);
    await route.fulfill({ response, json: review });
  });
  await go(page, "#128/guide");
  await page.reload();
  const hint = page.getByText(/to see what it is and its code; click to keep it open/);
  await expect(hint).toHaveCount(1);
  expect(titles.length).toBeGreaterThan(1);
  await expect(page.locator("article[data-diagram]").filter({ has: hint })).not.toHaveAttribute("data-diagram", "0");

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator("article[data-diagram='0']").filter({ has: page.getByText(/to see what it is/) })).toHaveCount(0);
});

test("a hard line break in a message leaves no empty line", async ({ page, session }) => {
  const listener = await session.listen();
  await page
    .getByRole("banner")
    .getByRole("button", { name: /^Claude/ })
    .click();
  const panel = page.getByRole("complementary", { name: "Claude" });
  await panel.getByRole("button", { name: "Ask Claude about the review as a whole" }).click();
  await page.getByRole("textbox", { name: "Ask Claude about this review" }).pressSequentially("Which files?");
  await page.keyboard.press("Enter");
  const id = (await listener.next(/Which files\?/)).match(/chat (m\d+)/)?.[1];
  // Two spaces at a line's end is markdown's hard break, which GitHub's own editor and many people write.
  await session.post("replies", { replyTo: id, text: "First hard line  \nsecond line\nthird line" });
  const said = panel.locator("p").filter({ hasText: "First hard line" }).last();
  await expect(said).toBeVisible();
  const lines = await said.evaluate(p => p.getBoundingClientRect().height / Number.parseFloat(getComputedStyle(p).lineHeight));
  expect(Math.round(lines)).toBe(3);
});
