import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";

import { type RunResult, run } from "../server/exec";
import { ciFrame, githubLive, POLL, Poller, type Runner, requiredChecks } from "../server/github";
import { Review } from "../server/review";
import { limited } from "../server/routes/github";
import type { GithubLive } from "../shared/live";
import { loaded, rawReview, setup } from "./helpers";

const ARTIFACTS = "api repos/acme/shop/pulls/12/artifacts?commit_oid=all&per_page=100 --jq";

type Run = { name: string; status: string; conclusion?: string };

const HEAD = "a".repeat(40);

const answer = (runs: Run[], head = HEAD) => ({
  data: {
    repository: {
      pullRequest: {
        state: "OPEN",
        isDraft: false,
        reviewDecision: null,
        mergeable: "MERGEABLE",
        mergeStateStatus: "CLEAN",
        headRefOid: head,
        headRefName: "abc-12-slugs",
        baseRefName: "main",
        url: "https://github.com/acme/shop/pull/12",
        body: "Try the [Vercel Preview](https://shop-git-slugs.vercel.app) first.",
        author: { __typename: "User", login: "thandi", avatarUrl: "https://avatars.githubusercontent.com/u/1" },
        latestReviews: { nodes: [{ state: "APPROVED", author: { login: "sipho", avatarUrl: null } }] },
        reviewRequests: { nodes: [{ requestedReviewer: { __typename: "Team", name: "web" } }] },
        comments: { nodes: [] },
        commits: {
          nodes: [
            {
              commit: {
                deployments: { nodes: [] },
                statusCheckRollup: {
                  contexts: {
                    nodes: runs.map(run => ({
                      __typename: "CheckRun",
                      name: run.name,
                      status: run.status,
                      conclusion: run.conclusion ?? null,
                      startedAt: "2026-11-11T10:00:00Z",
                      completedAt: run.conclusion ? "2026-11-11T10:01:05Z" : null,
                      detailsUrl: `https://github.com/acme/shop/actions/runs/1/job/${run.name}`,
                      checkSuite: { workflowRun: { workflow: { name: "ci" } } },
                    })),
                  },
                },
              },
            },
          ],
        },
      },
    },
  },
});

const running: Run[] = [
  { name: "build", status: "IN_PROGRESS" },
  { name: "lint", status: "QUEUED" },
];
const buildFailed: Run[] = [
  { name: "build", status: "COMPLETED", conclusion: "FAILURE" },
  { name: "lint", status: "IN_PROGRESS" },
];
const settled: Run[] = [
  { name: "build", status: "COMPLETED", conclusion: "FAILURE" },
  { name: "lint", status: "COMPLETED", conclusion: "SUCCESS" },
];

function rig(script: (call: number) => { stdout?: unknown; stderr?: string; code?: number }) {
  const calls: string[][] = [];
  const changes: { before: GithubLive; after: GithubLive }[] = [];
  let now = 0;
  let watching = true;
  const runner: Runner = async cmd => {
    // Each poll reads the artifacts too; calls counts the polls.
    if (cmd.slice(1, 4).join(" ") === ARTIFACTS && cmd.length === 5) {
      return { code: 0, stdout: "[]", stderr: "" };
    }
    calls.push(cmd);
    const { stdout, stderr = "", code = 0 } = script(calls.length);
    return { code, stdout: stdout === undefined ? "" : JSON.stringify(stdout), stderr };
  };
  const review = new Review(loaded(), async () => loaded());
  const poller = new Poller({
    review,
    cwd: "/nowhere",
    runner,
    now: () => now,
    watching: () => watching,
    avatars: new Map(),
    onChange: (_layer, before, after) => changes.push({ before, after }),
  });
  return {
    poller,
    calls,
    changes,
    at: (ms: number) => {
      now = ms;
      return poller.tick();
    },
    watch: (on: boolean) => {
      watching = on;
    },
  };
}

