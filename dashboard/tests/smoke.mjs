// The skill's tests/smoke.mjs on the server's page, served from a fresh fixture. Fails on any console error, page error
// or CSP violation. Usage: bun tests/smoke.mjs [STATIC_DIR], STATIC_DIR the built page (default build/).
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { chromium } from "playwright";

const here = resolve(import.meta.dirname, "..");
const root = resolve(here, "..");
const built = resolve(process.argv[2] ?? join(here, "build"));
const tmp = mkdtempSync(join(tmpdir(), "prg-smoke-"));
const fx = join(tmp, "fx");
const servers = [];
// A tunnel and a GitHub login that need no network: the owner is "owner" and may check collaborators on o/r.
const bin = join(tmp, "bin");
mkdirSync(bin);
const fake = (name, body) => {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
  chmodSync(join(bin, name), 0o755);
};
fake("cloudflared", 'echo "https://quiet-river-1234.trycloudflare.com" >&2\nexec sleep 600');
fake(
  "gh",
  `case "$*" in
  "api user --jq "*) echo '{"id":1,"login":"owner","name":"Owner","avatar":"https://avatars.githubusercontent.com/u/1"}' ;;
  "api repos/o/r/collaborators/"*) exit 0 ;;
  *) echo "gh: not signed in" >&2; exit 1 ;;
esac`,
);
const problems = [];
let failures = 0;
let browser;
let page;

const SECTION = "section[data-section]";
const CARD = "article[data-card]";
const NOISE = "td[class*=\"content-['fmt']\"]";
const MOVE_ROW = /lines moved (here )?unchanged (to|from)/;
const NOTE_ID = "[id^='t-m']";
const NOTE = `.prg-diff ${NOTE_ID}`;

async function serve(name, data) {
  const state = join(tmp, `${name}.json`);
  const child = spawn("bun", ["run", "server/index.ts", "--state", state, "--data", data, "--repo", join(fx, "repo"), "--static", built], {
    cwd: here,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, PRG_GITHUB_CLIENT_ID: "test", CLAUDE_CONFIG_DIR: join(tmp, "claude") },
    stdio: ["ignore", "ignore", "inherit"],
  });
  const server = { child, state };
  servers.push(server);
  for (let i = 0; i < 150; i++) {
    if (existsSync(state)) {
      try {
        return Object.assign(server, JSON.parse(readFileSync(state, "utf8")));
      } catch {
        // Written but not yet whole.
      }
    }
    await new Promise(done => setTimeout(done, 100));
  }
  throw new Error(`the server for ${name} didn't start`);
}

// Waits for the exit, since a server still shutting down writes into the folder being removed.
async function stop({ child, origin, token }) {
  if (child.exitCode !== null) {
    return;
  }
  const exited = new Promise(done => child.once("exit", done));
  if (origin && token) {
    await fetch(`${origin}/api/shutdown`, { method: "POST", headers: { Authorization: `Bearer ${token}` } }).catch(() => {});
  }
  child.kill();
  await exited;
}

// The owner link opens once, so every owner page after the first is another tab in the browser that opened it.
const owners = new Map();
async function ownerPage(link, viewport = { width: 1400, height: 900 }) {
  const first = !owners.has(link);
  if (first) {
    owners.set(link, await browser.newContext({ viewport }));
  }
  const tab = await owners.get(link).newPage();
  await tab.setViewportSize(viewport);
  return { tab, url: first ? link : `${new URL(link).origin}/` };
}

async function open(link, hash = "", viewport = { width: 1400, height: 900 }) {
  const owned = await ownerPage(link, viewport);
  page = owned.tab;
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", event => {
      console.error(`CSP violation: ${event.violatedDirective} blocked ${event.blockedURI}`);
    });
  });
  page.on("pageerror", error => problems.push(`page error: ${error.message}`));
  page.on("console", message => {
    if (message.type() === "error") {
      problems.push(`console: ${message.text()}`);
    }
  });
  await page.goto(`${owned.url}${hash}`);
  await loaded(page);
}

// The page's top bar, which a phone draws too, is there once the review has loaded.
const loaded = tab => tab.getByRole("banner").waitFor();

// React draws after the event, so each check looks again for a few seconds before it fails.
async function check(what, probe, ok = Boolean) {
  const until = Date.now() + 4000;
  let seen;
  for (;;) {
    seen = await probe();
    if (ok(seen)) {
      console.log(`ok   ${what}`);
      return;
    }
    if (Date.now() > until) {
      break;
    }
    await page.waitForTimeout(100);
  }
  failures++;
  console.log(`FAIL ${what} (saw ${JSON.stringify(seen)})`);
}

const count = selector => page.locator(selector).count();
// Overview is a tab; Sections and Files are the two ways of showing the Changes tab.
const tab = async name => {
  if (name === "Overview") {
    return page.getByRole("tab", { name, exact: true }).click();
  }
  await page.getByRole("tab", { name: "Changes", exact: true }).click();
  await page.getByRole("group", { name: "Show the changes" }).getByRole("button", { name, exact: true }).click();
};
const outline = () => page.getByRole("navigation", { name: "Outline" });
const panel = () => page.getByRole("complementary", { name: "Claude" });
// Opens the Claude panel from the top bar's button, if it isn't open, on its list of threads or of notes.
const claude = async (list = "Threads") => {
  if (!(await panel().isVisible())) {
    await page
      .getByRole("banner")
      .getByRole("button", { name: /^Claude/ })
      .click();
  }
  await panel()
    .getByRole("group", { name: "Claude's lists" })
    .getByRole("button", { name: new RegExp(`^${list}`) })
    .click();
};
// The panel keeps the thread it last had open; this goes back to the list.
const allThreads = async () => {
  const back = panel().getByRole("button", { name: "All threads" });
  if (await back.isVisible()) {
    await back.click();
  }
};
const h1 = () => page.locator("h1").textContent();
const pick = () => page.getByRole("combobox", { name: "Which part of the change to show" });
const choose = async name => {
  await pick().click();
  await page.getByRole("option", { name }).click();
};
const formatting = () => page.getByRole("checkbox", { name: "Formatting" });
const unsplit = () => count(".prg-diff table:not(.table-fixed)");
// What a box holds, or null when it isn't there: a probe that throws would end the walk.
// An editor's innerText, since its paragraphs are elements that textContent runs together.
const typed = box =>
  box
    .last()
    // biome-ignore lint/performance/useDomNodeTextContent: the line breaks between paragraphs are the point
    .evaluate(element => ("value" in element ? element.value : element.innerText.replace(/\n+$/, "")), null, { timeout: 500 })
    .catch(() => null);
// Empties an editor through Tiptap, which hangs itself on its element: fill("") and a select-all keypress both
// sometimes leave text behind in headless Chromium.
const clear = box => box.last().evaluate(element => element.editor.commands.clearContent(true));
const composerBox = () => page.getByRole("textbox", { name: /^Note or question about/ });
// A settled thread's box reopens it, and is named "Reopen it with a reply to Claude".
const followUp = () => page.getByRole("textbox", { name: /reply to Claude$/i });
// A 1x1 PNG, dropped as a file would be from Finder.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const dropImage = locator =>
  locator.evaluate((element, base64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], "shot.png", { type: "image/png" }));
    element.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: data }));
  }, PNG);
const threadList = () => page.getByRole("navigation", { name: "Threads with Claude" });

