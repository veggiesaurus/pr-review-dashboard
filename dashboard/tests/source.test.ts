import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Runner } from "../server/comments";
import type { SourceResponse } from "../shared/live";
import { GUEST, GUEST_CODE, rawReview, setup } from "./helpers";

const OWN = { sha: "b".repeat(40), path: "src/slug.ts", lines: [2, 2], quote: "line 2" };
const LIB = { repo: "acme/lib", sha: "c".repeat(40), path: "lib/trim.ts", lines: [1, 1], quote: "line 1" };
const raw = {
  ...rawReview,
  diagrams: [
    {
      title: "Slugs",
      model: {
        type: "flow",
        nodes: [
          { id: "slug", label: "slug", code: [OWN] },
          { id: "trim", label: "trim", code: [LIB] },
        ],
      },
    },
  ],
};
const FILE = `${Array.from({ length: 450 }, (_, index) => `line ${index + 1}`).join("\n")}\n`;

type Asked = { repo?: string; sha: string; path: string };
const url = ({ repo, sha, path }: Asked, from = 1, to = 2) =>
  `/api/layers/12/source?${new URLSearchParams({ ...(repo ? { repo } : {}), sha, path, from: String(from), to: String(to) })}`;

// The reviewed repo's clone in a folder of its own, with a clone of acme/lib beside it when asked for. git has every
// file at every commit, and GitHub every file of acme/lib.
function sharing(options: { collaborator?: boolean; clone?: "with-commit" | "without-commit"; file?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "prg-source-"));
  const repo = join(root, "shop");
  const lib = join(root, "lib");
  mkdirSync(repo);
  if (options.clone) {
    mkdirSync(lib);
  }
  const calls: string[][] = [];
  const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
  const no = { code: 1, stdout: "", stderr: "gh: Not Found (HTTP 404)\n" };
  const runner: Runner = async cmd => {
    calls.push(cmd);
    const [tool, , at = "", verb] = cmd;
    if (tool === "gh") {
      if (at.includes("/collaborators/")) {
        return options.collaborator ? ok() : no;
      }
      return at.startsWith("repos/acme/lib/contents/") ? ok(options.file ?? FILE) : no;
    }
    if (verb === "config") {
      return at === lib ? ok("git@github.com:acme/lib.git\n") : no;
    }
    if (verb === "cat-file") {
      return options.clone === "with-commit" ? ok() : no;
    }
    return verb === "show" ? ok(options.file ?? FILE) : no;
  };
  const checks = () => calls.filter(cmd => cmd[2]?.includes("/collaborators/"));
  const reads = () => calls.filter(cmd => cmd[3] === "show" || cmd[2]?.includes("/contents/"));
  return { ...setup({ raw, runner, repo, guestCode: () => GUEST_CODE }), calls, checks, reads, repo, lib };
}

describe("source", () => {
  test("a path or commit the review doesn't link to is refused, even though git has it", async () => {
    const { page, calls } = sharing();
    const unlinked: Asked[] = [
      { ...OWN, path: "src/secrets.ts" },
      { ...OWN, sha: "d".repeat(40) },
      { sha: LIB.sha, path: LIB.path },
      { ...OWN, repo: "acme/lib" },
      { ...LIB, repo: "acme/other" },
    ];
    for (const asked of unlinked) {
      const response = await page(url(asked));
      expect(response.status, JSON.stringify(asked)).toBe(404);
    }
    expect(calls).toEqual([]);
  });

  test("a guest who isn't a collaborator of another repo is refused its file, after being checked against that repo", async () => {
    const { guest, checks, reads } = sharing({ collaborator: false });
    const response = await guest(url(LIB));
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "you don't have access to acme/lib" });
    expect(checks()).toEqual([["gh", "api", `repos/acme/lib/collaborators/${GUEST.login}`]]);
    expect(reads()).toEqual([]);
  });

  test("a guest reads the reviewed repo unchecked, and another repo once found to be its collaborator", async () => {
    const { guest, checks } = sharing({ collaborator: true });
    const own = await guest(url(OWN, 2, 2));
    expect(await own.json()).toEqual({ lines: ["line 2"], from: 2, to: 2, total: 450, repo: null, sha: OWN.sha, path: OWN.path });
    expect(checks()).toEqual([]);
    // Naming the reviewed repo is still the reviewed repo.
    expect((await guest(url({ ...OWN, repo: "acme/shop" }))).status).toBe(200);
    expect(checks()).toEqual([]);

    const other = await guest(url(LIB));
    expect(other.status).toBe(200);
    expect(((await other.json()) as SourceResponse).lines).toEqual(["line 1", "line 2"]);
    await guest(url(LIB, 5, 9));
    expect(checks()).toEqual([["gh", "api", `repos/acme/lib/collaborators/${GUEST.login}`]]);
  });

  test("the owner and the session get another repo's lines without a collaborator check", async () => {
    const { page, session, checks } = sharing({ collaborator: false });
    for (const ask of [page, session]) {
      const response = await ask(url(LIB));
      expect(response.status).toBe(200);
      expect(((await response.json()) as SourceResponse).lines).toEqual(["line 1", "line 2"]);
    }
    expect(checks()).toEqual([]);
  });

  test("the range is clamped to the file and capped at 400 lines a call", async () => {
    const { page } = sharing();
    const end = (await (await page(url(OWN, 440, 900))).json()) as SourceResponse;
    expect(end).toMatchObject({ from: 440, to: 450, total: 450 });
    expect(end.lines).toEqual(Array.from({ length: 11 }, (_, index) => `line ${index + 440}`));

    const capped = (await (await page(url(OWN, 3, 450))).json()) as SourceResponse;
    expect(capped).toMatchObject({ from: 3, to: 402, total: 450 });
    expect(capped.lines).toHaveLength(400);

    expect((await page(url(OWN, 5, 4))).status).toBe(400);
    expect((await page(url(OWN, 0, 4))).status).toBe(400);
  });

  test("another repo is read from a clone beside this one when it holds the commit", async () => {
    const { page, reads, repo, lib } = sharing({ clone: "with-commit" });
    expect((await page(url(LIB))).status).toBe(200);
    expect(reads()).toEqual([["git", "-C", lib, "show", `${LIB.sha}:${LIB.path}`]]);
    expect((await page(url(OWN))).status).toBe(200);
    expect(reads().at(-1)).toEqual(["git", "-C", repo, "show", `${OWN.sha}:${OWN.path}`]);
  });

  test("a commit no clone holds is fetched from GitHub, once", async () => {
    const { page, reads } = sharing({ clone: "without-commit" });
    expect((await page(url(LIB))).status).toBe(200);
    expect((await page(url(LIB, 10, 20))).status).toBe(200);
    expect(reads()).toEqual([
      ["gh", "api", `repos/acme/lib/contents/lib/trim.ts?ref=${LIB.sha}`, "-H", "Accept: application/vnd.github.raw"],
    ]);
  });

  test("a binary file is refused rather than sent as text", async () => {
    const { page } = sharing({ file: "GIF89a\0\0\x01" });
    const response = await page(url(OWN));
    expect(response.status).toBe(415);
    expect(await response.json()).toEqual({ error: "not text" });
  });
});
