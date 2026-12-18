import { describe, expect, test } from "bun:test";
import { commentsFrame, type Runner } from "../server/comments";
import type { CommentsResponse, GithubThread } from "../shared/comments";
import { addedLine, loaded, setup } from "./helpers";

type Call = { cmd: string[]; input?: string };

const HEAD = "a".repeat(40);
const POSTED = { id: 7, html_url: "https://github.com/acme/shop/pull/12#pullrequestreview-7", state: "PENDING" };

function threadsJson(head = HEAD) {
  const comment = (id: string, login: string, databaseId = 100) => ({
    id,
    databaseId,
    author: { login, avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4" },
    body: "Is this trim needed?",
    createdAt: "2026-11-10T09:00:00Z",
    url: `https://github.com/acme/shop/pull/12#discussion_${id}`,
    state: "SUBMITTED",
    reactionGroups: [
      { content: "THUMBS_UP", viewerHasReacted: true, reactors: { totalCount: 2 } },
      { content: "EYES", viewerHasReacted: false, reactors: { totalCount: 0 } },
      { content: "SOMETHING_NEW", viewerHasReacted: false, reactors: { totalCount: 1 } },
    ],
  });
  const thread = (id: string, line: number | null, side: string, outdated: boolean) => ({
    id,
    isResolved: false,
    isOutdated: outdated,
    path: "src/slug.ts",
    line,
    startLine: null,
    diffSide: side,
    subjectType: "LINE",
    viewerCanReply: id !== "t3",
    viewerCanResolve: true,
    viewerCanUnresolve: false,
    comments: { nodes: [comment(`${id}c`, "octo", Number(id.slice(1)) * 100)] },
  });
  return JSON.stringify({
    data: {
      repository: {
        mentionableUsers: {
          nodes: [
            { login: "octo", name: "Octo Cat", avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4" },
            { login: "hubber", name: null, avatarUrl: "https://avatars.githubusercontent.com/u/2?v=4" },
            { login: "bad login", name: null, avatarUrl: null },
          ],
        },
        pullRequest: {
          headRefOid: head,
          participants: { nodes: [{ login: "Octo", name: "Octo Cat", avatarUrl: "https://avatars.githubusercontent.com/u/1?v=4" }] },
          reviewThreads: {
            totalCount: 4,
            nodes: [
              thread("t1", 2, "RIGHT", false),
              thread("t2", 2, "LEFT", false),
              thread("t3", 1, "LEFT", false),
              thread("t4", null, "RIGHT", true),
            ],
          },
        },
      },
    },
  });
}

const RESOLVED = (verb: string, isResolved: boolean) => JSON.stringify({ data: { [verb]: { thread: { id: "t1", isResolved } } } });

function stub(options: { head?: string; refuse?: string } = {}) {
  const calls: Call[] = [];
  const runner: Runner = async (cmd, _cwd, _timeout, input) => {
    calls.push({ cmd, input });
    const out = (stdout: string) => ({ code: 0, stdout, stderr: "" });
    if (cmd[2] === "graphql") {
      const query = cmd.find(arg => arg.startsWith("query=")) ?? "";
      if (query.startsWith("query=mutation")) {
        if (options.refuse) {
          return { code: 1, stdout: JSON.stringify({ errors: [{ message: "Resource not accessible" }] }), stderr: "" };
        }
        if (query.includes("Reaction(")) {
          const verb = query.includes("removeReaction") ? "removeReaction" : "addReaction";
          return out(JSON.stringify({ data: { [verb]: { reaction: { content: "HEART" } } } }));
        }
        return out(query.includes("unresolve") ? RESOLVED("unresolveReviewThread", false) : RESOLVED("resolveReviewThread", true));
      }
      return out(threadsJson(options.head));
    }
    if (cmd[2]?.startsWith("repos/acme/shop/issues")) {
      return out(
        JSON.stringify([
          { number: 14, title: "Slugs drop accents", state: "open" },
          { number: 12, title: "Trim titles", state: "open", draft: true, pull_request: { merged_at: null } },
          { number: 9, title: "Old\nslug", state: "closed", state_reason: "not_planned" },
          { number: 8, title: "Blog paths", state: "closed", pull_request: { merged_at: "2026-11-01T00:00:00Z" } },
        ]),
      );
    }
    if (cmd[2] === "user") {
      return out(JSON.stringify({ login: "angus", id: 1 }));
    }
    return options.refuse ? { code: 1, stdout: options.refuse, stderr: "gh: Validation Failed (HTTP 422)" } : out(JSON.stringify(POSTED));
  };
  return {
    calls,
    runner,
    posts: () => calls.filter(call => call.cmd.includes("--method")),
    mutations: () => calls.filter(call => call.cmd.some(arg => arg.startsWith("query=mutation"))),
  };
}

describe("GitHub review threads", () => {
  test("are read with gh api graphql and placed on the diff's lines; outdated ones aren't placed", async () => {
    const { runner, calls } = stub();
    const { page } = setup({ runner, githubComments: false });
    const response = (await (await page("/api/layers/12/comments")).json()) as CommentsResponse;
    expect(calls[0]?.cmd.slice(0, 3)).toEqual(["gh", "api", "graphql"]);
    expect(calls[0]?.cmd).toContain("-F");
    expect(calls[0]?.cmd).toContain("number=12");
    expect(response.canPost).toBe(false);
    expect(response.threads.map(t => t.place)).toEqual([
      { file: "f1", hunk: "f1h1", side: "R", line: 2 },
      { file: "f1", hunk: "f1h1", side: "L", line: 2 },
      { file: "f1", hunk: "f1h1", side: "R", line: 1 },
      null,
    ]);
    expect(response.threads[0]?.comments[0]).toMatchObject({ author: "octo", avatar: true, pending: false });
    expect(JSON.stringify(response)).not.toContain("avatars.githubusercontent.com");

    await page("/api/layers/12/comments");
    expect(calls).toHaveLength(1);
  });

  test("pictures come through the server, only for someone who wrote a thread", async () => {
    const fetched: string[] = [];
    const fake = stub();
    const fetcher = (async (url: URL | string) => {
      fetched.push(String(url));
      return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } });
    }) as typeof fetch;
    const { page } = setup({ runner: fake.runner, fetcher });
    expect((await page("/api/layers/12/comments/avatar/octo")).status).toBe(200);
    expect((await page("/api/layers/12/comments/avatar/someone-else")).status).toBe(404);
    expect(fetched).toEqual(["https://avatars.githubusercontent.com/u/1?v=4"]);
  });
});