describe("the CI poller", () => {
  test("a check the trunk's rules require that nothing reported is listed as expected, as GitHub's merge box has it", async () => {
    const rules = [
      { type: "deletion" },
      { type: "required_status_checks", parameters: { required_status_checks: [{ context: "build" }, { context: "e2e-tests" }] } },
    ];
    const asked: string[] = [];
    const runner: Runner = async cmd => {
      asked.push(cmd.join(" "));
      const stdout = cmd.includes("graphql") ? answer([{ name: "build", status: "COMPLETED", conclusion: "SUCCESS" }]) : rules;
      return { code: 0, stdout: JSON.stringify(stdout), stderr: "" };
    };
    const [layer] = loaded().response.layers;
    if (!layer) {
      throw new Error("the fixture has no layer");
    }
    const required = await requiredChecks(runner, "/nowhere", "acme/shop", "release/1.x");
    expect(asked).toEqual(["gh api repos/acme/shop/rules/branches/release%2F1.x"]);
    const live = await githubLive(runner, "/nowhere", layer, new Map(), required);
    expect(live.checks.map(check => [check.name, check.bucket])).toEqual([
      ["build", "pass"],
      ["e2e-tests", "expected"],
    ]);
  });

  test("a PR GitHub calls behind its base says by how many commits", async () => {
    const behind = answer([]);
    behind.data.repository.pullRequest.mergeStateStatus = "BEHIND";
    const runner: Runner = async cmd => ({ code: 0, stdout: cmd.includes("graphql") ? JSON.stringify(behind) : "3\n", stderr: "" });
    const [layer] = loaded().response.layers;
    if (!layer) {
      throw new Error("the fixture has no layer");
    }
    const live = await githubLive(runner, "/nowhere", layer, new Map());
    expect(live.pr?.behindBy).toBe(3);
  });

  test("asks only while a page is open, often while checks run and rarely once they settle, and reports each change once", async () => {
    const states = [running, running, buildFailed, settled, settled];
    const r = rig(call => ({ stdout: answer(states[call - 1] ?? settled) }));

    r.watch(false);
    await r.at(0);
    expect(r.calls).toHaveLength(0);

    r.watch(true);
    await r.at(0);
    expect(r.calls).toHaveLength(1);
    expect(r.changes).toHaveLength(0);

    await r.at(POLL.running - 1);
    expect(r.calls).toHaveLength(1);
    await r.at(POLL.running);
    expect(r.calls).toHaveLength(2);
    expect(r.changes).toHaveLength(0);

    await r.at(2 * POLL.running);
    expect(r.calls).toHaveLength(3);
    expect(r.changes).toHaveLength(1);
    expect(r.changes[0]?.after.checks.find(c => c.name === "build")?.bucket).toBe("fail");

    await r.at(3 * POLL.running);
    expect(r.calls).toHaveLength(4);
    expect(r.changes).toHaveLength(2);

    await r.at(3 * POLL.running + POLL.settled - 1);
    expect(r.calls).toHaveLength(4);
    r.watch(false);
    await r.at(3 * POLL.running + POLL.settled);
    expect(r.calls).toHaveLength(4);
    r.watch(true);
    await r.at(3 * POLL.running + POLL.settled);
    expect(r.calls).toHaveLength(5);
    expect(r.changes).toHaveLength(2);

    expect(r.calls.every(cmd => cmd.slice(0, 3).join(" ") === "gh api graphql")).toBe(true);
    expect(r.calls.every(cmd => !/\bmutation\b/.test(cmd.find(arg => arg.startsWith("query=")) ?? ""))).toBe(true);
  });

  test("the page's own requests share the poller's answer for ten seconds, unless it asks for a fresh one", async () => {
    const r = rig(() => ({ stdout: answer(settled) }));
    const layer = loaded().response.layers[0];
    if (!layer) {
      throw new Error("no layer");
    }
    await r.poller.get(layer);
    await r.poller.get(layer);
    expect(r.calls).toHaveLength(1);
    await r.poller.get(layer, true);
    expect(r.calls).toHaveLength(2);
  });

  test("a rate limit backs off for a quarter of an hour, other failures for a minute and then longer", async () => {
    const limited = rig(() => ({ code: 1, stderr: "gh: API rate limit exceeded for user ID 1." }));
    await limited.at(0);
    await limited.at(POLL.rateLimited - 1);
    expect(limited.calls).toHaveLength(1);
    await limited.at(POLL.rateLimited);
    expect(limited.calls).toHaveLength(2);

    const broken = rig(() => ({ code: 1, stderr: "gh: Could not resolve to a PullRequest with the number of 12." }));
    await broken.at(0);
    await broken.at(POLL.failedBase);
    expect(broken.calls).toHaveLength(2);
    await broken.at(POLL.failedBase * 2);
    expect(broken.calls).toHaveLength(2);
    await broken.at(POLL.failedBase * 3);
    expect(broken.calls).toHaveLength(3);
  });

  test("reads the head, reviewers, merge state and a preview link, and notices the branch moving past the guide", async () => {
    const r = rig(() => ({ stdout: answer(settled, "b".repeat(40)) }));
    const layer = loaded().response.layers[0];
    if (!layer) {
      throw new Error("no layer");
    }
    const live = await r.poller.get(layer);
    expect(live.pr).toMatchObject({
      moved: true,
      builtSha: HEAD,
      mergeState: "CLEAN",
      author: { login: "thandi", avatar: true },
      reviewers: [
        { login: "sipho", avatar: false, state: "approved", team: false },
        { login: "web", state: "requested", team: true },
      ],
      previews: [{ label: "Vercel Preview", url: "https://shop-git-slugs.vercel.app", from: "description" }],
    });
    expect(live.checks.map(c => [c.name, c.bucket])).toEqual([
      ["build", "fail"],
      ["lint", "pass"],
    ]);
  });

  test("lists the PR's artifacts, older commits' included, with Markdown to read here and HTML only as a link", async () => {
    const creator = { login: "github-actions[bot]", id: 1 };
    let listed: unknown = [{ number: 1, name: "Coverage", type: "generic", body: "# 91%", commit_oid: "c".repeat(40), creator }];
    const runner: Runner = async cmd => ({
      code: 0,
      stdout: JSON.stringify(cmd.slice(1, 4).join(" ") === ARTIFACTS ? listed : answer(settled)),
      stderr: "",
    });
    const review = new Review(loaded(), async () => loaded());
    const changes: GithubLive[] = [];
    const poller = new Poller({
      review,
      cwd: "/nowhere",
      runner,
      watching: () => true,
      avatars: new Map(),
      onChange: (_layer, _before, after) => changes.push(after),
    });
    const layer = review.response.layers[0];
    if (!layer) {
      throw new Error("no layer");
    }
    await poller.get(layer, true);
    expect(changes).toHaveLength(0);

    listed = [...(listed as unknown[]), { number: 2, name: "Visual diff", type: "embedded_html", body: "<script>alert(1)</script>" }];
    await poller.get(layer, true);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.artifacts).toMatchObject([
      {
        name: "Coverage",
        body: "# 91%",
        commit: "c".repeat(40),
        author: { login: "github-actions" },
        url: "https://github.com/acme/shop/pull/12/artifacts/1",
      },
      { name: "Visual diff", body: null, commit: null, author: null, url: "https://github.com/acme/shop/pull/12/artifacts/2" },
    ]);

    // Still in preview: an answer in another shape hides the list and nothing else.
    listed = { message: "Not Found", status: "404" };
    const live = await poller.get(layer, true);
    expect(live.artifacts).toEqual([]);
    expect(live.error).toBeNull();
    expect(live.checks).toHaveLength(2);
  });

  test("the session hears once when a check fails and once when the run finishes, naming the check and its link", async () => {
    const r = rig(call => ({ stdout: answer([running, buildFailed, settled][call - 1] ?? settled) }));
    const layer = loaded().response.layers[0];
    if (!layer) {
      throw new Error("no layer");
    }
    const first = await r.poller.get(layer, true);
    const second = await r.poller.get(layer, true);
    const third = await r.poller.get(layer, true);

    expect(ciFrame(layer, false, first, first)).toBeNull();
    expect(ciFrame(layer, false, first, second)).toBe(
      [
        "[review page] a check failed on #12 (acme/shop)",
        '  failed: "build" (ci) https://github.com/acme/shop/actions/runs/1/job/build',
        "  all checks: https://github.com/acme/shop/pull/12/checks",
      ].join("\n"),
    );
    expect(ciFrame(layer, false, second, third)).toBe(
      [
        "[review page] the checks on #12 (acme/shop) have finished: 1 passed, 1 failed",
        "  all checks: https://github.com/acme/shop/pull/12/checks",
      ].join("\n"),
    );
  });
});

