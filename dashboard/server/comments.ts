import { createHash } from "node:crypto";

import { z } from "zod";
import type {
  GithubThread,
  GithubUser,
  InlinePlace,
  IssueOption,
  PostMode,
  PostPreview,
  ReactionContent,
  ReviewComment,
  ThreadPlace,
} from "../shared/comments";
import { REACTIONS } from "../shared/comments";
import { mentionPattern } from "../shared/mentions";
import type { LineAnchor, Message, Person } from "../shared/messages";
import type { Layer } from "../shared/payload";
import { resolveAnchor } from "./anchors";
import { parseJson, type RunResult } from "./exec";
import { flat } from "./format";
import type { Review } from "./review";

export type Runner = (cmd: string[], cwd: string, timeoutMs?: number, input?: string) => Promise<RunResult>;

export const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const SHA = /^[0-9a-f]{40}$/;

const THREADS_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    mentionableUsers(first: 100) { nodes { login name avatarUrl } }
    pullRequest(number: $number) {
      headRefOid
      participants(first: 50) { nodes { login name avatarUrl } }
      reviews(states: PENDING, first: 1) { totalCount }
      reviewThreads(first: 100) {
        totalCount
        nodes {
          id isResolved isOutdated path line startLine diffSide subjectType viewerCanReply viewerCanResolve viewerCanUnresolve
          comments(first: 50) {
            nodes {
              id databaseId author { login avatarUrl } body createdAt url state
              reactionGroups { content viewerHasReacted reactors { totalCount } }
            }
          }
        }
      }
    }
  }
}`;

const userNodes = z
  .object({ nodes: z.array(z.object({ login: z.string(), name: z.string().nullish(), avatarUrl: z.string().nullish() }).nullable()) })
  .nullish();

const threadsSchema = z.object({
  data: z.object({
    repository: z.object({
      mentionableUsers: userNodes,
      pullRequest: z.object({
        headRefOid: z.string(),
        participants: userNodes,
        reviews: z.object({ totalCount: z.number() }),
        reviewThreads: z.object({
          totalCount: z.number(),
          nodes: z.array(
            z.object({
              id: z.string(),
              isResolved: z.boolean(),
              isOutdated: z.boolean(),
              path: z.string(),
              line: z.number().nullish(),
              startLine: z.number().nullish(),
              diffSide: z.enum(["LEFT", "RIGHT"]).nullish(),
              subjectType: z.string().nullish(),
              viewerCanReply: z.boolean().nullish(),
              viewerCanResolve: z.boolean().nullish(),
              viewerCanUnresolve: z.boolean().nullish(),
              comments: z.object({
                nodes: z.array(
                  z.object({
                    id: z.string(),
                    databaseId: z.number().int().positive().nullish(),
                    author: z.object({ login: z.string(), avatarUrl: z.string().nullish() }).nullish(),
                    body: z.string(),
                    createdAt: z.string(),
                    url: z.string().nullish(),
                    state: z.string().nullish(),
                    reactionGroups: z
                      .array(
                        z.object({ content: z.string(), viewerHasReacted: z.boolean(), reactors: z.object({ totalCount: z.number() }) }),
                      )
                      .nullish(),
                  }),
                ),
              }),
            }),
          ),
        }),
      }),
    }),
  }),
});

export type ThreadsRead = {
  threads: GithubThread[];
  more: boolean;
  head: string | null;
  pendingReviews: number;
  // Each author's picture address stays here; the page asks for it by login.
  avatars: Map<string, string>;
  // The REST id of each thread's first comment, which GitHub's reply endpoint takes.
  replyTo: Map<string, number>;
  // Who an @ in a comment can name: the PR's participants, then the repo's mentionable users.
  people: GithubUser[];
  error: string | null;
};

const LOGIN = /^[A-Za-z0-9-]{1,39}$/;

// Owner and name for gh, only from a plain "owner/name".
export function repoOf(layer: Layer) {
  const repo = layer.meta.repo ?? "";
  return REPO.test(repo) ? repo : null;
}

// The repo under review, from its first PR or its stack: guests must be collaborators on it.
export function reviewedRepo(review: Review) {
  const { stack, layers } = review.response;
  return [layers[0]?.meta.repo, stack?.repo].find(name => name && REPO.test(name)) ?? null;
}

// The line of this layer's diff a thread is on. GitHub numbers LEFT in the base and RIGHT in the head; a comment on
// the left half of an unchanged line shows on the page's one copy of it, numbered in the head.
export function placeThread(
  layer: Layer,
  thread: Pick<GithubThread, "path" | "line" | "side" | "outdated" | "onFile">,
): ThreadPlace | null {
  if (thread.outdated || thread.onFile || thread.line === null) {
    return null;
  }
  const file = layer.files.find(f => f.path === thread.path);
  for (const hunk of file?.hunks ?? []) {
    const row = hunk.lines.find(([sign, oldNo, newNo]) =>
      thread.side === "LEFT" ? sign !== "+" && oldNo === thread.line : sign !== "-" && newNo === thread.line,
    );
    if (file && row) {
      return row[0] === "-"
        ? { file: file.id, hunk: hunk.id, side: "L", line: row[1] as number }
        : { file: file.id, hunk: hunk.id, side: "R", line: row[2] as number };
    }
  }
  return null;
}

export async function readThreads(run: Runner, cwd: string, layer: Layer): Promise<ThreadsRead> {
  const empty = (error: string): ThreadsRead => ({
    threads: [],
    more: false,
    head: null,
    pendingReviews: 0,
    avatars: new Map(),
    replyTo: new Map(),
    people: [],
    error,
  });
  const repo = repoOf(layer);
  if (!repo || !layer.meta.number) {
    return empty("this layer has no pull request on GitHub");
  }
  const [owner, name] = repo.split("/") as [string, string];
  const result = await run(
    [
      "gh",
      "api",
      "graphql",
      "-f",
      `query=${THREADS_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${layer.meta.number}`,
    ],
    cwd,
  );
  const parsed = threadsSchema.safeParse(parseJson(result.stdout));
  if (!parsed.success) {
    return empty(result.stderr.trim().slice(0, 300) || "gh api graphql failed");
  }
  const pr = parsed.data.data.repository.pullRequest;
  const avatars = new Map<string, string>();
  const replyTo = new Map<string, number>();
  const people = new Map<string, GithubUser>();
  for (const user of [...(pr.participants?.nodes ?? []), ...(parsed.data.data.repository.mentionableUsers?.nodes ?? [])]) {
    if (!user || !LOGIN.test(user.login) || people.has(user.login.toLowerCase())) {
      continue;
    }
    const picture = user.avatarUrl?.startsWith("https://") ? user.avatarUrl : null;
    if (picture && !avatars.has(user.login)) {
      avatars.set(user.login, picture);
    }
    people.set(user.login.toLowerCase(), { login: user.login, name: user.name?.trim() || null, avatar: Boolean(picture) });
  }
  const threads = pr.reviewThreads.nodes.map(node => {
    const first = node.comments.nodes[0]?.databaseId;
    if (first) {
      replyTo.set(node.id, first);
    }
    const comments = node.comments.nodes.map(comment => {
      const login = comment.author?.login ?? null;
      const picture = comment.author?.avatarUrl;
      if (login && picture?.startsWith("https://")) {
        avatars.set(login, picture);
      }
      return {
        id: comment.id,
        author: login,
        avatar: Boolean(login && avatars.has(login)),
        body: comment.body,
        at: comment.createdAt,
        url: comment.url?.startsWith("https://") ? comment.url : null,
        pending: comment.state === "PENDING",
        reactions: (comment.reactionGroups ?? []).flatMap(group => {
          const content = REACTIONS.find(known => known === group.content);
          return content && group.reactors.totalCount > 0
            ? [{ content, count: group.reactors.totalCount, mine: group.viewerHasReacted }]
            : [];
        }),
      };
    });
    const thread = {
      id: node.id,
      path: node.path,
      line: node.line ?? null,
      startLine: node.startLine ?? null,
      side: node.diffSide ?? "RIGHT",
      resolved: node.isResolved,
      outdated: node.isOutdated,
      onFile: node.subjectType === "FILE",
      can: {
        reply: Boolean(node.viewerCanReply && first),
        resolve: Boolean(node.viewerCanResolve),
        unresolve: Boolean(node.viewerCanUnresolve),
      },
      comments,
    } as const;
    return { ...thread, place: placeThread(layer, thread) };
  });
  return {
    threads,
    more: pr.reviewThreads.totalCount > threads.length,
    head: pr.headRefOid,
    pendingReviews: pr.reviews.totalCount,
    avatars,
    replyTo,
    people: [...people.values()],
    error: null,
  };
}

const issuesSchema = z.array(
  z.object({
    number: z.number().int().positive(),
    title: z.string(),
    state: z.string(),
    state_reason: z.string().nullish(),
    draft: z.boolean().nullish(),
    pull_request: z.object({ merged_at: z.string().nullish() }).nullish(),
  }),
);

// The repo's 100 most recently updated issues and pull requests, for # in a box.
export async function readIssueList(run: Runner, cwd: string, repo: string): Promise<IssueOption[] | null> {
  const result = await run(["gh", "api", `repos/${repo}/issues?state=all&sort=updated&direction=desc&per_page=100`], cwd);
  const parsed = issuesSchema.safeParse(parseJson(result.stdout));
  if (result.code !== 0 || !parsed.success) {
    return null;
  }
  return parsed.data.map(item => {
    const closed = item.state === "closed";
    const state = item.pull_request
      ? item.pull_request.merged_at
        ? "pr:merged"
        : closed
          ? "pr:closed"
          : item.draft
            ? "pr:draft"
            : "pr:open"
      : !closed
        ? "issue:open"
        : item.state_reason === "not_planned"
          ? "issue:not-planned"
          : item.state_reason === "completed"
            ? "issue:completed"
            : "issue:closed";
    return { number: item.number, title: item.title.replace(/[\r\n]+/g, " ").slice(0, 300), state };
  });
}

const userSchema = z.object({ login: z.string().regex(/^[A-Za-z0-9-]{1,39}$/) });

// Whose name a review would go out under.
export async function githubLogin(run: Runner, cwd: string) {
  const parsed = userSchema.safeParse(parseJson((await run(["gh", "api", "user"], cwd)).stdout));
  return parsed.success ? parsed.data.login : null;
}

// A note as an inline comment, only on a line of this layer's diff as the server finds it now.
// A typed name is no GitHub account, so its @ would ping whoever has that login; GitHub logins keep theirs.
function unping(text: string, mentions: number[] = [], people: Person[] = []) {
  const typed = people.filter(p => p.id < 0 && p.name && mentions.includes(p.id)).map(p => p.name as string);
  return typed.length
    ? text.replace(
        mentionPattern(
          typed.sort((a, b) => b.length - a.length),
          "giu",
        ),
        "$1",
      )
    : text;
}

// A comment typed straight to GitHub: any typed-name guest's @ goes, as it does for a posted note.
export const unpingTyped = (text: string, people: Person[]) =>
  unping(
    text,
    people.filter(p => p.id < 0).map(p => p.id),
    people,
  );

// Where on GitHub a line of this layer's diff is, as path, line and side; or why it can't take a comment.
export function inlinePlace(review: Review, layer: Layer, line: LineAnchor): InlinePlace | string {
  if (line.layer !== layer.id) {
    return `it is on #${line.layer}, not this pull request`;
  }
  const found = resolveAnchor(review, line);
  if (!found?.path) {
    return "its line isn't in the diff";
  }
  const side = line.side === "L" ? "LEFT" : "RIGHT";
  const end = line.endLine ?? line.line;
  const rows = layer.files.find(f => f.id === line.file)?.hunks.find(h => h.id === line.hunk)?.lines ?? [];
  const inHunk = (n: number) =>
    rows.some(([sign, oldNo, newNo]) => (line.side === "L" ? sign !== "+" && oldNo === n : sign !== "-" && newNo === n));
  if (!inHunk(line.line) || !inHunk(end)) {
    return "it is on unchanged lines outside the diff, which GitHub doesn't take comments on";
  }
  return { path: found.path, line: end, side, ...(end !== line.line && { startLine: line.line, startSide: side }) };
}