try {
  const made = spawnSync("python3", [join(root, "tests/fixture.py"), fx], { encoding: "utf8" });
  if (made.status) {
    throw new Error(`fixture.py failed: ${made.stderr}`);
  }
  const work = await serve("work", join(fx, "work"));
  const stack = await serve("stack", join(fx, "stack"));
  browser = await chromium.launch();
  // The test plays the session where one is needed.
  const auth = { Authorization: `Bearer ${work.token}`, "content-type": "application/json" };
  const asSession = (path, body) => fetch(`${work.origin}/api/${path}`, { method: "POST", headers: auth, body: JSON.stringify(body) });
  const said = async () => (await fetch(`${work.origin}/api/messages`, { headers: auth })).json();

  // The session lists the skills it can run as it starts the server, as SESSION.md says.
  await asSession("skills", [
    { name: "frontend-design:frontend-design", description: "Design guidance for UI" },
    { name: "simplify", description: "Review changed code for reuse" },
    { name: "receiving-code-review", description: "Weigh feedback before acting on it" },
    { name: "code-review:code-review", description: "Code review a pull request" },
    { name: "code-review", description: "Find bugs in the current diff" },
  ]);
  await open(work.link);
  // The ready check's lists are on Overview and its chips in the header on every tab, where the template has both under the header.
  const ready = await page.getByRole("region", { name: "Before you mark it ready" }).textContent();
  for (const want of [
    "Try by hand",
    "What the diff carries out (1)",
    "Not in the diff:",
    "CI annotations",
    "1 on lines this PR doesn't change",
  ]) {
    await check(`ready check has "${want}"`, async () => ready.includes(want));
  }
  await check("the description and issue sections list only where they and the diff disagree", async () => !ready.includes("In the diff:"));
  // Each row of the ready check is marked by how much it needs the reader, as its chip in the header is coloured.
  const toneOf = title =>
    page
      .getByRole("region", { name: "Before you mark it ready" })
      .locator("details[data-tone]", { hasText: title })
      .first()
      .getAttribute("data-tone");
  await check(
    "the ready check marks a failing annotation as wrong, flagged lines to look at, and what the diff carries out as settled",
    async () => [await toneOf("CI annotations"), await toneOf("Flagged lines"), await toneOf("What the diff carries out")],
    tones => tones.join() === "bad,warn,good",
  );
  await check(
    "and a step nobody has tried yet as neither",
    () => toneOf("Try by hand"),
    tone => tone === "quiet",
  );
  // What the PR does, at the level the slider picks: the product's by default, plain words at one end, the code at the other.
  const summary = page.getByRole("region", { name: "What this PR does" });
  const summaryText = () =>
    summary
      .locator("p")
      .textContent({ timeout: 500 })
      .catch(() => null);
  await check(
    "the summary opens on the first persona, Exec",
    summaryText,
    text => text === "Blog posts move to a new web address; old links stop working.",
  );
  await summary
    .getByRole("button", { name: "Product" })
    .click({ timeout: 500 })
    .catch(() => {});
  await check(
    "and Product shows the version written for product",
    summaryText,
    text => text === "Post links move from /posts to /blog, so old links stop working.",
  );
  // Each part of a summary is something to ask about, and a note on one jumps back to it in its reader's version.
  const asks = summary.locator("li[data-part] button[data-ask]");
  await summary
    .getByRole("button", { name: "QA" })
    .click({ timeout: 500 })
    .catch(() => {});
  await check(
    "each step of QA's version can be asked about",
    () => asks.count(),
    n => n === 2,
  );
  await asks
    .nth(1)
    .click({ timeout: 500 })
    .catch(() => {});
  await page
    .getByRole("textbox", { name: /^Note or question about an item of the summary for QA/ })
    .fill("And the RSS feed?", { timeout: 2000 })
    .catch(() => {});
  await page
    .getByRole("button", { name: "Add to notes", exact: true })
    .click({ timeout: 2000 })
    .catch(() => {});
  await summary.getByRole("button", { name: "Product" }).click();
  await claude("Notes");
  await panel()
    .getByRole("button", { name: /^an item of the summary for QA/ })
    .last()
    .click({ timeout: 2000 })
    .catch(() => {});
  await check(
    "a note on one of its steps jumps back to it, showing QA's version again",
    () => summary.getByRole("button", { name: "QA" }).getAttribute("aria-pressed"),
    pressed => pressed === "true",
  );
  await claude("Notes");
  await panel().locator("li", { hasText: "And the RSS feed?" }).last().getByRole("button", { name: "Delete" }).click();
  await page.keyboard.press("Escape");
  // The chips are behind the top bar's readiness pill.
  await page
    .getByRole("banner")
    .getByRole("button", { name: /before it's ready$/ })
    .click();
  const chips = () => page.getByRole("dialog").textContent();
  await check("the size chip counts the lines outside tests and names the test lines beside them", chips, text =>
    text.includes("15 lines in 4 files, plus 9 in 1 test file: fits one sitting"),
  );
  await check('the readiness pill\'s chips have "new since"', chips, text => text.includes("new since"));
  await page.getByRole("button", { name: "Open the ready check" }).click();
  await check(
    "opening the ready check closes the popover it was opened from",
    () => page.getByRole("dialog").count(),
    n => n === 0,
  );

  // Try by hand is a checklist the server keeps, and a step takes a note, here marked as a nit. Both are undone after.
  const tryBlock = page.getByRole("region", { name: "Before you mark it ready" }).locator("details", { hasText: "Try by hand" });
  const tried = () => tryBlock.locator("summary").textContent();
  await tryBlock.getByRole("checkbox").check();
  await page.reload();
  // The title starts with the words a screen reader gets for its mark.
  await check("a ticked step to try stays ticked after a reload", tried, text => text.endsWith("Try by hand (1 of 1)"));
  await tryBlock.locator("button[data-ask]").click();
  await page.getByRole("textbox", { name: /^Note or question about a thing to try by hand/ }).fill("The old link 404s.");
  await page.getByRole("button", { name: /^What the note asks for/ }).click();
  await page.getByRole("menuitem", { name: /^Nit/ }).click();
  await page.getByRole("button", { name: "Add to notes", exact: true }).click();
  await claude("Notes");
  const labelled = panel().locator("li", { hasText: "The old link 404s." }).last();
  await check("a note on a step, marked as a nit, says so in the notes", () => labelled.getByText("Nit", { exact: true }).count());
  await labelled.getByRole("button", { name: "Delete" }).click();
  await check(
    "and deleting it takes it out of the notes",
    () => labelled.count(),
    n => n === 0,
  );
  // The panel's box belongs to what it is about: Ask Claude on another thing opens that thing's own text.
  const ask = key => page.locator(`button[data-ask='${key}']`).first().click();
  await ask("try:0:0");
  await composerBox().fill("About the step.");
  await ask("claim:0:missing:0");
  await check(
    "text typed about one thing doesn't follow the panel to another",
    () => typed(composerBox()),
    text => text === "",
  );
  await composerBox().fill("About the claim.");
  await ask("try:0:0");
  await check(
    "and is there again on the way back",
    () => typed(composerBox()),
    text => text === "About the step.",
  );
  await clear(composerBox());
  await ask("claim:0:missing:0");
  await check(
    "while the other thing keeps its own",
    () => typed(composerBox()),
    text => text === "About the claim.",
  );
  await clear(composerBox());
  // Send goes to Claude while Send to Claude is ticked, and is posted for reviewers when it isn't; the tick outlasts a reload.
  const toClaude = () => page.getByRole("checkbox", { name: "Send to Claude" });
  await composerBox().fill("Posted, not asked.");
  await toClaude().uncheck();
  await composerBox().press("Shift+Enter");
  await page.reload();
  // Not the claim again: with a thread about it, its button opens the thread rather than a box.
  await ask("try:0:0");
  await check(
    "Send with Send to Claude unticked posts it for reviewers, and the tick stays off after a reload",
    async () => [(await said()).findLast(m => m.text === "Posted, not asked.")?.kind, await toClaude().isChecked()],
    ([kind, ticked]) => kind === "post" && ticked === false,
  );
  await toClaude().check();
  // A hand-edited or cut-off link with a broken escape opens the page, both as it arrives and when it is reloaded.
  await page.goto(`${new URL(page.url()).origin}/#1/guide/%E0%A4`);
  await page.reload();
  await check("a link with a broken escape in its hash still opens the page", () => page.locator("[role=tablist]").count());
  await page.evaluate(() => {
    location.hash = "#999/overview";
  });
  await check("a hash naming a layer the review doesn't hold leaves the page where it was", () =>
    page.getByRole("region", { name: "Before you mark it ready" }).count(),
  );
  // A reload puts the panel back on the review as a whole, where the checks below expect it.
  await page.reload();
  await tryBlock.getByRole("checkbox").uncheck();
  await check("and the step unticks", tried, text => text.endsWith("Try by hand (0 of 1)"));

  // The diagrams, each a card in the sections, drawn in the theme's colours; each opens full screen, where a sequence
  // diagram folds. 1, 2 and 3 are Overview, Changes by section and Changes by file.
  const showing = () =>
    page
      .getByRole("group", { name: "Show the changes" })
      .getByRole("button", { pressed: true })
      .textContent({ timeout: 500 })
      .catch(() => null);
  await page.keyboard.press("3");
  await check("3 opens the changes by file", showing, text => text === "Files");
  await page.keyboard.press("1");
  await check("1 goes back to the Overview", () => page.getByRole("region", { name: "Before you mark it ready" }).count());
  await page.keyboard.press("2");
  await check("2 opens the changes by section", showing, text => text === "Sections");
  await page.keyboard.press("3");
  const { layers: workLayers } = await (await fetch(`${work.origin}/api/review`, { headers: auth })).json();
  const workLayer = workLayers[0];
  await page.evaluate(id => {
    location.hash = `#${id}/visualize`;
  }, workLayer.id);
  await check(
    "a link to the old Visualize tab opens the sections, which draw the first diagram",
    async () => [await showing(), await count("[data-diagram='0'] .prg-diagram svg")],
    ([text, drawn]) => text === "Sections" && drawn === 1,
  );
  const actorFill = () =>
    page
      .locator("[data-diagram='0'] svg rect.actor")
      .first()
      .evaluate(node => getComputedStyle(node).fill)
      .catch(() => null);
  const lightFill = await actorFill();
  await page.getByRole("button", { name: /^Theme:/ }).click();
  const modes = page.getByRole("radiogroup", { name: "Mode" });
  await modes.getByRole("radio", { name: "Dark" }).click();
  await check("the dark theme draws the diagrams again in its colours", actorFill, fill => fill !== null && fill !== lightFill);
  await modes.getByRole("radio", { name: "Light" }).click();
  await check("and back in the light ones", actorFill, fill => fill === lightFill);
  await modes.getByRole("radio", { name: "System" }).click();
  await page.keyboard.press("Escape");
  // A diagram sits above the first shown section it covers, or above them all when it covers none that shows.
  const shownSectionIndexes = await page.locator(SECTION).evaluateAll(sections => sections.map(s => Number(s.dataset.section)));
  const homes = workLayer.diagrams.map(diagram => diagram.sections.map(n => n - 1).find(i => shownSectionIndexes.includes(i)) ?? "top");
  await check(
    "each diagram is a card drawn above the first section it covers",
    () =>
      page
        .locator("article[data-diagram]")
        .evaluateAll(cards => cards.map(card => card.closest("section[data-section]")?.dataset.section ?? "top")),
    seen => seen.length === homes.length && seen.every((home, i) => home === String(homes[i])),
  );
  const secondDiagram = workLayer.diagrams[1].title;
  await outline().getByRole("button", { name: secondDiagram, exact: true }).click();
  await check(
    "the outline names each diagram, and picking one scrolls to its card, every card drawn in place",
    async () => [
      await page.locator("article[data-diagram='1']").evaluate(card => {
        const { top } = card.getBoundingClientRect();
        return top >= 0 && top < innerHeight;
      }),
      await count("[data-diagram] .prg-diagram svg"),
      await count("[data-diagram='1'] [data-mark=changed]"),
    ],
    ([there, drawn, marked]) => there && drawn === 5 && marked === 1,
  );
  const flowCard = page.locator("[data-diagram='1']");
  const lit = () => flowCard.locator("svg[data-focus] .flowchart-link[data-lit]").count();
  await flowCard.getByRole("button", { name: "slug.ts slugify", exact: true }).click();
  await check("clicking a flowchart's node lights the one line it has, and fades the rest", lit, n => n === 1);
  await page.keyboard.press("Escape");
  await check("Escape lets it go", lit, n => n === 0);
  await flowCard.getByRole("button", { name: "posts.ts postPath", exact: true }).click();
  const partPanel = flowCard.locator("[data-part-panel]");
  await check(
    "picking a part of a diagram written as data shows what it is and its code, the changed hunk and the lines the diff leaves alone",
    async () => [
      await partPanel.getByText("Builds a post's address.").count(),
      await partPanel.getByText("changed here", { exact: true }).count(),
      await partPanel.getByText(/not changed here/).count(),
      (await partPanel.locator("pre").allTextContents()).join("\n"),
    ],
    ([explained, hunk, pinned, code]) =>
      explained === 1 && hunk === 1 && pinned === 1 && code.includes("/blog/") && code.includes("export function postPath"),
  );
  await check("and the box for a note at its foot is about that part, by name", () =>
    partPanel
      .getByRole("textbox", { name: /^Note or question about the diagram "Where slugs come from", the node "posts\.ts postPath"/ })
      .count(),
  );
  await page.keyboard.press("Escape");
  // Pointing at a part shows its card without pinning it, and it goes when the pointer leaves. A click pins it, until
  // a click between the parts.
  const postPath = flowCard.getByRole("button", { name: "posts.ts postPath", exact: true });
  await page.mouse.move(5, 5);
  await postPath.hover();
  await check(
    "pointing at a part shows its card, not pinned",
    async () => [await partPanel.count(), await partPanel.getByRole("button", { name: "Close" }).count()],
    ([shown, close]) => shown === 1 && close === 0,
  );
  await page.mouse.move(5, 5);
  await check(
    "and the card goes once the pointer leaves",
    () => partPanel.count(),
    n => n === 0,
  );
  await postPath.click();
  await page.mouse.move(5, 5);
  await check(
    "a click pins it, so it stays when the pointer leaves",
    () => partPanel.getByRole("button", { name: "Close" }).count(),
    n => n === 1,
  );
  const drawing = await flowCard.locator(".prg-diagram").boundingBox();
  await page.mouse.click(drawing.x + 3, drawing.y + 3);
  await check(
    "and a click between the parts lets it go",
    () => partPanel.count(),
    n => n === 0,
  );
  const edit = {
    diagram: "Where slugs come from",
    ops: [{ op: "set", id: "util", fields: { label: "util.ts leftovers" }, why: "renamed in the checkout" }],
  };
  const edited = spawnSync(
    "bun",
    ["scripts/diagram-edit.mjs", join(fx, "work", "diagrams.json"), "--repo", join(fx, "repo"), "--state", work.state],
    { cwd: here, encoding: "utf8", input: JSON.stringify(edit) },
  );
  await check(
    "an edit to one part of a diagram is drawn at once, with the diagram saying it was edited",
    async () => [
      edited.status,
      await flowCard.getByRole("button", { name: "util.ts leftovers", exact: true }).count(),
      await flowCard.locator("[data-edits='1']").count(),
    ],
    ([status, drawn, said]) => status === 0 && drawn === 1 && said === 1,
  );
  // Stepping through the sequence diagram written as data, which has two ways through it.
  const stepCard = page.locator("[data-diagram='2']");
  const stepBar = stepCard.locator("[data-steps]");
  const atStep = async () => [
    await stepBar.locator("[data-step]").textContent(),
    await stepCard.locator("[data-part-panel] h4").textContent(),
  ];
  await stepCard.getByRole("button", { name: "Step through" }).click();
  await check(
    "stepping through a sequence diagram starts at its first step, with that step's panel open",
    atStep,
    ([count, title]) => count === "1 / 3" && title.includes("GET /blog/slug"),
  );
  await stepBar.getByRole("button", { name: "Next" }).click();
  await stepBar.getByRole("button", { name: "Next" }).click();
  await check(
    "Next walks the branch taken, the first by default",
    atStep,
    ([count, title]) => count === "3 / 3" && title.includes("200 the post"),
  );
  await stepBar.getByRole("button", { name: "no such post" }).click();
  await check(
    "choosing the other branch follows it instead, and stands the one left back",
    async () => [
      ...(await atStep()),
      await stepCard
        .locator(".prg-diagram [data-off]")
        .evaluateAll(parts => [...new Set(parts.map(part => part.getAttribute("data-part")))].sort()),
    ],
    ([count, title, off]) => count === "2 / 3" && title.includes("no such post") && off.join() === "found,ok",
  );
  await stepBar.getByRole("button", { name: "Stop stepping" }).click();
  await check(
    "Stop stepping puts the diagram back",
    () => stepCard.locator("[data-steps], .prg-diagram [data-off]").count(),
    n => n === 0,
  );
  await page.keyboard.press("Escape");
  await check(
    "Escape lets the pinned part's card go",
    () => stepCard.locator("[data-part-panel]").count(),
    n => n === 0,
  );
  // Its case headings pick their parts, so each case folds from the − at the end of its heading.
  await stepCard.getByRole("button", { name: "Fold this section" }).first().click();
  await check(
    "a case of a diagram written as data folds from its −, and says what it holds",
    async () => [
      await stepCard.locator("text.prg-fold-count").allTextContents(),
      await stepCard.getByRole("button", { name: "Unfold this section" }).count(),
    ],
    ([counts, unfold]) => counts.join() === "1 step" && unfold === 1,
  );
  await stepCard.getByRole("button", { name: "Unfold this section" }).click();
  // The state diagram written as data: its states and transitions are parts, its start and end dots are not.
  const stateCard = page.locator("[data-diagram='3']");
  await stateCard.scrollIntoViewIfNeeded();
  await check(
    "a state diagram written as data is named as one, and its start and end dots are no part of it",
    async () => [
      await stateCard.getByText("State", { exact: true }).count(),
      await stateCard
        .locator(".prg-diagram [role=button][data-part]")
        .evaluateAll(parts => [...new Set(parts.map(part => part.getAttribute("data-part")))].sort().join()),
      await stateCard.locator(".prg-diagram g.node").count(),
    ],
    // Only the two dots are still mermaid's own nodes: the page has taken the three states over.
    ([named, parts, nodes]) => named === 1 && parts === "fails,followed,lost,resolves,shown" && nodes === 2,
  );
  await stateCard.getByRole("button", { name: "Link followed → Post shown: starts with /blog" }).click();
  const movePanel = stateCard.locator("[data-part-panel]");
  await check(
    "picking a transition shows what it is and the code that makes it",
    async () => [
      Number((await movePanel.getAttribute("aria-label"))?.startsWith("Transition: Link followed → Post shown")),
      await movePanel.getByText("Only the new prefix resolves.").count(),
      await movePanel.getByText("changed here", { exact: true }).count(),
    ],
    seen => seen.join() === "1,1,1",
  );
  await stateCard.getByRole("button", { name: "Post shown", exact: true }).click();
  await check(
    "lines linked at a commit that the diff adds are said to be changed here, not left alone",
    async () => [
      await movePanel.getByText(/^changed here, at [0-9a-f]{7}$/).count(),
      await movePanel.getByText(/not changed here/).count(),
    ],
    seen => seen.join() === "1,0",
  );
  await movePanel.getByRole("button", { name: "Close" }).click();
  // Class and ER diagrams are mermaid's own drawings, with each box and line a part, a line with no words on it too.
  const partsIn = card =>
    card
      .locator(".prg-diagram [role=button][data-part]")
      .evaluateAll(parts => [...new Set(parts.map(part => part.getAttribute("data-part")))].sort().join());
  const classCard = page.locator("[data-diagram='4']");
  await classCard.scrollIntoViewIfNeeded();
  await check(
    "a class diagram written as data has each class and relation as a part, one with no label included",
    async () => [await classCard.getByText("Class", { exact: true }).count(), await partsIn(classCard)],
    ([named, parts]) => named === 1 && parts === "calls,posts,slug,used_util,util",
  );
  // A line has a wide unseen copy over it to take the mouse, so it is picked here from the keyboard.
  await classCard.getByRole("button", { name: "posts uses util" }).focus();
  await page.keyboard.press("Enter");
  const classPanel = classCard.locator("[data-part-panel]");
  await check(
    "picking a relation shows it, with its mark",
    async () => [await classPanel.getAttribute("aria-label"), await classPanel.getByText("Removed", { exact: true }).count()],
    ([named, mark]) => named === "Relation: posts uses util" && mark === 1,
  );
  await classPanel.getByRole("button", { name: "Close" }).click();
  // And back from the code: a hunk's bar names the diagram parts that stand for it. No part is picked beforehand.
  const pickedBefore = await count("[data-part-panel]");
  const toDiagram = page.getByRole("button", { name: /^In (a diagram|diagrams)/ }).first();
  await toDiagram.click();
  await page
    .getByRole("menuitem")
    .first()
    .click({ timeout: 2000 })
    .catch(() => {});
  await check(
    "a hunk's bar leads to a diagram part that stands for it, and picks it",
    async () => [pickedBefore, await count("[data-diagram] [data-part-panel]")],
    ([before, after]) => before === 0 && after >= 1,
  );
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Open Opening a post full screen" }).click();
  const viewer = page.locator("[data-viewer]");
  const drawnHeight = () =>
    viewer
      .locator(".prg-diagram svg")
      .evaluate(svg => Number(svg.getAttribute("viewBox").split(/[\s,]+/)[3]))
      .catch(() => null);
  await check(
    "a diagram opens full screen",
    () => viewer.locator(".prg-diagram svg").count(),
    n => n === 1,
  );
  const full = await drawnHeight();
  // alt and loop by their tags and headings, and the else on its own; a wrapped heading is one button.
  await check(
    "its blocks and sections fold from their headings",
    () => viewer.locator("text.prg-fold[role=button]").count(),
    n => n === 5,
  );
  await viewer.getByRole("button", { name: "Fold all", exact: true }).click();
  await check("Fold all shrinks it to its headings", drawnHeight, height => height !== null && height < full);
  await check(
    "each saying what it holds",
    () => viewer.locator("text.prg-fold-count").allTextContents(),
    texts => texts.join() === "2 cases,2 steps",
  );
  await viewer.getByRole("button", { name: "Unfold all", exact: true }).click();
  await check("Unfold all draws it whole again", drawnHeight, height => height === full);
  await viewer.getByRole("button", { name: "Fold this section" }).nth(1).click();
  await check("an else section folds by itself", drawnHeight, height => height !== null && height < full);
  await page.keyboard.press("ArrowRight");
  await check(
    "→ steps to the next diagram",
    () => viewer.locator("[data-count]").textContent(),
    text => text === "2 / 5",
  );
  const marked = () =>
    viewer.evaluate(dialog =>
      ["added", "changed", "removed"].map(mark => {
        const shape = dialog.querySelector(`[data-mark=${mark}] :is(rect, path)`);
        return shape && getComputedStyle(shape).fill;
      }),
    );
  await check(
    "whose added, changed and removed parts each take a colour of their own",
    marked,
    fills => fills.every(Boolean) && new Set(fills).size === 3,
  );
  for (let at = 0; at < 4; at++) {
    await page.keyboard.press("ArrowRight");
  }
  await check(
    "and → past the last wraps round to the first",
    () => viewer.locator("[data-count]").textContent(),
    text => text === "1 / 5",
  );
  await page.keyboard.press("Escape");
  await check(
    "Escape closes it",
    () => viewer.count(),
    n => n === 0,
  );

  // The template is one page; here the sections are the Changes tab, shown by section.
  await tab("Sections");
  await page.waitForSelector(SECTION);
  // A jump lights up the rows it lands on, with a bar down their edge, rather than outlining the file's card. A
  // section's text is in the outline, opened under the section in view.
  await outline().locator("a[href^='#f']").first().click();
  await check(
    "a link in a section's text lights up rows, not the card",
    () => page.locator("[data-flash]").evaluateAll(marked => marked.map(element => element.tagName).join()),
    tags => tags !== "" && tags.split(",").every(tag => tag === "TBODY" || tag === "TR"),
  );
  await check(
    "two sections, with the formatting one hidden",
    () => count(SECTION),
    n => n === 2,
  );
  await check(
    "formatting lines inside a hunk show once, as context",
    () => count(NOISE),
    n => n === 0,
  );
  await formatting().check();
  await check(
    "the formatting switch shows them, dimmed, and their section",
    () => Promise.all([count(SECTION), count(NOISE)]),
    ([sections, noise]) => sections === 3 && noise > 0,
  );
  await formatting().uncheck();
  await check(
    "and hides them again",
    () => Promise.all([count(SECTION), count(NOISE)]),
    ([sections, noise]) => sections === 2 && noise === 0,
  );
  await check(
    "a moved block shows where it went and where it came from",
    () => page.locator(".prg-diff tr", { hasText: MOVE_ROW }).count(),
    n => n === 2,
  );
  await check(
    "the moved copy is marked line by line",
    () => count(".prg-diff tr:has(> td.bg-primary\\/8)"),
    n => n === 6,
  );
  const annotation = page.locator(".prg-diff tr", { hasText: "Unexpected string concatenation." });
  await check(
    "the CI annotation on a changed line sits under it",
    async () => {
      const n = await annotation.count();
      return n === 1 ? await annotation.evaluate(row => Boolean(row.previousElementSibling?.querySelector("td[data-line='R4']"))) : n;
    },
    seen => seen === true,
  );

  await pick().click();
  const options = await page.getByRole("option").allInnerTexts();
  await page.keyboard.press("Escape");
  await check(
    "the filter lists the last pass and the four commits that own hunks",
    async () => options,
    list => list.length === 6 && list[1].startsWith("New since"),
  );
  await check(
    "a commit in the filter shows its size and how much of the diff is its",
    async () => options[3],
    text => /\+\d+ −\d+/.test(text) && /\d+ hunks? in \d+ files?/.test(text),
  );
  await choose(/^New since/);
  await check(
    "since the last pass, only the file that changed shows, in its section",
    () => Promise.all([count(CARD), count(SECTION)]),
    ([cards, sections]) => cards === 1 && sections === 1,
  );
  // The second commit: the options are everything, the last pass, then the commits.
  await pick().click();
  await page.getByRole("option").nth(3).click();
  await check(
    "one commit shows only its file",
    async () => [await count(CARD), await page.locator(`${CARD} header span.font-semibold`).allInnerTexts()],
    ([cards, names]) => cards === 1 && names[0] === "posts.ts",
  );
  await page.getByRole("button", { name: "Show everything" }).click();
  const primary = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--primary"));
  const own = await primary();
  await page.getByRole("button", { name: /^Theme: / }).click();
  await page.getByRole("radio", { name: "Twitter" }).click();
  await check(
    "the theme menu lists the palettes under the modes, and picking one recolours the page",
    async () => (await primary()) !== own,
  );
  await page.getByRole("radio", { name: "Modern Minimal" }).click();
  await check("picking Modern Minimal again puts the page's own colours back", async () => (await primary()) === own);
  await page.keyboard.press("Escape");
  await page.keyboard.press("u");
  await page.getByRole("textbox", { name: "Identifier to search for" }).fill("slugify");
  await page.keyboard.press("Enter");
  await check("u asks where a name is used and lists the lines that use it", () =>
    page.getByRole("dialog", { name: "Where is it used?" }).locator("ul li").count(),
  );
  await page.keyboard.press("Escape");
  await check(
    "Show everything brings every card back",
    () => count(CARD),
    n => n === 5,
  );
  // highlight.js is bundled, so this always runs. Changed words split a token into pieces, so it counts at least one.
  const bru = page.locator(CARD, { hasText: "get-post.bru" }).locator("td.bg-diff-add[data-ident]", { hasText: "Hello World" });
  // Code is coloured once its card nears the view, and the diagrams above have pushed this one down.
  await bru.first().scrollIntoViewIfNeeded();
  await check(
    "a .bru test line is highlighted as JavaScript",
    () => bru.locator(".hljs-string").count(),
    n => n >= 1,
  );

  const line = page.locator("td[data-ln][id$='-R5']").first();
  await line.hover();
  await line.getByRole("button", { name: "Note on line 5" }).hover();
  await page.mouse.down();
  // posts.ts ends at line 5, so the drag runs up.
  await page.locator(`[id='${(await line.getAttribute("id")).replace(/R5$/, "R3")}']`).hover();
  await page.mouse.up();
  await check(
    "a drag from a line's + across two more lines opens a note on all three",
    () =>
      composerBox()
        .getAttribute("aria-label", { timeout: 500 })
        .catch(() => null),
    label => label?.endsWith(":R3-R5"),
  );
  await line.hover();
  await line.getByRole("button", { name: "Note on line 5" }).click();
  await page.getByRole("textbox", { name: /^Note or question about/ }).fill("Why /blog and not /posts?");
  await page.getByRole("button", { name: "Add to notes", exact: true }).click();
  // A note is a draft held by the server until sent, where the template keeps it in the browser.
  await check(
    "a note shows under its line",
    () => count(NOTE),
    n => n === 1,
  );

  await claude("Threads");
  await allThreads();
  await panel().getByRole("button", { name: "Ask Claude about the review as a whole" }).click();
  // The owner's chat box offers the skills the session listed after /.
  const askBox = page.getByRole("textbox", { name: "Ask Claude about this review" });
  await askBox.pressSequentially("/rev");
  await check(
    "/ lists the skills the session can run, matching names first, the shorter first, then descriptions",
    () => page.getByRole("listbox", { name: "Skills" }).getByRole("option").allInnerTexts(),
    options =>
      options.length === 4 &&
      options[0].startsWith("/code-review\n") &&
      options[1].startsWith("/code-review:code-review") &&
      options[2].startsWith("/receiving-code-review") &&
      options[3].startsWith("/simplify"),
  );
  await page.keyboard.press("Enter");
  await check(
    "and a pick writes it into the message",
    () => typed(askBox),
    text => text?.trim() === "/code-review",
  );
  await clear(askBox);
  await dropImage(page.getByRole("textbox", { name: "Ask Claude about this review" }));
  await check(
    "a screenshot dropped into the chat box waits there to be sent",
    () => count("button[aria-label='Remove this screenshot']"),
    n => n === 1,
  );
  await page.getByRole("textbox", { name: "Ask Claude about this review" }).fill("Is this safe to merge?");
  await page.keyboard.press("Enter");
  await check(
    "and is sent with the message, which shows it",
    () => page.locator("img[alt='Attached screenshot']").evaluateAll(images => images.map(image => image.naturalWidth)),
    widths => widths.length === 1 && widths[0] === 1,
  );
  await allThreads();
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click();
  await page.getByRole("button", { name: "Archive this thread" }).click();
  await check(
    "archiving a thread moves it to the Archived list",
    () => threadList().locator("summary").textContent(),
    text => text === "Archived (1)",
  );
  await threadList().locator("summary").click();
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click();
  await page.getByRole("button", { name: "Unarchive this thread" }).click();
  await check(
    "and unarchiving brings it back",
    () => threadList().locator("summary").count(),
    n => n === 0,
  );
  await allThreads();
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
  await check(
    "a thread archives from its row's context menu, without being opened",
    () => threadList().locator("summary").textContent(),
    text => text === "Archived (1)",
  );
  await threadList().locator("summary").click();
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Unarchive" }).click();
  await check(
    "and comes back from it too",
    () => threadList().locator("summary").count(),
    n => n === 0,
  );
  await page.keyboard.press("Escape");

  // A review asked for from the page. The test plays the session: it hands back two findings and a recommendation.
  await tab("Overview");
  await check(
    "the review button stays an outline until the reader's own pass",
    () => page.getByRole("button", { name: "Claude Review" }).getAttribute("class"),
    classes => !classes.includes("bg-primary "),
  );
  await page.getByRole("button", { name: "Review effort" }).click();
  const efforts = await page.getByRole("menuitem").allInnerTexts();
  await check(
    "the menu joined to the review button offers low to xhigh",
    async () => efforts.join(),
    list => list === "low,medium,high,xhigh",
  );
  await page.getByRole("menuitem", { name: "xhigh", exact: true }).click();
  const running = page.getByRole("button", { name: /Review \d+ running/ });
  await check("asking for a review shows it running", () => running.count());
  const reviewNo = Number((await running.textContent()).match(/\d+/)[0]);
  await asSession(`reviews/${reviewNo}/findings`, {
    findings: [
      {
        file: "src/posts.ts",
        line: 4,
        summary: "The prefix is hard-coded.",
        failure_scenario: "A site under /news links to /blog.",
        recommended: true,
      },
      { file: "src/slug.ts", line: 2, summary: "An empty title gives an empty slug." },
      {
        file: "src/posts.ts",
        line: 4,
        summary: "The slug isn't escaped.",
        recommended: true,
        patch: "-  return prefix + slugify(title);\n+  return prefix + encodeURIComponent(slugify(title));",
      },
    ],
  });
  const messages = await (await fetch(`${work.origin}/api/messages`, { headers: auth })).json();
  const asked = messages.find(m => m.review?.n === reviewNo && m.from === "user");
  await asSession("activity", { replyTo: asked.id, text: "Reading the diff" });
  await asSession("activity", { replyTo: asked.id, text: "Checking the callers" });
  await asSession("replies", { replyTo: asked.id, state: "answered", text: "Act on the first; the second is a nit." });
  const found = page.locator("details", { hasText: "Claude's review (3)" });
  await check(
    "the findings and Claude's recommendation show on the Overview",
    () => found.textContent(),
    text => ["Act on this", "The prefix is hard-coded.", "An empty title", "Act on the first"].every(part => text?.includes(part)),
  );
  await check("the button is free again once Claude has answered", () => page.getByRole("button", { name: "Claude Review" }).isEnabled());
  await claude("Threads");
  await allThreads();
  const newest = panel().getByRole("button", { name: /^Claude: Act on the first/ });
  await check("Claude's newest answer shows at the top of the Claude panel", () => newest.count());
  await newest.click();
  await page.getByText("Act on the first; the second is a nit.").first().waitFor();
  await allThreads();
  await check(
    "and leaves it once its thread has been on screen",
    () =>
      panel()
        .getByRole("button", { name: /^Claude: / })
        .count(),
    n => n === 0,
  );
  await threadList()
    .locator("button", { hasText: asked.text.split("\n")[0].slice(0, 30) })
    .first()
    .click();
  const steps = page.getByRole("button", { name: "2 steps Claude took" });
  await check("the steps Claude took fold into a line under the request", () => steps.count());
  await steps.click();
  await check("and open to show each one", () => page.getByText("Checking the callers", { exact: true }).count());
  // Claude asks a question with choices; the pick goes back as a follow-up.
  await asSession("replies", {
    replyTo: asked.id,
    text: "One thing first.",
    ask: [{ question: "Fix both?", options: ["Both", "Only the first"] }],
  });
  await page.getByRole("radio", { name: "Only the first" }).check();
  await page
    .locator("form", { has: page.getByRole("radio", { name: "Only the first" }) })
    .getByRole("button", { name: "Answer", exact: true })
    .click();
  await check(
    "a question's answer goes back to the thread as the user's follow-up",
    async () => (await (await fetch(`${work.origin}/api/messages`, { headers: auth })).json()).at(-1),
    last => last?.from === "user" && last.text === "Only the first" && last.replyTo === asked.id,
  );
  await check(
    "and the question leaves once it is answered",
    () => page.getByRole("radio", { name: "Only the first" }).count(),
    n => n === 0,
  );
  await page.keyboard.press("Escape");
  await found.getByRole("button", { name: "Open this finding's thread" }).first().click();
  await page.getByRole("button", { name: "Fix this", exact: true }).click();
  await check("Fix this sends a follow-up on the finding", () => page.getByText("Fix this.", { exact: true }).count());
  // Where the findings stand: the recommended one not yet asked about goes in one press, and a dismissal says why.
  await page.keyboard.press("Escape");
  await check(
    "the review counts its findings by where they stand",
    () => found.textContent(),
    text => text?.includes("3 open") && text.includes("Fix recommended (1)"),
  );
  await found.getByRole("button", { name: "Fix recommended (1)" }).click();
  const finding = async summary =>
    (await (await fetch(`${work.origin}/api/messages`, { headers: auth })).json()).find(m => m.text.startsWith(summary));
  const unescaped = await finding("The slug isn't escaped.");
  await check(
    "Fix recommended asks for each open recommended finding at once",
    async () => (await (await fetch(`${work.origin}/api/messages`, { headers: auth })).json()).at(-1),
    last => last?.text === "Fix this." && last.replyTo === unescaped.id,
  );
  await asSession("replies", { replyTo: unescaped.id, state: "done", text: "Escaped it." });
  await found.getByRole("button", { name: "Open this finding's thread" }).last().click();
  const patch = page.locator("figure", { hasText: "Proposed patch" });
  await check(
    "a finding shows the patch Claude proposes, coloured as the file's code",
    async () => (await patch.locator(".hljs-keyword").count()) > 0 && (await patch.locator("pre > span").first().textContent()),
    first => first === "-  return prefix + slugify(title);",
  );
  await page.keyboard.press("Escape");
  await found.getByRole("button", { name: "Open this finding's thread" }).nth(1).click();
  await page.getByRole("button", { name: "Dismiss" }).click();
  await page.getByRole("menuitem", { name: "False positive" }).click();
  await check(
    "a dismissed finding stays in the review with its reason",
    () => found.textContent(),
    text => text?.includes("1 open, 1 fixed, 1 dismissed") && text.includes("Dismissed: false positive"),
  );
  // A rebuild at a new head sends the open finding back to Claude. An answer that it still holds settles nothing, so
  // the finding can still be fixed or dismissed; one Claude declines is no longer open.
  await page.keyboard.press("Escape");
  const git = (...args) => spawnSync("git", ["-C", join(fx, "repo"), ...args], { encoding: "utf8" }).stdout.trim();
  git("commit", "-q", "--allow-empty", "-m", "an empty commit, for a new head");
  const newHead = git("rev-parse", "HEAD");
  const hunksFile = join(fx, "work", "hunks.json");
  const hunks = JSON.parse(readFileSync(hunksFile, "utf8"));
  writeFileSync(hunksFile, JSON.stringify({ ...hunks, meta: { ...hunks.meta, headSha: newHead } }));
  await asSession("reload", {});
  await check(
    "a rebuild at a new head sends the open finding back to Claude",
    async () => (await finding("The prefix is hard-coded.")).review.seen,
    seen => seen === newHead,
  );
  const hardcoded = await finding("The prefix is hard-coded.");
  await asSession("replies", { replyTo: hardcoded.id, text: "It still holds: the prefix is still hard-coded." });
  await found.getByRole("button", { name: "Open this finding's thread" }).first().click();
  await check(
    "a finding Claude says still holds keeps Fix this and Dismiss",
    () =>
      Promise.all([
        page.getByRole("button", { name: "Fix this", exact: true }).count(),
        page.getByRole("button", { name: "Dismiss" }).count(),
      ]),
    ([fix, dismiss]) => fix === 1 && dismiss === 1,
  );
  await check(
    "and still counts for Fix recommended",
    () => found.textContent(),
    text => text?.includes("Fix recommended (1)"),
  );
  await panel().getByRole("button", { name: "All threads" }).click();
  const findingRow = threadList().getByRole("button", { name: /The prefix is hard-coded/ });
  await findingRow.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Fix this" }).click();
  await check(
    "Fix this in a finding's context menu asks for it, without opening the thread",
    async () => [(await said()).at(-1), await findingRow.count()],
    ([last, listed]) => last?.text === "Fix this." && last.replyTo === hardcoded.id && listed === 1,
  );
  await findingRow.click({ button: "right" });
  await check(
    "and the menu stops offering it while Claude has it",
    () => page.getByRole("menuitem").allInnerTexts(),
    items => items.includes("Archive") && !items.includes("Fix this") && !items.includes("Dismiss"),
  );
  await page.keyboard.press("Escape");
  await asSession("replies", { replyTo: hardcoded.id, state: "declined", text: "Left as it is: the prefix lives in one place." });
  await check(
    "a finding Claude declines is no longer open or one to act on",
    () => found.textContent(),
    text => text?.includes("1 fixed, 1 declined, 1 dismissed") && !text.includes("Act on this"),
  );
  await claude("Threads");
  await allThreads();
  await page.getByRole("button", { name: `Archive every thread of review ${reviewNo}` }).click();
  await check(
    "archiving a review puts all of its threads away",
    () => found.count(),
    n => n === 0,
  );
  // Claude settles a thread while a follow-up is half typed: the text stays, through the panel closing and a look at the notes.
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click();
  await panel().getByRole("button", { name: "Reply", exact: true }).click();
  await followUp().last().fill("And is it safe to dep");
  const safe = (await said()).find(m => m.text === "Is this safe to merge?");
  await asSession("replies", { replyTo: safe.id, state: "answered", text: "Yes, once CI is green." });
  await check(
    "Claude settling a thread leaves a half-typed follow-up in its box",
    async () => [await page.getByText("Yes, once CI is green.").count(), await typed(followUp())],
    ([answer, text]) => answer > 0 && text === "And is it safe to dep",
  );
  await page.keyboard.press("Escape");
  await claude("Threads");
  await check(
    "it is still there after the panel closes and opens",
    () => typed(followUp()),
    text => text === "And is it safe to dep",
  );
  await claude("Notes");
  await claude("Threads");
  await check(
    "and after a look at the notes",
    () => typed(followUp()),
    text => text === "And is it safe to dep",
  );
  // The follow-up box formats markdown as it is typed: Shift+Enter starts a line, a fence and a language then Enter start a code block, in which
  // Enter is a new line, and ⌘↵ sends from anywhere.
  await clear(followUp().last());
  await followUp().last().pressSequentially("Try _this_ first");
  await followUp().last().press("Shift+Enter");
  await followUp().last().pressSequentially("```ts");
  await followUp().last().press("Enter");
  await followUp().last().pressSequentially("const a = 1");
  await followUp().last().press("Enter");
  await followUp().last().pressSequentially("export { a }");
  await check(
    "the follow-up box shows emphasis and a code block as they are typed, and Enter in the block doesn't send",
    async () => [
      await followUp().last().locator("em").count(),
      await followUp()
        .last()
        .locator("pre")
        .textContent()
        .catch(() => null),
    ],
    ([em, code]) => em === 1 && code === "const a = 1\nexport { a }",
  );
  await followUp().last().press("ControlOrMeta+Enter");
  await check(
    "and what is sent is markdown, which the thread shows formatted, its code coloured",
    async () => [
      (await said()).findLast(m => m.text.includes("export { a }"))?.text,
      await page.locator(".prg-chat em, [role=dialog] em, em").filter({ hasText: "this" }).count(),
      await page.locator("pre", { hasText: "export { a }" }).locator(".hljs-keyword").count(),
    ],
    ([sent, em, pre]) => sent === "Try *this* first\n\n```ts\nconst a = 1\nexport { a }\n```" && em > 0 && pre > 0,
  );
  // Keys that land as the page redraws for the last one: the second as Send comes on, then a third with the send key right behind it.
  await page.waitForFunction(box => box.editor.isEmpty, await followUp().last().elementHandle());
  await followUp()
    .last()
    .evaluate(async box => {
      const { editor } = box;
      const type = text => editor.view.dispatch(editor.state.tr.insertText(text));
      editor.commands.setCodeBlock({ language: "ts" });
      const redrawn = new Promise(done => {
        const watch = new MutationObserver(() => {
          watch.disconnect();
          type("b");
          done();
        });
        watch.observe(box.closest("form"), { subtree: true, attributeFilter: ["disabled"] });
      });
      type("a");
      await redrawn;
      await new Promise(done => setTimeout(done, 200));
      type("c");
      const mac = navigator.platform.startsWith("Mac");
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", ctrlKey: !mac, metaKey: mac, bubbles: true, cancelable: true }));
    });
  await check(
    "fast typing in a code block stays in it, and is all there in what is sent",
    async () => (await said()).at(-1)?.text,
    text => text === "```ts\nabc\n```",
  );
  await page.keyboard.press("Escape");

  // Rebuild at the top asks the session as a chat thread, which the button opens until the session settles it.
  await page.getByRole("button", { name: "Rebuild the guide", exact: true }).click();
  const rebuild = async () => (await said()).find(m => m.text.startsWith("Rebuild the guide"));
  await check(
    "Rebuild asks the session, and with none listening says the request is waiting rather than spinning",
    async () => [Boolean(await rebuild()), await page.getByRole("button", { name: "Rebuild the guide (waiting for a session)" }).count()],
    ([asked, busy]) => asked && busy === 1,
  );
  await asSession("replies", { replyTo: (await rebuild()).id, state: "done", text: "Rebuilt: unchanged." });
  await check(
    "and goes back to Rebuild once the session has done it",
    () => page.getByRole("button", { name: "Rebuild the guide", exact: true }).count(),
    n => n === 1,
  );
  await page.keyboard.press("Escape");
  await tab("Sections");
  await page.waitForSelector(SECTION);
  // A diagram's own check button asks the session about that diagram alone, as a thread on it.
  const checkCard = page.locator("[data-diagram='3']");
  await checkCard.getByRole("button", { name: "Check this diagram against the code" }).click();
  const checking = async () => (await said()).find(m => m.text.startsWith("Check this diagram"));
  await check(
    "Check on a diagram asks the session to check that diagram, and the button then leads to the request",
    async () => [(await checking())?.anchor, await checkCard.getByRole("button", { name: "A check is waiting; open its thread" }).count()],
    ([anchor, waiting]) => anchor?.kind === "diagram" && anchor.index === 3 && waiting === 1,
  );
  await asSession("replies", { replyTo: (await checking()).id, state: "done", text: "Checked: nothing to fix." });
  await check(
    "and is the check button again once the session has answered",
    () => checkCard.getByRole("button", { name: "Check this diagram against the code" }).count(),
    n => n === 1,
  );
  await page.keyboard.press("Escape");

  // The checkout moves on from what was reviewed: one line changed, one added. Each place gets its own preview.
  const posts = join(fx, "repo", "src/posts.ts");
  writeFileSync(posts, `${readFileSync(posts, "utf8").replace("/blog/", "/journal/")}// fixed by the walk\n`);
  await page.reload();
  await page.waitForSelector(SECTION);
  await check(
    "each place the checkout differs gets a preview button on its first line",
    () =>
      page
        .getByRole("button", { name: /^Preview the local code at line/ })
        .evaluateAll(buttons => buttons.map(b => b.getAttribute("aria-label").split(" ").at(-1))),
    lines => lines.join() === "4,5",
  );
  // The reviewed line 4 of posts.ts, as drawn: one code cell while it shows, none while a preview stands in for it.
  const reviewedLine4 = () =>
    page
      .locator(CARD)
      .filter({ has: page.locator("header span.font-semibold", { hasText: /^posts\.ts$/ }) })
      .locator("td[data-line='R4'][data-ident]")
      .count();
  await page.getByRole("button", { name: "Preview the local code at line 4" }).click();
  await check(
    "previewing swaps the checkout's line in for the reviewed one, in its place",
    async () => ({
      local: await page.locator("tr[data-local]").allInnerTexts(),
      reviewed: await reviewedLine4(),
      afterHidden: await page
        .locator("tr[data-local]")
        .first()
        .evaluate(row => row.previousElementSibling?.classList.contains("hidden") ?? false)
        .catch(() => false),
    }),
    seen => seen.local.length === 1 && seen.local[0].includes("/journal/") && seen.reviewed === 0 && seen.afterHidden,
  );
  await page.getByRole("button", { name: "Show the code as reviewed" }).click();
  await check(
    "and its button puts the reviewed line back",
    () => Promise.all([count("tr[data-local]"), reviewedLine4()]),
    ([local, reviewed]) => local === 0 && reviewed === 1,
  );
  await page.getByRole("button", { name: "Preview the local code at line 4" }).click();
  await page.getByRole("button", { name: "Revert this change in your checkout" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Revert", exact: true }).click();
  await check(
    "reverting one place puts the reviewed code back in the checkout and leaves the other edit alone",
    async () => ({
      text: readFileSync(posts, "utf8"),
      buttons: await page
        .getByRole("button", { name: /^Preview the local code at line/ })
        .evaluateAll(buttons => buttons.map(b => b.getAttribute("aria-label").split(" ").at(-1))),
    }),
    seen =>
      seen.text.includes("/blog/") &&
      !seen.text.includes("/journal/") &&
      seen.text.includes("// fixed by the walk") &&
      seen.buttons.join() === "5",
  );

  await page.getByRole("button", { name: "Split", exact: true }).click();
  await check("split view draws every diff in two halves", unsplit, n => n === 0);
  await check(
    "the note finds its line again after the redraw",
    () =>
      page
        .locator(`.prg-diff tr:has(${NOTE_ID})`)
        .evaluateAll(rows => rows.map(r => Boolean(r.previousElementSibling?.querySelector("td[data-line='R5']")))),
    rows => rows.length === 1 && rows[0],
  );
  await check("a removed and an added line share a row", () =>
    page
      .locator(".prg-diff tr")
      .evaluateAll(rows => rows.some(r => r.querySelector("td.bg-diff-del") && r.querySelector("td.bg-diff-add"))),
  );
  const removed = () => count(".prg-diff td.bg-diff-del[data-ident]");
  const before = await removed();
  await page.locator(".prg-diff tr", { hasText: MOVE_ROW }).getByRole("button", { name: "Show them" }).first().click();
  await check(
    "the moved-away lines open from their pointer",
    async () => (await removed()) - before,
    n => n === 6,
  );

  await page.locator("input[data-tick='card']").first().check();
  await page.reload();
  await page.waitForSelector(SECTION);
  await check("a tick survives a reload", () => page.locator("input[data-tick='card']").first().isChecked());
  await check("the layout choice survives a reload", unsplit, n => n === 0);
  await page.close();
  // A new page here is a new browser profile, as another device would be.
  await open(work.link);
  await tab("Sections");
  await page.waitForSelector(SECTION);
  await check("a tick shows in another browser", () => page.locator("input[data-tick='card']").first().isChecked());
  // A tick this browser kept before the server did goes up on the next load.
  const [kept] = await (await fetch(`${work.origin}/api/ticks`, { headers: { Authorization: `Bearer ${work.token}` } })).json();
  await page.locator("input[data-tick='card']").first().uncheck();
  await page.evaluate(key => localStorage.setItem(key, "1"), kept);
  await page.reload();
  await page.waitForSelector(SECTION);
  await check(
    "a tick kept in the browser moves to the server",
    async () => [
      await page.locator("input[data-tick='card']").first().isChecked(),
      await page.evaluate(key => localStorage.getItem(key), kept),
    ],
    ([ticked, local]) => ticked && local === null,
  );
  // A tick whose code has since been rewritten: the card says so and marks the hunk that is new.
  const reviewed = await fetch(`${work.origin}/api/review`, { headers: { Authorization: `Bearer ${work.token}` } });
  const rewritten = (await reviewed.json()).layers[0].files.find(file => file.hunks.some(hunk => hunk.fresh));
  const stale = `${kept.split(":").slice(0, 3).join(":")}:${rewritten.path}:a-signature-the-diff-no-longer-has`;
  await page.evaluate(key => localStorage.setItem(key, "1"), stale);
  await page.reload();
  await page.waitForSelector(SECTION);
  await check(
    "a card ticked before its code changed says so",
    () => page.locator(CARD, { hasText: "changed since you ticked" }).locator("header span.font-semibold").allInnerTexts(),
    names => names.length > 0 && names.every(name => rewritten.path.endsWith(name)),
  );
  await page.close();
  console.log("page ok");

  // The same person on a second page is not shown to themselves. A guest can't reach a tunnel host from here, so one
  // is faked at the presence endpoint and the walk checks how the page draws and uses it.
  await open(work.link);
  await tab("Sections");
  await page.waitForSelector(SECTION);
  const other = await ownerPage(work.link);
  const second = other.tab;
  await second.goto(other.url);
  await second.getByRole("banner").waitFor();
  await page.waitForTimeout(1200);
  await check(
    "the same person on two pages shows no avatar",
    () => count("[data-presence]"),
    n => n === 0,
  );
  await second.close();
  const { layers } = await (await fetch(`${work.origin}/api/review`, { headers: { Authorization: `Bearer ${work.token}` } })).json();
  const guest = { id: 2, login: "gus", name: null, avatar: "https://avatars.githubusercontent.com/u/2" };
  const entry = {
    person: guest,
    role: "guest",
    layer: layers[0].id,
    tab: "guide",
    section: 1,
    hidden: false,
    since: new Date().toISOString(),
  };
  const dot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAHuJ5PwAAAABJRU5ErkJggg==", "base64");
  await page.route("**/api/github/avatar/gus", route => route.fulfill({ body: dot, contentType: "image/png" }));
  await page.route("**/api/presence", route => route.fulfill({ json: [entry] }));
  await page.reload();
  await page.waitForSelector(SECTION);
  const rail = outline().getByRole("list", { name: "Sections" });
  await check(
    "the outline shows the guest beside their section",
    () => rail.locator("button[aria-label^='02'] [data-presence=gus]").count(),
    n => n === 1,
  );
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await rail.locator("[data-presence=gus]").click();
  await check(
    "clicking the guest lands on their section",
    () => page.evaluate(() => window.scrollY),
    y => y > 0,
  );
  // Each diagram is in the outline where the page draws it, above its section, and a click there scrolls to it.
  await check(
    "the outline lists a diagram just above the section the page draws it above",
    () => rail.evaluate(list => [...list.querySelectorAll(":scope > li")].map(item => item.textContent.trim())),
    rows => rows.indexOf("Post modules") >= 0 && rows.indexOf("Post modules") < rows.findIndex(row => row.startsWith("01")),
  );
  await page.evaluate(() => window.scrollTo({ top: document.body.scrollHeight }));
  await rail.getByRole("button", { name: "Post modules" }).click();
  await check(
    "and clicking it scrolls to the diagram",
    () => page.locator("article[data-diagram]", { hasText: "Post modules" }).evaluate(card => card.getBoundingClientRect().top),
    top => top >= 0 && top < 300,
  );
  // The outline's right edge drags to a new width, which a reload keeps; a double click puts the width back.
  const outlineWidth = () => outline().evaluate(nav => Math.round(nav.getBoundingClientRect().width));
  const narrow = await outlineWidth();
  const edge = await page.getByRole("separator", { name: "Outline width" }).boundingBox();
  await page.mouse.move(edge.x + edge.width / 2, edge.y + 200);
  await page.mouse.down();
  await page.mouse.move(edge.x + edge.width / 2 + 120, edge.y + 200, { steps: 5 });
  await page.mouse.up();
  await page.reload();
  await page.waitForSelector(SECTION);
  await check("dragging the outline's edge widens it, and the width outlasts a reload", outlineWidth, width => width >= narrow + 100);
  await page.getByRole("separator", { name: "Outline width" }).dblclick();
  await check("and a double click on the edge puts it back", outlineWidth, width => Math.abs(width - narrow) <= 2);
  await page.close();

  // Sharing, from the owner's side, on the stack, which is the review that knows its repo. The tunnel is a fake.
  await open(stack.link);
  await page.getByRole("button", { name: "Share", exact: true }).click();
  await page.getByRole("button", { name: "Start sharing" }).click();
  await check(
    "Share shows a link ending in the guest code",
    () => page.getByRole("textbox", { name: "Share link" }).inputValue(),
    link => /^https:\/\/quiet-river-1234\.trycloudflare\.com\/\?g=[0-9a-f]+$/.test(link),
  );
  await check("and says guests see every thread", () => page.getByText("Guests will see every thread on this review").count());
  await page.getByRole("button", { name: "Make a link" }).click();
  await check(
    "Make a link gives a new single-use owner link here and on the tunnel",
    async () => [
      await page.getByRole("textbox", { name: "This computer" }).inputValue(),
      await page.getByRole("textbox", { name: "The share tunnel" }).inputValue(),
    ],
    ([here, tunnel]) => /\/\?t=[0-9a-f]{48}$/.test(here) && !here.endsWith(new URL(stack.link).search) && tunnel.startsWith("https://"),
  );
  await page.getByRole("button", { name: "Stop sharing" }).click();
  await check(
    "Stop sharing clears the link",
    () => page.getByRole("textbox", { name: "Share link" }).count(),
    n => n === 0,
  );
  await page.close();

  // The owner link has been opened, so a browser that never opened it gets no owner cookie from it.
  page = await browser.newPage();
  const reused = await page.goto(work.link);
  await check(
    "an owner link opened a second time gets 401 and says why",
    async () => reused.status() === 401 && (await page.content()).includes("opened already"),
  );
  await page.close();

  // The tunnel is the only host a share link works on, so here an old code gets the server's own page.
  page = await browser.newPage();
  const old = await page.goto(`${work.origin}/?g=old`);
  await check(
    "a share link with an old code gets 401",
    async () => old.status(),
    status => status === 401,
  );
  await check("and a page saying to ask for a new one", () =>
    page.getByText("ask whoever shared it with you for a new one", { exact: false }).count(),
  );
  await page.close();

  // A guest can't reach a tunnel host from here, so the owner's page is told it is a guest.
  await asSession("replies", {
    replyTo: (await said()).find(m => m.text === "Is this safe to merge?").id,
    text: "Shall I merge it?",
    ask: [{ question: "Merge now?", options: ["Yes", "No"], owner: true }],
  });
  const asGuest = {
    role: "guest",
    person: { id: 2, login: "gus", name: null, avatar: "https://avatars.githubusercontent.com/u/2" },
    sharing: true,
  };
  const asOwner = await ownerPage(work.link);
  page = asOwner.tab;
  await page.route("**/api/me", route => route.fulfill({ json: asGuest }));
  await page.goto(asOwner.url);
  await page.getByRole("banner").waitFor();
  await check(
    "a guest has no Rebuild or Share button",
    () => page.getByRole("button", { name: /^(Rebuild|Share)/ }).count(),
    n => n === 0,
  );
  await claude("Threads");
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click();
  await check("an owner-only question shows a guest that it waits on the owner", () => page.getByText("Waiting on @owner").count());
  await check(
    "and offers no options",
    () => page.getByRole("radio", { name: "Yes" }).count(),
    n => n === 0,
  );
  await asSession("replies", { replyTo: (await said()).find(m => m.text === "Is this safe to merge?").id, text: "Merged." });
  await page.close();

  // The same page at a phone's width. Its socket goes through the walk, which can then drop it.
  await open(work.link, "", { width: 390, height: 844 });
  const sockets = new Set();
  let down = false;
  await page.routeWebSocket(/\/api\/ws/, socket => {
    if (down) {
      socket.close();
    } else {
      sockets.add(socket).add(socket.connectToServer());
    }
  });
  await page.reload();
  // A phone has its places along the bottom, and shows the changes one section at a time.
  const places = page.getByRole("navigation", { name: "Places" });
  await places.getByRole("button", { name: "Changes", exact: true }).click();
  await page.waitForSelector(SECTION);
  await check("at a phone's width nothing runs off the side", () =>
    page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
  );
  await check(
    "a phone shows one section at a time",
    async () => [await count(SECTION), await page.getByText(/^Section 1 of \d+$/).count()],
    ([sections, step]) => sections === 1 && step === 1,
  );
  await page.getByRole("combobox", { name: "Which part of the change to show" }).click();
  await page.getByRole("option").nth(2).click();
  const everything = page.getByRole("button", { name: "Show everything" });
  await check("a phone says when it shows one commit", () => everything.count());
  await everything.click();
  await check("and goes back to the whole change", () => page.getByText(/^Section 1 of \d+$/).count());
  // The session stops at a permission prompt, so a phone shows it wherever the reader is.
  await asSession("permissions", { tool: "Bash", input: { command: "ls" }, deadline: new Date(Date.now() + 60_000).toISOString() });
  await page.getByRole("button", { name: /^Allow/ }).click();
  await check(
    "a permission prompt shows over the changes on a phone, and is answered there",
    () => page.getByRole("button", { name: /^Allow/ }).count(),
    n => n === 0,
  );
  // The first card was ticked above and folds, so the file opened is one that isn't.
  const unread = page.getByRole("list", { name: "Open a file" }).getByRole("button").filter({ hasNotText: "✓" }).first();
  await unread.evaluate(row => row.scrollIntoView({ block: "center" }));
  // Where the row is on the screen, as a diagram drawn above it late moves it down the page.
  const rowTop = () => unread.evaluate(row => (scrollY > 0 ? Math.round(row.getBoundingClientRect().top) : null));
  const left = await rowTop();
  await unread.click();
  const backToSection = page.getByRole("button", { name: "Section 01", exact: true });
  await check(
    "a file opens on the whole screen, with a way back to its section",
    async () => [await count(CARD), await backToSection.count()],
    ([cards, back]) => cards === 1 && back === 1,
  );
  await page.locator("td[data-ln][data-line^='R']:visible").first().click();
  await composerBox().fill("A note from the phone.");
  await page.getByRole("button", { name: "Add to notes", exact: true }).click();
  const phoneNote = page.locator(NOTE, { hasText: "A note from the phone." });
  await check(
    "a tap on a line's number takes a note there",
    () => phoneNote.count(),
    n => n === 1,
  );
  await phoneNote.getByRole("button", { name: "Delete" }).click();
  await places.getByRole("button", { name: /^Claude/ }).click();
  await places.getByRole("button", { name: "Changes", exact: true }).click();
  await check("a look at Claude leaves the file open", () => backToSection.count());
  await backToSection.click();
  await page.goBack();
  await check("the browser's Back retraces those steps, here to the file", () => backToSection.count());
  await page.goBack();
  await check("and from Claude's entries", () => threadList().count());
  await page.goBack();
  await page.goBack();
  await check(
    "and from a file to its section, where the reader left it",
    async () => [await page.getByText(/^Section 1 of \d+$/).count(), await rowTop()],
    ([section, top]) => section === 1 && left !== null && top !== null && Math.abs(top - left) <= 1,
  );
  await page.getByRole("button", { name: "Next section", exact: true }).click();
  await check("Next section steps to the next one", () => page.getByText(/^Section 2 of \d+$/).count());
  await places.getByRole("button", { name: /^Claude/ }).click();
  const back = page.getByRole("button", { name: "All threads" });
  await check(
    "the Claude place opens on the list of threads alone",
    async () => [await threadList().isVisible(), await back.count()],
    ([list, button]) => list && button === 0,
  );
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click();
  await check(
    "a thread takes the list's place, with a way back",
    async () => [await threadList().isVisible(), await page.getByText("Yes, once CI is green.").isVisible()],
    ([list, thread]) => !list && thread,
  );
  await back.click();
  await check("and All threads goes back to the list", () => threadList().isVisible());
  // A thread's row dragged left on a touch screen is archived; a short drag springs back. The touches are synthetic and
  // land at once, so the short one stays under the flick distance.
  const drag = share =>
    threadList()
      .getByRole("button", { name: /Is this safe to merge/ })
      .evaluate((row, share) => {
        const box = row.getBoundingClientRect();
        const touch = x => new Touch({ identifier: 1, target: row, clientX: x, clientY: box.top + box.height / 2 });
        const fire = (type, x) =>
          row.dispatchEvent(
            new TouchEvent(type, {
              bubbles: true,
              cancelable: true,
              touches: type === "touchend" ? [] : [touch(x)],
              changedTouches: [touch(x)],
            }),
          );
        const from = box.right - 10;
        fire("touchstart", from);
        for (let step = 1; step <= 10; step++) {
          fire("touchmove", from - (share * box.width * step) / 10);
        }
        fire("touchend", from - share * box.width);
      }, share);
  const archivedRows = () => threadList().locator("details", { hasText: "Is this safe to merge" }).count();
  await drag(0.08);
  await check(
    "a short drag left on a thread's row springs back, leaving it where it was",
    async () => [await archivedRows(), await back.count()],
    ([archived, opened]) => archived === 0 && opened === 0,
  );
  await drag(0.6);
  await check("a drag left past the mark archives the thread", () => archivedRows());
  await threadList().getByText("Archived", { exact: false }).first().click();
  await threadList()
    .getByRole("button", { name: /Is this safe to merge/ })
    .click();
  await page.getByRole("button", { name: "Unarchive this thread" }).click();
  await back.click();
  const status = text => page.locator("[aria-live=polite]", { hasText: text }).count();
  down = true;
  for (const socket of sockets) {
    await socket.close();
  }
  await check("a dropped socket shows as a lost server", () => status("Lost the server"));
  down = false;
  await check("and the page is live again once the socket is back", () => status("Not listening"));
  await page.close();
  console.log("phone page ok");

  {
    // Claude tries a step when the owner asks, and what it found shows under the step.
    await open(work.link);
    const tryList = page.getByRole("region", { name: "Before you mark it ready" }).locator("details", { hasText: "Try by hand" }).first();
    await tryList.getByRole("button", { name: "Ask Claude to try them" }).click();
    await check("with no session listening, a step asked for says it waits for one", () =>
      tryList.getByText("Waiting for a session to try this").count(),
    );
    await check(
      "and the button goes, since the step says it itself",
      () => tryList.getByRole("button", { name: /Ask Claude to try/ }).count(),
      n => n === 0,
    );
    const asked = (await said()).findLast(m => m.text === "Try this and show what happened.");
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");
    const shot = await (
      await fetch(`${work.origin}/api/attachments`, { method: "POST", headers: { Authorization: auth.Authorization }, body: pixel })
    ).json();
    await asSession("replies", { replyTo: asked.id, tried: "failed", text: "The old link gives a 404.", images: [shot.id] });
    const found = tryList.locator("details[data-tried='failed']");
    await check(
      "a step that failed marks Try by hand as wrong",
      () => tryList.getAttribute("data-tone"),
      tone => tone === "bad",
    );
    await check("what Claude found shows under the step", () => found.getByText("Claude tried it: failed").count());
    await check(
      "a step that failed opens by itself, with what Claude did and its screenshot",
      async () => [
        await found.getByText("The old link gives a 404.").isVisible(),
        await found.locator("img[alt='Attached screenshot']").count(),
      ],
      ([text, images]) => text && images === 1,
    );
    await check(
      "and a step tried at this head isn't offered again",
      () => tryList.getByRole("button", { name: /Ask Claude to try/ }).count(),
      n => n === 0,
    );

    // The owner ticks the routine section. A guest can't reach a tunnel host from here, so the owner's page is told it
    // is a guest whose own ticks are none and who sees the owner's.
    await tab("Sections");
    await page.waitForSelector(SECTION);
    // A section's text is in the outline, opened under the section picked there.
    const openSection = n =>
      outline()
        .getByRole("button", { name: new RegExp(`^0${n} `) })
        .click();
    await openSection(1);
    const inSection = outline().locator("[data-step]");
    await check(
      "the step shows in the section its link points into, with what Claude found folded under it",
      async () => [
        await inSection.getByText("Try by hand:").count(),
        await inSection.locator("details[data-tried='failed']:not([open])").getByText("Claude tried it: failed").count(),
      ],
      ([step, tried]) => step === 1 && tried === 1,
    );
    await openSection(2);
    await check(
      "and in no other section",
      async () => [
        await outline()
          .getByText(/^0?2 \/ 0?2$/)
          .count(),
        await inSection.count(),
      ],
      ([second, steps]) => second === 1 && steps === 0,
    );
    await outline().locator("input[data-tick='section']").check();
    const ownTicks = await (await fetch(`${work.origin}/api/ticks`, { headers: auth })).json();
    await page.close();
    const guestView = await ownerPage(work.link);
    page = guestView.tab;
    const owner = { id: 1, login: "owner", name: "Owner", avatar: "" };
    await page.route("**/api/me", route =>
      route.fulfill({ json: { role: "guest", person: { id: 2, login: "gus", name: null, avatar: "" }, sharing: true } }),
    );
    await page.route("**/api/ticks/people", route => route.fulfill({ json: [{ role: "owner", person: owner, keys: ownTicks }] }));
    await page.route("**/api/ticks", route => (route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue()));
    await page.goto(guestView.url);
    await page.getByRole("banner").waitFor();
    const look = page
      .getByRole("region", { name: "Before you mark it ready" })
      .locator("details", { hasText: "Where a second look matters" });
    await check("a guest is told where a second look matters", () => look.getByText("Old /posts links stop resolving.").count());
    await check("and how much the owner has reviewed", () =>
      look.getByText("The owner has reviewed 1 of 2 sections.", { exact: false }).count(),
    );
    await tab("Sections");
    await page.waitForSelector(SECTION);
    const routine = page.locator("section[data-section='1']");
    await outline().getByRole("button", { name: /^02 / }).click();
    await check("a routine section says who reviewed it", () => outline().getByText("@owner (owner) has reviewed this").count());
    await check(
      "and its cards start folded for a guest, saying why",
      async () => [
        await routine.locator(`${CARD} > details[open]`).count(),
        await routine.getByText("The owner has reviewed this.", { exact: true }).count(),
      ],
      ([open, why]) => open === 0 && why >= 1,
    );
    await check(
      "while the section that needs a careful read stays open",
      () => page.locator(`section[data-section='0'] ${CARD} > details[open]`).count(),
      n => n >= 1,
    );
    await page.unroute("**/api/me");
    await page.close();
  }
  console.log("evidence and second look ok");

  {
    // A note Claude won't act on without the owner waits on the owner, who can have every such note fixed at once.
    // The fix then says where the change is and what was run to check it.
    await open(work.link);
    const ownerKey = new URL(work.link).searchParams.get("t");
    const asOwner = (path, data) =>
      owners.get(work.link).request.post(`${work.origin}/api/${path}`, { headers: { "x-prg-key": ownerKey, origin: work.origin }, data });
    const layer = (await (await fetch(`${work.origin}/api/review`, { headers: auth })).json()).layers[0];
    const file = layer.files.find(f => f.hunks.some(hunk => hunk.lines.some(row => row[0] === "+")));
    const hunk = file.hunks.find(h => h.lines.some(row => row[0] === "+"));
    const line = hunk.lines.find(row => row[0] === "+")[2];
    const anchor = { kind: "line", layer: layer.id, file: file.id, hunk: hunk.id, side: "R", line };
    const note = await (await asOwner("messages", { kind: "note", text: "Escape the slug first.", anchor })).json();
    await asOwner("messages/send");
    await asSession("replies", {
      replyTo: note.id,
      text: "That changes how every link is built.",
      ask: [{ question: "Change it?", options: ["Yes", "No"], owner: true }],
    });
    const mine = () => panel().locator(`#t-${note.id}`);
    const openMine = async () => {
      await claude("Threads");
      await allThreads();
      await threadList()
        .getByRole("button", { name: /Escape the slug first/ })
        .first()
        .click();
    };
    await check(
      "the tab's title counts the threads that wait on its reader",
      () => page.title(),
      title => /^\(\d+\) /.test(title),
    );
    await claude("Threads");
    await check("the panel lists what waits on the reader first", () =>
      threadList()
        .getByText(/^Waiting on you \(\d+\)$/)
        .count(),
    );
    await openMine();
    await check("and the thread says it is the reader's turn", () => mine().getByText("Your turn", { exact: true }).count());
    await asOwner("messages", { kind: "post", text: "Looking at this now.", replyTo: note.id });
    await check(
      "a post under Claude's question leaves it standing",
      async () => [await mine().getByText("Looking at this now.").count(), await mine().getByText("Change it?").isVisible()],
      ([posted, asked]) => posted === 1 && asked,
    );
    await page.keyboard.press("Escape");

    await claude("Notes");
    await panel()
      .getByRole("button", { name: /^Fix open notes \(\d+\)$/ })
      .click();
    await check("Fix open notes asks for the note on its own thread", async () =>
      (await said()).some(m => m.replyTo === note.id && m.from === "user" && m.text === "Fix this."),
    );
    await check(
      "and a note that has been asked for isn't offered again",
      () =>
        panel()
          .getByRole("button", { name: /^Fix open notes/ })
          .count(),
      n => n === 0,
    );
    await page.keyboard.press("Escape");

    await asSession("replies", {
      replyTo: note.id,
      state: "done",
      text: "The slug is escaped before it joins the path.",
      fix: { file: file.path, line },
      checks: [
        { run: "bun test tests/posts.test.ts", passed: true },
        { run: "bun run lint", passed: false },
      ],
    });
    await openMine();
    const ran = mine().getByRole("list", { name: "Checks Claude ran" }).locator("li");
    await check(
      "a fix lists the checks Claude ran, and which failed",
      async () => [await ran.count(), await ran.filter({ hasText: "Failed:" }).count(), await ran.last().textContent()],
      ([all, failed, last]) => all === 2 && failed === 1 && last.includes("bun run lint"),
    );
    await mine()
      .getByRole("button", { name: `${file.path}:${line}`, exact: true })
      .click();
    await check(
      "and where the change is jumps to that line, closing the panel",
      async () => [await page.locator(`#l${layer.id}-${file.id}-R${line}`).isVisible(), await panel().isVisible()],
      ([there, open]) => there && !open,
    );
    await page.close();
  }
  console.log("closing the loop ok");

  await open(stack.link);
  await check("the stack opens on its top layer", h1, title => title === "layer 12");
  await tab("Sections");
  await page.waitForSelector(SECTION);
  // The top layer draws its data as tables: an ER diagram written as data.
  const erCard = page.locator("article[data-diagram]", { hasText: "Post tables" });
  await erCard.scrollIntoViewIfNeeded();
  await check(
    "an ER diagram written as data has each table and relationship as a part",
    async () => [await erCard.getByText("Data model", { exact: true }).count(), await partsIn(erCard)],
    ([named, parts]) => named === 1 && parts === "post,post_tag,tagged",
  );
  await erCard.getByRole("button", { name: "post_tag", exact: true }).click();
  const erPanel = erCard.locator("[data-part-panel]");
  await check(
    "picking a table shows it, with its mark",
    async () => [await erPanel.getAttribute("aria-label"), await erPanel.getByText("New in this change", { exact: true }).count()],
    ([named, mark]) => named === "Entity: post_tag" && mark === 1,
  );
  await erPanel.getByRole("button", { name: "Close" }).click();
  await check(
    "a hunk names what it shares with another layer",
    () => page.locator(".prg-diff tr", { hasText: /(Used further up|Defined further down) the stack:/ }).count(),
    n => n >= 1,
  );
  await page.getByRole("button", { name: "Split", exact: true }).click();
  // The stack panel is on Overview, and only the shown layer is drawn, so split is checked on the layer opened next.
  await tab("Overview");
  await page.getByRole("list", { name: "Layers, top first" }).getByRole("button", { name: /^#11 / }).click();
  await check("a layer opens from the list", h1, title => title === "layer 11");
  await tab("Sections");
  await page.waitForSelector(SECTION);
  await check("split view holds on every layer", unsplit, n => n === 0);
  console.log("stack page ok");
} catch (error) {
  failures++;
  console.log(`FAIL ${error instanceof Error ? error.message : String(error)}`);
} finally {
  await browser?.close();
  await Promise.all(servers.map(stop));
  rmSync(tmp, { recursive: true, force: true });
}

if (problems.length) {
  console.error(problems.join("\n"));
}
process.exit(failures || problems.length ? 1 : 0);