test("a gh that can't start leaves the poller with an error to show, not a crash", async () => {
  const review = new Review(loaded(), async () => loaded());
  const poller = new Poller({
    review,
    cwd: "/nowhere",
    runner: async () => {
      throw new Error('Executable not found in $PATH: "gh"');
    },
    watching: () => true,
    avatars: new Map(),
    onChange: () => {},
  });
  await poller.tick();
  const layer = review.response.layers[0];
  expect(layer && (await poller.get(layer)).error).toContain("gh didn't run");
});

describe("running gh", () => {
  test("a program that can't start comes back as a failed run, not a throw", async () => {
    expect(await run(["prg-no-such-program"], tmpdir())).toMatchObject({ code: -1, stdout: "" });
  });

  test("never runs more at once than its limit, even when a call arrives as a slot frees", async () => {
    let running = 0;
    let peak = 0;
    const started: { done: Promise<RunResult>; finish: () => void }[] = [];
    const runner: Runner = () => {
      peak = Math.max(peak, ++running);
      const { promise, resolve } = Promise.withResolvers<RunResult>();
      const finish = () => {
        running--;
        resolve({ code: 0, stdout: "", stderr: "" });
      };
      started.push({ done: promise, finish });
      return promise;
    };
    const gh = limited(runner, 1);
    const calls = [gh(["a"], "."), gh(["b"], ".")];
    await Bun.sleep(0);
    // The third call comes in on the first one's own answer: after its slot frees, before the queued second starts.
    void started[0]?.done.then(() => calls.push(gh(["c"], ".")));
    started[0]?.finish();
    for (let k = 1; k < 3; k++) {
      while (started.length <= k) {
        await Bun.sleep(0);
      }
      started[k]?.finish();
    }
    await Promise.all(calls);
    expect(started).toHaveLength(3);
    expect(peak).toBe(1);
  });
});

