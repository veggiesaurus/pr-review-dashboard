// Builds the review data every test serves, once per run: tests/fixture.py's repo and pages, plus a copy of its work
// layer dressed as acme/blog#128 so the GitHub parts of the page have a pull request to show.
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const here = resolve(import.meta.dirname, "..");
const root = resolve(here, "..");

const BODY = `## What

Post links move from \`/posts/:slug\` to \`/blog/:slug\`, and \`slugify\` moves out of the shared helpers into \`src/slug.ts\`.

Closes #97. Part of BLOG-42.

## Why

The marketing site now owns \`/posts\`, so the blog needs its own prefix. See the discussion in #94.

## Testing

- [x] Unit tests pass locally
- [ ] Checked the RSS feed
- [ ] Old links redirect (follow-up in #131)
`;

export default function globalSetup() {
  if (!existsSync(join(here, "build", "index.html"))) {
    throw new Error("the e2e tests serve the built page: run `bun run build` first");
  }
  const fx = process.env.PRG_E2E_FX ?? mkdtempSync(join(tmpdir(), "prg-e2e-"));
  const made = spawnSync("python3", [join(root, "tests/fixture.py"), fx], { encoding: "utf8" });
  if (made.status) {
    throw new Error(`fixture.py failed: ${made.stderr}`);
  }
  dress(fx);
  process.env.PRG_E2E_FX = fx;
  return () => rmSync(fx, { recursive: true, force: true });
}

function dress(fx: string) {
  const rich = join(fx, "rich");
  rmSync(rich, { recursive: true, force: true });
  cpSync(join(fx, "work"), rich, { recursive: true });
  const hunksPath = join(rich, "hunks.json");
  const hunks = JSON.parse(readFileSync(hunksPath, "utf8"));
  const checks = {
    pass: 4,
    fail: 1,
    pending: 1,
    cancel: 0,
    failing: [{ name: "lint", link: "https://github.com/acme/blog/actions/runs/9001/job/3" }],
    stale: false,
  };
  Object.assign(hunks.meta, {
    repo: "acme/blog",
    number: 128,
    title: "Serve blog posts under /blog and give slugify its own module",
    url: "https://github.com/acme/blog/pull/128",
    body: BODY,
    author: "owner",
    checks,
    issues: [
      { ref: "#97", url: "https://github.com/acme/blog/issues/97", fetched: true, closes: true },
      { ref: "BLOG-42", url: null, fetched: false, closes: false },
    ],
  });
  hunks.ready.checks = checks;
  writeFileSync(hunksPath, JSON.stringify(hunks));
}
