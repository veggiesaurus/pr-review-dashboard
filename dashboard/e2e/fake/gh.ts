// A stand-in for the gh CLI, run as `gh` by the dashboard's server in the e2e tests. It answers every call the
// server makes from the scenario file at $PRG_FAKE (see github.ts), writes back what a call changes, and appends each
// call to $PRG_FAKE_LOG as a line of JSON, {args, input}, so a test can check what was sent to GitHub.
import { appendFileSync, readFileSync, renameSync, writeFileSync } from "node:fs";

import { type Artifact, ago, avatarUrl, type Check, type Comment, type Reaction, type Scenario, type Thread } from "./github";

const args = process.argv.slice(2);
if (!process.env.PRG_FAKE) {
  console.error("the fake gh needs PRG_FAKE");
  process.exit(2);
}
const statePath = process.env.PRG_FAKE;
const s: Scenario = JSON.parse(readFileSync(statePath, "utf8"));
const input = args.includes("--input") ? await Bun.stdin.text() : undefined;
if (process.env.PRG_FAKE_LOG) {
  appendFileSync(process.env.PRG_FAKE_LOG, `${JSON.stringify({ args, ...(input !== undefined && { input }) })}\n`);
}

function save() {
  writeFileSync(`${statePath}.tmp`, JSON.stringify(s, null, 2));
  renameSync(`${statePath}.tmp`, statePath);
}

function out(value: unknown): never {
  console.log(typeof value === "string" ? value : JSON.stringify(value));
  process.exit(0);
}

function fail(stderr: string, stdout?: unknown): never {
  if (stdout !== undefined) {
    console.log(JSON.stringify(stdout));
  }
  console.error(stderr);
  process.exit(1);
}

// The value of -f or -F NAME=VALUE.
function field(name: string) {
  for (let i = 0; i < args.length - 1; i++) {
    if ((args[i] === "-f" || args[i] === "-F") && args[i + 1]?.startsWith(`${name}=`)) {
      return args[i + 1]?.slice(name.length + 1) ?? null;
    }
  }
  return null;
}

const joined = args.join(" ");
const failure = s.failures.find(f => joined.includes(f.match));
if (failure) {
  fail(failure.stderr);
}

if (args[0] === "auth") {
  fail("no token in the fake gh");
}

if (args[0] === "pr" && args[1] === "ready") {
  if (s.readyRefusal) {
    fail(s.readyRefusal);
  }
  s.draft = args.includes("--undo");
  save();
  process.exit(0);
}

if (args[0] !== "api") {
  fail(`gh ${args[0]}: not in the fake`);
}

const av = (login: string) => avatarUrl(s, login);
const me = s.users[0] ?? { login: "owner", name: null, id: 1 };

const rest = args.slice(1);
const method = rest.includes("--method") ? rest[rest.indexOf("--method") + 1] : "GET";
const path =
  rest.find((a, i) => !a.startsWith("-") && !["-f", "-F", "--jq", "--method", "-H", "--input"].includes(rest[i - 1] ?? "")) ?? "";

if (path === "user") {
  out(args.includes("--jq") ? { id: me.id, login: me.login, name: me.name, avatar: av(me.login) } : { ...me, avatar_url: av(me.login) });
}

if (path === "graphql") {
  out(graphql(field("query") ?? ""));
}

const repoPath = `repos/${s.repo}`;
if (path.startsWith(`${repoPath}/issues?`)) {
  out(
    s.items.map(item => ({
      number: item.number,
      title: item.title,
      state: item.state,
      state_reason: item.reason ?? null,
      draft: item.pr?.draft ?? false,
      ...(item.pr && { pull_request: { merged_at: item.pr.merged ? ago(60 * 24 * 4) : null } }),
    })),
  );
}

if (path.startsWith(`${repoPath}/rules/branches/`)) {
  out([{ type: "required_status_checks", parameters: { required_status_checks: s.required.map(context => ({ context })) } }]);
}

if (path.startsWith(`${repoPath}/compare/`)) {
  out(String(s.behind));
}

if (path.startsWith(`${repoPath}/pulls/${s.number}/artifacts`)) {
  out(s.artifacts.map(artifactJson));
}