describe("pictures pasted into GitHub", () => {
  const [NAMED, ATTACHED, OTHER] = ["1", "2", "3"].map(n => `${n.repeat(8)}-aaaa-bbbb-cccc-dddddddddddd`) as [string, string, string];
  const address = (id: string) => `https://github.com/user-attachments/assets/${id}`;
  const STORE = "https://github-production-user-asset-6210df.s3.amazonaws.com/1/shot.png";

  const open = (redirect = STORE, type = "image/png") => {
    const calls: { url: string; auth: string | null }[] = [];
    const fetcher = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), auth: new Headers(init?.headers).get("authorization") });
      return String(url).startsWith("https://github.com/")
        ? new Response(null, { status: 302, headers: { location: redirect } })
        : new Response(new Uint8Array([137, 80]), { headers: { "content-type": type } });
    }) as typeof fetch;
    const runner: Runner = async cmd => {
      const artifact = { number: 1, name: "Shots", type: "generic", body: `![after](${address(ATTACHED)})` };
      const stdout = cmd[1] === "auth" ? "gho_secret\n" : JSON.stringify(cmd.includes("graphql") ? answer(settled) : [artifact]);
      return { code: 0, stdout, stderr: "" };
    };
    const raw = { ...rawReview, meta: { ...rawReview.meta, body: `![before](${address(NAMED)})` } };
    return { ...setup({ fetcher, runner, raw }), calls };
  };

  test("only a description's or an artifact's is read, and gh's login goes to github.com alone", async () => {
    const { page, calls } = open();
    const shown = await page(`/api/github/upload/${NAMED}`);
    expect(shown.status).toBe(200);
    expect(shown.headers.get("content-type")).toBe("image/png");
    expect(shown.headers.get("content-security-policy")).toBe("sandbox; default-src 'none'");
    expect(calls).toEqual([
      { url: address(NAMED), auth: "Bearer gho_secret" },
      { url: STORE, auth: null },
    ]);

    await page("/api/layers/12/github");
    expect((await page(`/api/github/upload/${ATTACHED}`)).status).toBe(200);

    calls.length = 0;
    expect((await page(`/api/github/upload/${OTHER}`)).status).toBe(404);
    expect(calls).toHaveLength(0);
  });

  test("one that leads off GitHub's own hosts, or isn't a picture, is refused", async () => {
    const away = open("https://evil.example/shot.png");
    expect((await away.page(`/api/github/upload/${NAMED}`)).status).toBe(404);
    expect(away.calls.map(call => call.url)).toEqual([address(NAMED)]);
    expect((await open(STORE, "video/quicktime").page(`/api/github/upload/${NAMED}`)).status).toBe(404);
  });
});