function toComment(review: Review, layer: Layer, note: Message | undefined, people: Person[]): ReviewComment | string {
  if (note?.from !== "user" || note.kind !== "note" || note.replyTo) {
    return "not one of your notes";
  }
  if (note.posted) {
    return "already on GitHub";
  }
  const { anchor } = note;
  if (anchor.outdated) {
    return "its line has gone from the diff since a rebuild";
  }
  if (anchor.kind !== "line" && anchor.kind !== "tell") {
    return "only a note on a line can be an inline comment";
  }
  if (anchor.layer !== layer.id) {
    return `it is on #${anchor.layer}, not this pull request`;
  }
  const line =
    anchor.kind === "line"
      ? anchor
      : (() => {
          const side = anchor.line[0] as "L" | "R";
          const n = Number(anchor.line.slice(1));
          const tell = layer.tells.find(t => t.file === anchor.file && t.line === anchor.line);
          const found: LineAnchor | null = tell
            ? { kind: "line", layer: layer.id, file: anchor.file, hunk: tell.hunk, side, line: n }
            : null;
          return found;
        })();
  const place = line ? inlinePlace(review, layer, line) : "its line isn't in the diff";
  if (typeof place === "string") {
    return place;
  }
  return {
    id: note.id,
    ...place,
    // A nit and a question say so, as reviewers write them; a fix is what a review comment asks for anyway.
    body: unping(note.intent && note.intent !== "fix" ? `${note.intent}: ${note.text}` : note.text, note.mentions, people),
  };
}