if (method === "POST") {
  const body = JSON.parse(input ?? "{}") as Record<string, unknown>;
  const reply = path.match(new RegExp(`^${repoPath}/pulls/${s.number}/comments/(\\d+)/replies$`));
  if (reply) {
    const thread = s.threads.find(t => t.comments[0]?.id === Number(reply[1]));
    if (!thread) {
      fail("gh: Not Found (HTTP 404)", { message: "Not Found" });
    }
    out(addComment(thread, String(body.body)));
  }
  if (path === `${repoPath}/pulls/${s.number}/comments`) {
    if (body.commit_id !== s.liveHead) {
      fail("gh: Validation Failed (HTTP 422)", { message: "commit_id is not part of the pull request" });
    }
    const thread: Thread = {
      id: `T_${s.nextId}`,
      path: String(body.path),
      line: Number(body.line),
      startLine: body.start_line === undefined ? null : Number(body.start_line),
      side: body.side === "LEFT" ? "LEFT" : "RIGHT",
      comments: [],
    };
    s.threads.push(thread);
    out(addComment(thread, String(body.body)));
  }
}

if (path.startsWith(`${repoPath}/pulls/`) && args.includes("--jq")) {
  // .stack.number: not part of a stack on GitHub.
  out("null");
}

fail(`gh: ${method} ${path}: not in the fake (HTTP 404)`, { message: "Not Found" });

function addComment(thread: Thread, body: string) {
  const comment: Comment = { id: s.nextId++, author: me.login, body, at: ago(0) };
  thread.comments.push(comment);
  save();
  return { id: comment.id, html_url: `https://github.com/${s.repo}/pull/${s.number}#discussion_r${comment.id}` };
}

function artifactJson(a: Artifact) {
  return {
    number: a.number,
    name: a.name,
    type: a.type,
    // The server asks gh's --jq to drop an HTML artifact's body.
    body: a.type === "embedded_html" ? null : a.body,
    commit_oid: a.commit,
    creator: { login: a.creator },
    updated_at: ago(a.minutesAgo),
  };
}

function graphql(query: string) {
  if (query.includes("mutation")) {
    return mutation(query);
  }
  if (query.includes("query Live(")) {
    return { data: { repository: { pullRequest: live() } } };
  }
  if (query.includes("mentionableUsers")) {
    const users = s.users.map(u => ({ login: u.login, name: u.name, avatarUrl: av(u.login) }));
    const talked = new Set(s.threads.flatMap(t => t.comments.map(c => c.author)));
    return {
      data: {
        repository: {
          mentionableUsers: { nodes: users },
          pullRequest: {
            headRefOid: s.liveHead,
            participants: { nodes: users.filter(u => talked.has(u.login) || u.login === me.login) },
            reviewThreads: { totalCount: s.threads.length, nodes: s.threads.map(threadJson) },
          },
        },
      },
    };
  }
  if (query.includes("query Ref(")) {
    return { data: { repository: { issueOrPullRequest: ref(Number(field("number"))) } } };
  }
  if (query.includes("query Commit(")) {
    const sha = field("sha") ?? "";
    return {
      data: {
        repository: {
          object: {
            __typename: "Commit",
            oid: sha,
            messageHeadline: "serves posts under /blog",
            committedDate: ago(60 * 30),
            additions: 3,
            deletions: 3,
            changedFilesIfAvailable: 2,
            url: `https://github.com/${s.repo}/commit/${sha}`,
            author: { name: me.name, user: { login: me.login, avatarUrl: av(me.login) } },
            statusCheckRollup: null,
          },
        },
      },
    };
  }
  fail("gh: unknown query in the fake", { errors: [{ type: "NOT_FOUND", message: "unknown query in the fake gh" }] });
}

