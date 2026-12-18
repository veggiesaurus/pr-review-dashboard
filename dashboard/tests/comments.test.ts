import { describe, expect, test } from "bun:test";
import { commentsFrame, type Runner } from "../server/comments";
import type { CommentsResponse, GithubThread, PostPreview } from "../shared/comments";
import type { Message } from "../shared/messages";
import { addedLine, GUEST_CODE, loaded, setup } from "./helpers";

type Call = { cmd: string[]; input?: string };

const HEAD = "a".repeat(40);
const POSTED = { id: 7, html_url: "https://github.com/acme/shop/pull/12#pullrequestreview-7", state: "PENDING" };

function threadsJson(head = HEAD, pending = 0) {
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
          reviews: { totalCount: pending },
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

function stub(options: { head?: string; pending?: number; refuse?: string } = {}) {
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
      return out(threadsJson(options.head, options.pending));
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

async function withNotes(options: Parameters<typeof stub>[0] = {}, githubComments = true) {
  const fake = stub(options);
  const app = setup({ runner: fake.runner, githubComments });
  await app.page("/api/messages", app.post({ kind: "note", text: "Trim in the form instead.", anchor: addedLine }));
  await app.page("/api/messages", app.post({ kind: "note", text: "Both lines", anchor: { ...addedLine, side: "L" } }));
  await app.page("/api/messages", app.post({ kind: "note", text: "Nice section", anchor: { kind: "section", layer: 12, index: 0 } }));
  await app.page("/api/messages", app.post({ kind: "chat", text: "a question" }));
  fake.calls.length = 0;
  return { ...app, ...fake };
}

describe("GitHub review threads", () => {
  test("are read with gh api graphql and placed on the diff's lines; outdated ones aren't placed", async () => {
    const { page, calls } = await withNotes({}, false);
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

describe("posting notes as a review", () => {
  const preview = (page: ReturnType<typeof setup>["page"], post: ReturnType<typeof setup>["post"], body: unknown) =>
    page("/api/layers/12/comments/preview", post(body));

  test("is off without --github-comments, and nothing runs", async () => {
    const { page, post, calls } = await withNotes({}, false);
    expect((await preview(page, post, { ids: ["m1"], mode: "pending" })).status).toBe(403);
    const posted = await page("/api/layers/12/comments/post", post({ ids: ["m1"], mode: "pending", confirm: "0".repeat(64) }));
    expect(posted.status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("only the page may ask, never the session", async () => {
    const { session, post, calls } = await withNotes();
    expect((await session("/api/layers/12/comments/preview", post({ ids: ["m1"], mode: "pending" }))).status).toBe(403);
    expect((await session("/api/layers/12/comments/post", post({ ids: ["m1"], mode: "now", confirm: "0".repeat(64) }))).status).toBe(403);
    expect(calls).toEqual([]);
  });

  test("the preview shows the login, the PR, the commit and each comment; only notes on lines of this diff go", async () => {
    const { page, post, calls } = await withNotes();
    const shown = (await (await preview(page, post, { ids: ["m1", "m2", "m3", "m4", "m99"], mode: "pending" })).json()) as PostPreview;
    expect(calls.map(call => call.cmd.slice(0, 3).join(" ")).sort()).toEqual(["gh api graphql", "gh api user"]);
    expect(shown).toMatchObject({ login: "angus", repo: "acme/shop", number: 12, commit: HEAD, mode: "pending", pendingExists: false });
    expect(shown.comments).toEqual([
      { id: "m1", path: "src/slug.ts", line: 2, side: "RIGHT", body: "Trim in the form instead." },
      { id: "m2", path: "src/slug.ts", line: 2, side: "LEFT", body: "Both lines" },
    ]);
    expect(shown.refused).toEqual([
      { id: "m3", reason: "only a note on a line can be an inline comment" },
      { id: "m4", reason: "not one of your notes" },
      { id: "m99", reason: "not one of your notes" },
    ]);
  });

  test("a note marked as a nit or a question says so on GitHub, and one marked as a fix goes as written", async () => {
    const { page, post } = await withNotes();
    for (const intent of ["nit", "question", "fix"]) {
      await page("/api/messages", post({ kind: "note", text: "rename this", anchor: addedLine, intent }));
    }
    const shown = (await (await preview(page, post, { ids: ["m5", "m6", "m7"], mode: "pending" })).json()) as PostPreview;
    expect(shown.comments.map(comment => comment.body)).toEqual(["nit: rename this", "question: rename this", "rename this"]);
  });

  test("a typed-name guest's mention goes without its @, so GitHub pings no one; a GitHub login keeps it", async () => {
    const { page, post, people } = await withNotes();
    people.issue({ id: -5, login: "", name: "Alex Smith", avatar: "" });
    await page("/api/messages", post({ kind: "note", text: "@Alex Smith and @gus, see", anchor: addedLine }));
    const shown = (await (await preview(page, post, { ids: ["m5"], mode: "pending" })).json()) as PostPreview;
    expect(shown.comments.map(comment => comment.body)).toEqual(["Alex Smith and @gus, see"]);
  });

  test("posts exactly what was shown, as a pending review by default, and marks the notes", async () => {
    const { page, post, store, calls, posts } = await withNotes();
    const shown = (await (await preview(page, post, { ids: ["m1", "m2"], mode: "pending" })).json()) as PostPreview;
    const response = await page("/api/layers/12/comments/post", post({ ids: ["m1", "m2"], mode: "pending", confirm: shown.confirm }));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ posted: 2, url: POSTED.html_url, pending: true });
    expect(posts()).toHaveLength(1);
    const [call] = posts();
    expect(call?.cmd).toEqual(["gh", "api", "--method", "POST", "repos/acme/shop/pulls/12/reviews", "--input", "-"]);
    expect(JSON.parse(call?.input ?? "")).toEqual({
      commit_id: HEAD,
      comments: [
        { path: "src/slug.ts", body: "Trim in the form instead.", line: 2, side: "RIGHT" },
        { path: "src/slug.ts", body: "Both lines", line: 2, side: "LEFT" },
      ],
    });
    expect(calls.filter(c => c.cmd[2] === "user")).toHaveLength(2);
    expect(store.messages.map(m => m.id)).toEqual(["m3", "m4"]);
  });

  test("a note on an unchanged line outside the diff stays off GitHub", async () => {
    const { page, post } = await withNotes();
    await page("/api/messages", post({ kind: "note", text: "brace", anchor: { ...addedLine, line: 3 } }));
    const shown = (await (await preview(page, post, { ids: ["m5"], mode: "pending" })).json()) as PostPreview;
    expect(shown.comments).toEqual([]);
    expect(shown.refused).toEqual([
      { id: "m5", reason: "it is on unchanged lines outside the diff, which GitHub doesn't take comments on" },
    ]);
  });

  test("post now sends the event and the summary, keeps the notes if asked, and a range goes as start_line", async () => {
    const { page, post, store, posts } = await withNotes();
    await page("/api/messages", post({ kind: "note", text: "range", anchor: { ...addedLine, line: 1, endLine: 2 } }));
    const ask = { ids: ["m5"], mode: "now", summary: "Two small things." };
    const shown = (await (await preview(page, post, ask)).json()) as PostPreview;
    expect((await page("/api/layers/12/comments/post", post({ ...ask, confirm: shown.confirm, keep: true }))).status).toBe(200);
    expect(JSON.parse(posts()[0]?.input ?? "")).toEqual({
      commit_id: HEAD,
      body: "Two small things.",
      event: "COMMENT",
      comments: [{ path: "src/slug.ts", body: "range", line: 2, side: "RIGHT", start_line: 1, start_side: "RIGHT" }],
    });
    expect(store.find("m5")?.posted).toMatchObject({ pending: false, url: POSTED.html_url });
    const again = (await (await preview(page, post, ask)).json()) as PostPreview;
    expect(again.refused).toEqual([{ id: "m5", reason: "already on GitHub" }]);
  });

  test("nothing is posted when the notes changed since the preview, or the confirmation is wrong", async () => {
    const { page, post, posts } = await withNotes();
    const shown = (await (await preview(page, post, { ids: ["m1"], mode: "pending" })).json()) as PostPreview;
    await page("/api/messages/m1", {
      method: "PATCH",
      body: JSON.stringify({ text: "changed" }),
      headers: { "content-type": "application/json" },
    });
    expect((await page("/api/layers/12/comments/post", post({ ids: ["m1"], mode: "pending", confirm: shown.confirm }))).status).toBe(409);
    expect((await page("/api/layers/12/comments/post", post({ ids: ["m1"], mode: "now", confirm: shown.confirm }))).status).toBe(409);
    expect(posts()).toEqual([]);
  });

  test("nothing is posted when the PR has moved past the guide's commit, or a pending review is already open", async () => {
    const moved = await withNotes({ head: "c".repeat(40) });
    const refused = await preview(moved.page, moved.post, { ids: ["m1"], mode: "now" });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toContain("moved past the commit");

    const busy = await withNotes({ pending: 1 });
    const shown = (await (await preview(busy.page, busy.post, { ids: ["m1"], mode: "pending" })).json()) as PostPreview;
    expect(shown.pendingExists).toBe(true);
    expect(
      (await busy.page("/api/layers/12/comments/post", busy.post({ ids: ["m1"], mode: "pending", confirm: shown.confirm }))).status,
    ).toBe(409);
    expect([...moved.posts(), ...busy.posts()]).toEqual([]);
  });

  test("a guest's draft never shows in the owner's preview or goes to GitHub", async () => {
    const fake = stub();
    const { page, guest, post, store } = setup({ runner: fake.runner, githubComments: true, guestCode: () => GUEST_CODE });
    await guest("/api/messages", post({ kind: "note", text: "the guest's unsent thought", anchor: addedLine }));
    const response = await preview(page, post, { ids: ["m1"], mode: "now" });
    const text = await response.text();
    expect(text).not.toContain("unsent thought");
    const shown = JSON.parse(text) as PostPreview;
    expect(shown.refused).toEqual([{ id: "m1", reason: "not one of your notes" }]);
    const posted = await page("/api/layers/12/comments/post", post({ ids: ["m1"], mode: "now", confirm: shown.confirm }));
    expect(posted.status).toBe(400);
    expect(fake.posts()).toEqual([]);
    expect(store.find("m1")).toMatchObject({ status: "draft" });
    expect((store.find("m1") as Message).posted).toBeUndefined();
  });

  test("GitHub's refusal is passed on and the notes stay as they were", async () => {
    const { page, post, store } = await withNotes({ refuse: JSON.stringify({ message: "Validation Failed" }) });
    const shown = (await (await preview(page, post, { ids: ["m1"], mode: "now" })).json()) as PostPreview;
    const response = await page("/api/layers/12/comments/post", post({ ids: ["m1"], mode: "now", confirm: shown.confirm }));
    expect(response.status).toBe(502);
    expect(((await response.json()) as { error: string }).error).toBe("GitHub refused it: Validation Failed");
    expect((store.find("m1") as Message).posted).toBeUndefined();
  });
});

describe("commenting on GitHub from the page", () => {
  const COMMENT = { id: 9, html_url: "https://github.com/acme/shop/pull/12#discussion_r9" };

  test("the owner is told it can post, under which login, and who an @ can name; guests aren't", async () => {
    const fake = stub();
    const fetcher = (async () =>
      new Response(new Uint8Array([137, 80, 78, 71]), { headers: { "content-type": "image/png" } })) as unknown as typeof fetch;
    const { page, guest } = setup({ runner: fake.runner, fetcher, githubComments: true, guestCode: () => GUEST_CODE });
    const owner = (await (await page("/api/layers/12/comments")).json()) as CommentsResponse;
    expect(owner).toMatchObject({ canPost: true, login: "angus" });
    expect(owner.people).toEqual([
      { login: "Octo", name: "Octo Cat", avatar: true },
      { login: "hubber", name: null, avatar: true },
    ]);
    expect(owner.threads[0]?.can).toEqual({ reply: true, resolve: true, unresolve: false });
    const theirs = (await (await guest("/api/layers/12/comments")).json()) as CommentsResponse;
    expect(theirs).toMatchObject({ canPost: false, login: null, people: [] });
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

  test("a typed-name guest's @ is dropped and a GitHub login's kept", async () => {
    const fake = stub();
    const { page, post, people } = setup({ runner: fake.runner, githubComments: true });
    people.issue({ id: -5, login: "", name: "Alex Smith", avatar: "" });
    await page("/api/layers/12/comments/line", post({ anchor: addedLine, body: "@Alex Smith and @octo, see" }));
    expect(JSON.parse(fake.posts()[0]?.input ?? "").body).toBe("Alex Smith and @octo, see");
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