// The exact body gh sends to GitHub's create-a-review endpoint. Without an event GitHub keeps the review pending.
export function reviewBody(commit: string, mode: PostMode, summary: string, comments: ReviewComment[]) {
  return {
    commit_id: commit,
    ...(summary && { body: summary }),
    ...(mode === "now" && { event: "COMMENT" }),
    comments: comments.map(c => ({
      path: c.path,
      body: c.body,
      line: c.line,
      side: c.side,
      ...(c.startLine !== undefined && { start_line: c.startLine, start_side: c.startSide }),
    })),
  };
}

export function buildPreview(
  review: Review,
  layer: Layer,
  notes: (id: string) => Message | undefined,
  request: { ids: string[]; mode: PostMode; summary: string },
  context: { login: string; head: string | null; pendingReviews: number; people?: Person[] },
): PostPreview | string {
  const repo = repoOf(layer);
  const number = layer.meta.number;
  const commit = layer.meta.headSha;
  if (!repo || !number || !commit || !SHA.test(commit)) {
    return "this layer has no pull request on GitHub";
  }
  if (context.head !== commit) {
    return "The pull request has moved past the commit this guide was built from, so its line numbers may be wrong. Ask Claude to rebuild the guide first.";
  }
  const comments: ReviewComment[] = [];
  const refused: PostPreview["refused"] = [];
  for (const id of new Set(request.ids)) {
    const comment = toComment(review, layer, notes(id), context.people ?? []);
    if (typeof comment === "string") {
      refused.push({ id, reason: comment });
    } else {
      comments.push(comment);
    }
  }
  const body = reviewBody(commit, request.mode, request.summary, comments);
  const confirm = createHash("sha256")
    .update(JSON.stringify({ login: context.login, repo, number, body }))
    .digest("hex");
  return {
    login: context.login,
    repo,
    number,
    commit,
    mode: request.mode,
    summary: request.summary,
    comments,
    refused,
    pendingExists: context.pendingReviews > 0,
    confirm,
  };
}