describe("marking a PR ready or draft", () => {
  const open = (options: { login?: string; state?: string; refuse?: string } = {}) => {
    const calls: string[][] = [];
    let draft = true;
    const runner: Runner = async cmd => {
      calls.push(cmd);
      if (cmd.includes("graphql")) {
        const live = answer(settled);
        Object.assign(live.data.repository.pullRequest, { isDraft: draft, state: options.state ?? "OPEN" });
        return { code: 0, stdout: JSON.stringify(live), stderr: "" };
      }
      if (cmd[1] === "api" && cmd[2] === "user") {
        return { code: 0, stdout: JSON.stringify({ login: options.login ?? "Thandi" }), stderr: "" };
      }
      if (cmd[1] === "pr" && cmd[2] === "ready") {
        if (options.refuse) {
          return { code: 1, stdout: "", stderr: `${options.refuse}\n` };
        }
        draft = cmd.includes("--undo");
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "[]", stderr: "" };
    };
    const rigged = setup({ runner });
    const toggle = (body: unknown) => rigged.page("/api/layers/12/github/draft", rigged.post(body));
    const ready = () => calls.filter(cmd => cmd[1] === "pr");
    return { ...rigged, toggle, ready };
  };

  test("the author marks their draft ready, then turns it back, and the answer is GitHub's state after", async () => {
    const { toggle, ready } = open();
    const marked = await toggle({ draft: false });
    expect(marked.status).toBe(200);
    expect(((await marked.json()) as GithubLive).pr?.isDraft).toBe(false);
    expect(ready()).toEqual([["gh", "pr", "ready", "12", "--repo", "acme/shop"]]);

    const back = await toggle({ draft: true });
    expect(((await back.json()) as GithubLive).pr?.isDraft).toBe(true);
    expect(ready().at(-1)).toEqual(["gh", "pr", "ready", "12", "--repo", "acme/shop", "--undo"]);
  });

  test("asking for the state it already has runs nothing", async () => {
    const { toggle, ready } = open();
    expect((await toggle({ draft: true })).status).toBe(200);
    expect(ready()).toEqual([]);
  });

  test("someone else's PR, a closed one, or a bad body is refused before gh writes anything", async () => {
    const other = open({ login: "sipho" });
    const refused = await other.toggle({ draft: false });
    expect(refused.status).toBe(403);
    expect(await refused.json()).toEqual({ error: "only the pull request's author may do this" });
    expect(other.ready()).toEqual([]);

    const merged = open({ state: "MERGED" });
    expect((await merged.toggle({ draft: false })).status).toBe(409);
    expect(merged.ready()).toEqual([]);

    const bad = open();
    expect((await bad.toggle({ draft: "no" })).status).toBe(400);
    expect((await bad.page("/api/layers/99/github/draft", bad.post({ draft: false }))).status).toBe(404);
    expect(bad.ready()).toEqual([]);
  });

  test("the session can't, and GitHub's refusal comes back", async () => {
    const { session, post, ready } = open();
    expect((await session("/api/layers/12/github/draft", post({ draft: false }))).status).toBe(403);
    expect(ready()).toEqual([]);

    const refusing = open({ refuse: "GraphQL: Resource not accessible by integration" });
    const answer = await refusing.toggle({ draft: false });
    expect(answer.status).toBe(502);
    expect(await answer.json()).toEqual({ error: "GraphQL: Resource not accessible by integration" });
  });
});