function mutation(query: string) {
  const id = field("id") ?? "";
  const verb = query.match(/\{\s*(\w+)\(input/)?.[1] ?? "";
  if (verb === "resolveReviewThread" || verb === "unresolveReviewThread") {
    const thread = s.threads.find(t => t.id === id);
    if (!thread) {
      fail("gh: Could not resolve to a node", {
        errors: [{ type: "NOT_FOUND", message: `Could not resolve to a node with the global id of '${id}'` }],
      });
    }
    thread.resolved = verb === "resolveReviewThread";
    save();
    return { data: { [verb]: { thread: { id, isResolved: thread.resolved } } } };
  }
  if (verb === "addReaction" || verb === "removeReaction") {
    const content = field("content") as Reaction;
    const comment = s.threads.flatMap(t => t.comments).find(c => `C_${c.id}` === id);
    if (!comment) {
      fail("gh: Could not resolve to a node", {
        errors: [{ type: "NOT_FOUND", message: `Could not resolve to a node with the global id of '${id}'` }],
      });
    }
    const who = new Set(comment.reactions?.[content] ?? []);
    if (verb === "addReaction") {
      who.add(me.login);
    } else {
      who.delete(me.login);
    }
    comment.reactions = { ...comment.reactions, [content]: [...who] };
    save();
    return { data: { [verb]: { reaction: { content } } } };
  }
  fail(`gh: mutation ${verb} not in the fake`, { errors: [{ type: "NOT_FOUND", message: `${verb} is not in the fake gh` }] });
}

function threadJson(t: Thread) {
  return {
    id: t.id,
    isResolved: Boolean(t.resolved),
    isOutdated: Boolean(t.outdated),
    path: t.path,
    line: t.line,
    startLine: t.startLine ?? null,
    diffSide: t.side ?? "RIGHT",
    subjectType: t.line === null ? "FILE" : "LINE",
    viewerCanReply: true,
    viewerCanResolve: !t.resolved,
    viewerCanUnresolve: Boolean(t.resolved),
    comments: {
      nodes: t.comments.map(c => ({
        id: `C_${c.id}`,
        databaseId: c.id,
        author: { login: c.author, avatarUrl: av(c.author) },
        body: c.body,
        createdAt: c.at,
        url: `https://github.com/${s.repo}/pull/${s.number}#discussion_r${c.id}`,
        state: "SUBMITTED",
        reactionGroups: Object.entries(c.reactions ?? {})
          .filter(([, who]) => who.length > 0)
          .map(([content, who]) => ({ content, viewerHasReacted: who.includes(me.login), reactors: { totalCount: who.length } })),
      })),
    },
  };
}

function checkJson(c: Check, n: number) {
  if (c.kind === "status") {
    return { __typename: "StatusContext", context: c.context, state: c.state, targetUrl: c.url ?? null, createdAt: ago(10) };
  }
  const status = c.status ?? "COMPLETED";
  const started = c.minutesAgo ?? 10;
  return {
    __typename: "CheckRun",
    name: c.name,
    status,
    conclusion: status === "COMPLETED" ? (c.conclusion ?? "SUCCESS") : null,
    startedAt: ago(started),
    completedAt: status === "COMPLETED" ? ago(started - 3) : null,
    detailsUrl: `https://github.com/${s.repo}/actions/runs/9001/job/${n + 1}`,
    checkSuite: { workflowRun: { workflow: { name: c.workflow ?? "CI" } } },
  };
}

function live() {
  const author = { __typename: "User", login: me.login, avatarUrl: av(me.login) };
  return {
    state: s.state,
    isDraft: s.draft,
    reviewDecision: s.decision,
    mergeable: s.mergeable,
    mergeStateStatus: s.mergeState,
    headRefOid: s.liveHead,
    headRefName: "feature",
    baseRefName: "main",
    url: `https://github.com/${s.repo}/pull/${s.number}`,
    body: "",
    createdAt: ago(60 * 48),
    author,
    latestReviews: { nodes: s.reviews.map(r => ({ state: r.state, author: { login: r.login, avatarUrl: av(r.login) } })) },
    reviewRequests: {
      nodes: s.requested.map(r => ({
        requestedReviewer:
          "team" in r ? { __typename: "Team", name: r.team } : { __typename: "User", login: r.login, avatarUrl: av(r.login) },
      })),
    },
    comments: { nodes: [] },
    commits: { nodes: [{ commit: { deployments: { nodes: [] }, statusCheckRollup: { contexts: { nodes: s.checks.map(checkJson) } } } }] },
  };
}

function ref(n: number) {
  const item = s.items.find(i => i.number === n);
  if (!item) {
    fail("gh: Could not resolve to an issue or pull request", {
      errors: [{ type: "NOT_FOUND", message: `Could not resolve to an issue or pull request with the number of ${n}.` }],
    });
  }
  const common = {
    number: n,
    title: item.title,
    updatedAt: ago(60 * 6),
    author: { login: "bkoh", avatarUrl: av("bkoh") },
    labels: { nodes: [{ name: "bug", color: "d73a4a" }] },
  };
  if (!item.pr) {
    return {
      __typename: "Issue",
      ...common,
      url: `https://github.com/${s.repo}/issues/${n}`,
      state: item.state.toUpperCase(),
      stateReason: item.reason?.toUpperCase() ?? null,
      comments: { totalCount: 4 },
    };
  }
  return {
    __typename: "PullRequest",
    ...common,
    url: `https://github.com/${s.repo}/pull/${n}`,
    state: item.pr.merged ? "MERGED" : item.state.toUpperCase(),
    isDraft: Boolean(item.pr.draft),
    baseRefName: "main",
    headRefName: `branch-${n}`,
    additions: 120,
    deletions: 14,
    changedFiles: 6,
    commits: {
      nodes: [
        {
          commit: {
            statusCheckRollup: { contexts: { checkRunCountsByState: [{ state: "SUCCESS", count: 7 }], statusContextCountsByState: [] } },
          },
        },
      ],
    },
  };
}