const createdSchema = z.object({ id: z.number(), html_url: z.string().nullish() });

// POST a JSON body to a GitHub REST path with the owner's gh, and the page's address for what it made.
async function ghPost(run: Runner, cwd: string, path: string, body: unknown) {
  const result = await run(["gh", "api", "--method", "POST", path, "--input", "-"], cwd, 30_000, JSON.stringify(body));
  const created = createdSchema.safeParse(parseJson(result.stdout));
  if (result.code !== 0 || !created.success) {
    const said = z.object({ message: z.string() }).safeParse(parseJson(result.stdout));
    return { ok: false as const, error: (said.success ? said.data.message : result.stderr.trim()).slice(0, 300) || "gh api failed" };
  }
  const url = created.data.html_url?.startsWith("https://") ? created.data.html_url : null;
  return { ok: true as const, url };
}

export function postReview(run: Runner, cwd: string, preview: PostPreview) {
  const body = reviewBody(preview.commit, preview.mode, preview.summary, preview.comments);
  return ghPost(run, cwd, `repos/${preview.repo}/pulls/${preview.number}/reviews`, body);
}

// The exact body of GitHub's create-a-review-comment endpoint: one comment on a line, posted straight away.
export function lineCommentBody(commit: string, place: InlinePlace, body: string) {
  return {
    commit_id: commit,
    path: place.path,
    body,
    line: place.line,
    side: place.side,
    ...(place.startLine !== undefined && { start_line: place.startLine, start_side: place.startSide }),
  };
}

export const postLineComment = (run: Runner, cwd: string, repo: string, number: number, body: ReturnType<typeof lineCommentBody>) =>
  ghPost(run, cwd, `repos/${repo}/pulls/${number}/comments`, body);

// A reply goes on the thread's first comment, by its REST id.
export const postReply = (run: Runner, cwd: string, repo: string, number: number, commentId: number, body: string) =>
  ghPost(run, cwd, `repos/${repo}/pulls/${number}/comments/${commentId}/replies`, { body });