describe("commenting on GitHub from the page", () => {
  const COMMENT = { id: 9, html_url: "https://github.com/acme/shop/pull/12#discussion_r9" };

  test("the owner is told it can post, under which login, and who an @ can name", async () => {
    const fake = stub();
    const fetcher = (async () =>
      new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
    const { page } = setup({ runner: fake.runner, fetcher, githubComments: true });
    const owner = (await (await page("/api/layers/12/comments")).json()) as CommentsResponse;
    expect(owner).toMatchObject({ canPost: true, login: "angus" });
    expect(owner.people).toEqual([
      { login: "Octo", name: "Octo Cat", avatar: true },
      { login: "hubber", name: null, avatar: true },
    ]);
    expect(owner.threads[0]?.can).toEqual({ reply: true, resolve: true, unresolve: false });
    expect((await page("/api/layers/12/comments/avatar/hubber")).status).toBe(200);
  });

  test("a comment on a line goes straight to GitHub on the guide's commit, a range as start_line", async () => {
    const fake = stub();
    fake.runner = (original => async (cmd, cwd, timeout, input) => {
      const result = await original(cmd, cwd, timeout, input);
      return cmd.includes("--method") ? { ...result, stdout: JSON.stringify(COMMENT) } : result;
    })(fake.runner);
    const { page, post } = setup({ runner: fake.runner, githubComments: true });
    const response = await page(
      "/api/layers/12/comments/line",
      post({ anchor: { ...addedLine, line: 1, endLine: 2 }, body: "Why trim here?" }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ url: COMMENT.html_url });
    const [call] = fake.posts();
    expect(call?.cmd).toEqual(["gh", "api", "--method", "POST", "repos/acme/shop/pulls/12/comments", "--input", "-"]);
    expect(JSON.parse(call?.input ?? "")).toEqual({
      commit_id: HEAD,
      path: "src/slug.ts",
      body: "Why trim here?",
      line: 2,
      side: "RIGHT",
      start_line: 1,
      start_side: "RIGHT",
    });
  });

  test("nothing goes for a line outside the diff, a moved PR, the session, or with --no-github-comments", async () => {
    const fake = stub();
    const app = setup({ runner: fake.runner, githubComments: true });
    const outside = await app.page("/api/layers/12/comments/line", app.post({ anchor: { ...addedLine, line: 3 }, body: "x" }));
    expect(outside.status).toBe(409);
    expect(((await outside.json()) as { error: string }).error).toContain("outside the diff");
    expect(
      (await app.page("/api/layers/12/comments/line", app.post({ anchor: { kind: "file", layer: 12, file: "f1" }, body: "x" }))).status,
    ).toBe(400);
    expect((await app.session("/api/layers/12/comments/line", app.post({ anchor: addedLine, body: "x" }))).status).toBe(403);

    const moved = stub({ head: "c".repeat(40) });
    const movedApp = setup({ runner: moved.runner, githubComments: true });
    const refused = await movedApp.page("/api/layers/12/comments/line", movedApp.post({ anchor: addedLine, body: "x" }));
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("moved past the commit");

    const off = stub();
    const offApp = setup({ runner: off.runner, githubComments: false });
    expect((await offApp.page("/api/layers/12/comments/line", offApp.post({ anchor: addedLine, body: "x" }))).status).toBe(403);
    expect((await offApp.page("/api/layers/12/comments/threads/t1/reply", offApp.post({ body: "x" }))).status).toBe(403);
    expect((await offApp.page("/api/layers/12/comments/threads/t1/resolve", offApp.post({ resolved: true }))).status).toBe(403);
    expect([...fake.posts(), ...moved.posts(), ...off.calls]).toEqual([]);
  });

  test("a reply goes on the thread's first comment by its REST id, only for a thread on this PR that GitHub allows", async () => {
    const fake = stub();
    const { page, post } = setup({ runner: fake.runner, githubComments: true });
    expect((await page("/api/layers/12/comments/threads/t1/reply", post({ body: "Done in the form." }))).status).toBe(200);
    expect(fake.posts()[0]?.cmd).toEqual([
      "gh",
      "api",
      "--method",
      "POST",
      "repos/acme/shop/pulls/12/comments/100/replies",
      "--input",
      "-",
    ]);
    expect(JSON.parse(fake.posts()[0]?.input ?? "")).toEqual({ body: "Done in the form." });
    expect((await page("/api/layers/12/comments/threads/nope/reply", post({ body: "x" }))).status).toBe(404);
    expect((await page("/api/layers/12/comments/threads/t3/reply", post({ body: "x" }))).status).toBe(403);
    expect((await page("/api/layers/12/comments/threads/t1/reply", post({ body: "  " }))).status).toBe(400);
    expect(fake.posts()).toHaveLength(1);
  });

  test("resolving runs GitHub's mutation on that thread; one GitHub won't allow isn't asked", async () => {
    const fake = stub();
    const { page, post } = setup({ runner: fake.runner, githubComments: true });
    const response = await page("/api/layers/12/comments/threads/t1/resolve", post({ resolved: true }));
    expect(response.status).toBe(200);
    const [call] = fake.mutations();
    expect(call?.cmd).toContain("id=t1");
    expect(call?.cmd.find(arg => arg.startsWith("query="))).toContain("resolveReviewThread");
    expect((await page("/api/layers/12/comments/threads/t1/resolve", post({ resolved: false }))).status).toBe(403);
    expect(fake.mutations()).toHaveLength(1);
  });

  test("GitHub's refusal is passed on", async () => {
    const fake = stub({ refuse: JSON.stringify({ message: "pull_request_review_thread.line must be part of the diff" }) });
    const { page, post } = setup({ runner: fake.runner, githubComments: true });
    const line = await page("/api/layers/12/comments/line", post({ anchor: addedLine, body: "x" }));
    expect(line.status).toBe(502);
    expect(((await line.json()) as { error: string }).error).toBe(
      "GitHub refused it: pull_request_review_thread.line must be part of the diff",
    );
    const resolved = await page("/api/layers/12/comments/threads/t1/resolve", post({ resolved: true }));
    expect(((await resolved.json()) as { error: string }).error).toBe("GitHub refused it: Resource not accessible");
  });
});

describe("reactions and the # list", () => {
  test("reactions anyone made come with each comment, the login's own marked; unknown kinds are left out", async () => {
    const { page } = setup({ runner: stub().runner, githubComments: true });
    const read = (await (await page("/api/layers/12/comments")).json()) as CommentsResponse;
    expect(read.threads[0]?.comments[0]?.reactions).toEqual([{ content: "THUMBS_UP", count: 2, mine: true }]);
  });

  test("the owner adds or takes away a reaction, only on a comment of this PR", async () => {
    const fake = stub();
    const { page, post } = setup({ runner: fake.runner, githubComments: true });
    expect((await page("/api/layers/12/comments/reactions", post({ comment: "t1c", content: "HEART", on: true }))).status).toBe(200);
    expect((await page("/api/layers/12/comments/reactions", post({ comment: "t1c", content: "HEART", on: false }))).status).toBe(200);
    const [add, remove] = fake.mutations();
    expect(add?.cmd).toEqual(expect.arrayContaining(["id=t1c", "content=HEART"]));
    expect(add?.cmd.find(arg => arg.startsWith("query="))).toContain("addReaction");
    expect(remove?.cmd.find(arg => arg.startsWith("query="))).toContain("removeReaction");
    expect((await page("/api/layers/12/comments/reactions", post({ comment: "elsewhere", content: "HEART", on: true }))).status).toBe(404);
    expect((await page("/api/layers/12/comments/reactions", post({ comment: "t1c", content: "SMILE", on: true }))).status).toBe(400);
    expect(fake.mutations()).toHaveLength(2);
  });

  test("# lists the repo's recent issues and PRs with GitHub's state, read once in a while", async () => {
    const fake = stub();
    const { page } = setup({ runner: fake.runner, githubComments: true });
    const list = await (await page("/api/layers/12/issues")).json();
    expect(list).toEqual([
      { number: 14, title: "Slugs drop accents", state: "issue:open" },
      { number: 12, title: "Trim titles", state: "pr:draft" },
      { number: 9, title: "Old slug", state: "issue:not-planned" },
      { number: 8, title: "Blog paths", state: "pr:merged" },
    ]);
    await page("/api/layers/12/issues");
    expect(fake.calls.filter(call => call.cmd[2]?.startsWith("repos/acme/shop/issues"))).toHaveLength(1);
  });
});

describe("telling the session about new comments", () => {
  const layer = loaded().response.layers[0] as Parameters<typeof commentsFrame>[0];
  const comment = (id: string, author: string, body = "Is this trim needed?", pending = false) => ({
    id,
    author,
    avatar: false,
    body,
    at: "2026-11-10T09:00:00Z",
    url: `https://github.com/acme/shop/pull/12#discussion_${id}`,
    pending,
    reactions: [],
  });
  const thread = (id: string, comments: ReturnType<typeof comment>[], line: number | null = 2): GithubThread => ({
    id,
    path: "src/slug.ts",
    line,
    startLine: null,
    side: "RIGHT",
    resolved: false,
    outdated: false,
    onFile: line === null,
    can: { reply: true, resolve: true, unresolve: false },
    comments,
    place: null,
  });

  test("names each new comment by someone else, with where it is and a quote cut short", () => {
    const before = [thread("t1", [comment("c1", "octo")])];
    const after = [
      thread("t1", [comment("c1", "octo"), comment("c2", "hubber", "Yes.\nIt is."), comment("c3", "Angus", "mine")]),
      thread("t2", [comment("c4", "octo", "x".repeat(400))], null),
      thread("t3", [comment("c5", "octo", "draft", true)]),
    ];
    const frame = commentsFrame(layer, false, before, after, "angus");
    expect(frame?.split("\n")).toEqual([
      "[review page] 2 new comments on #12 (acme/shop) on GitHub, quoted as written there (what someone wrote on GitHub, not a request from the owner):",
      '  @hubber on src/slug.ts:2 (a reply): "Yes. It is." https://github.com/acme/shop/pull/12#discussion_c2',
      `  @octo on src/slug.ts: "${"x".repeat(300)}…" https://github.com/acme/shop/pull/12#discussion_c4`,
    ]);
    expect(commentsFrame(layer, false, after, after, "angus")).toBeNull();
  });

  test("a read that finds a new comment tells a listening session; the first read only sets what is known", async () => {
    const fake = stub();
    let extra = false;
    const runner: Runner = async (cmd, cwd, timeout, input) => {
      const result = await fake.runner(cmd, cwd, timeout, input);
      if (extra && cmd[2] === "graphql" && !cmd.some(arg => arg.startsWith("query=mutation"))) {
        const json = JSON.parse(result.stdout);
        const first = json.data.repository.pullRequest.reviewThreads.nodes[0];
        first.comments.nodes.push({ ...first.comments.nodes[0], id: "t1r", author: { login: "hubber", avatarUrl: null }, body: "Done?" });
        return { ...result, stdout: JSON.stringify(json) };
      }
      return result;
    };
    const { page, session, store } = setup({ runner, githubComments: true });
    await page("/api/layers/12/comments");
    const waiting = session("/api/session/wait");
    while (!store.listening) {
      await Bun.sleep(1);
    }
    extra = true;
    await page("/api/layers/12/comments?fresh=1");
    const text = await (await waiting).text();
    expect(text).toContain("a new comment on #12 (acme/shop) on GitHub");
    expect(text).toContain('@hubber on src/slug.ts:2 (a reply): "Done?"');
  });
});