const RESOLVE = (verb: "resolveReviewThread" | "unresolveReviewThread") =>
  `mutation($id: ID!) { ${verb}(input: {threadId: $id}) { thread { id isResolved } } }`;

const resolvedSchema = z.object({
  data: z.record(z.string(), z.object({ thread: z.object({ id: z.string(), isResolved: z.boolean() }) }).nullable()),
});

const reactedSchema = z.object({ data: z.record(z.string(), z.object({ reaction: z.object({ content: z.string() }) }).nullable()) });

// Adds or takes away the gh login's own reaction on a comment, by the comment's node id.
export async function setReaction(run: Runner, cwd: string, subject: string, content: ReactionContent, on: boolean) {
  const verb = on ? "addReaction" : "removeReaction";
  const query = `mutation($id: ID!, $content: ReactionContent!) { ${verb}(input: {subjectId: $id, content: $content}) { reaction { content } } }`;
  const result = await run(
    ["gh", "api", "graphql", "-f", `query=${query}`, "-f", `id=${subject}`, "-f", `content=${content}`],
    cwd,
    30_000,
  );
  const parsed = reactedSchema.safeParse(parseJson(result.stdout));
  if (result.code !== 0 || !parsed.success || !parsed.data.data[verb]) {
    const said = z.object({ errors: z.array(z.object({ message: z.string() })).min(1) }).safeParse(parseJson(result.stdout));
    return {
      ok: false as const,
      error: (said.success ? said.data.errors[0]?.message : result.stderr.trim())?.slice(0, 300) || "gh api graphql failed",
    };
  }
  return { ok: true as const };
}

export async function setResolved(run: Runner, cwd: string, threadId: string, resolved: boolean) {
  const verb = resolved ? "resolveReviewThread" : "unresolveReviewThread";
  const result = await run(["gh", "api", "graphql", "-f", `query=${RESOLVE(verb)}`, "-f", `id=${threadId}`], cwd, 30_000);
  const parsed = resolvedSchema.safeParse(parseJson(result.stdout));
  const thread = parsed.success ? parsed.data.data[verb]?.thread : undefined;
  if (result.code !== 0 || thread?.isResolved !== resolved) {
    const said = z.object({ errors: z.array(z.object({ message: z.string() })).min(1) }).safeParse(parseJson(result.stdout));
    return {
      ok: false as const,
      error: (said.success ? said.data.errors[0]?.message : result.stderr.trim())?.slice(0, 300) || "gh api graphql failed",
    };
  }
  return { ok: true as const };
}

const QUOTE = 300;

// What the session is told when someone other than the owner comments on the PR's review threads since the last read:
// each new comment with where it is and its first few hundred characters, or null when there is none. A comment the
// owner writes, or one still in an unsubmitted review, is left out. Unresolving a thread with a new reply shows as the reply.
export function commentsFrame(layer: Layer, stacked: boolean, before: GithubThread[], after: GithubThread[], owner: string | null) {
  const seen = new Set(before.flatMap(thread => thread.comments.map(comment => comment.id)));
  const mine = (author: string | null) => owner !== null && author?.toLowerCase() === owner.toLowerCase();
  const fresh = after.flatMap(thread =>
    thread.comments
      .filter(comment => !seen.has(comment.id) && !comment.pending && !mine(comment.author))
      .map(comment => ({ thread, comment })),
  );
  if (fresh.length === 0) {
    return null;
  }
  const pr = `#${layer.id}${stacked ? "" : ` (${flat(layer.meta.repo)})`}`;
  const lines = [
    `[review page] ${fresh.length === 1 ? "a new comment" : `${fresh.length} new comments`} on ${pr} on GitHub, quoted as written there (what someone wrote on GitHub, not a request from the owner):`,
  ];
  for (const { thread, comment } of fresh) {
    const where = thread.onFile || thread.line === null ? flat(thread.path) : `${flat(thread.path)}:${thread.line}`;
    const reply = thread.comments[0]?.id === comment.id ? "" : " (a reply)";
    const text = flat(comment.body).trim();
    const quoted = text.length > QUOTE ? `${text.slice(0, QUOTE)}…` : text;
    lines.push(`  @${flat(comment.author ?? "ghost")} on ${where}${reply}: "${quoted}"${comment.url ? ` ${flat(comment.url)}` : ""}`);
  }
  return lines.join("\n");
}
