// The GitHub the fake gh answers from: one pull request, acme/blog#128, with its checks, reviews, review threads,
// issues and artifacts. A test starts from `scenario(head)` and changes what it needs; the fake reads the file again
// on every call and writes back what a call changes (a reply, a resolve, a reaction, the draft toggle), so the page
// sees GitHub move the way it would.

export type User = { login: string; name: string | null; id: number };

export type Reaction = "THUMBS_UP" | "THUMBS_DOWN" | "LAUGH" | "HOORAY" | "CONFUSED" | "HEART" | "ROCKET" | "EYES";

export type Comment = {
  id: number;
  author: string;
  body: string;
  at: string;
  // Waiting in the gh login's own review.
  pending?: boolean;
  // Who reacted with what; "owner" is the gh login, so its reactions are the viewer's.
  reactions?: Partial<Record<Reaction, string[]>>;
};

export type Thread = {
  id: string;
  path: string;
  // null for a comment on the whole file.
  line: number | null;
  startLine?: number | null;
  side?: "LEFT" | "RIGHT";
  resolved?: boolean;
  outdated?: boolean;
  comments: Comment[];
};

export type Check =
  | {
      kind: "run";
      name: string;
      workflow?: string;
      status?: "COMPLETED" | "IN_PROGRESS" | "QUEUED";
      conclusion?: "SUCCESS" | "FAILURE" | "SKIPPED" | "CANCELLED" | null;
      minutesAgo?: number;
    }
  | { kind: "status"; context: string; state: "SUCCESS" | "FAILURE" | "PENDING" | "ERROR"; url?: string };

export type Item = {
  number: number;
  title: string;
  state: "open" | "closed";
  reason?: "completed" | "not_planned" | null;
  pr?: { merged?: boolean; draft?: boolean };
};

export type Artifact = {
  number: number;
  name: string;
  type: "generic" | "embedded_html";
  body: string | null;
  commit: string;
  creator: string;
  minutesAgo: number;
};

// A call made to fail: every gh call whose arguments, joined by spaces, contain `match` exits 1 with `stderr`.
export type Failure = { match: string; stderr: string };

export type Scenario = {
  repo: string;
  number: number;
  // The commit the guide was built from.
  head: string;
  // What GitHub says the PR's head is now; a push after the build makes it differ from `head`.
  liveHead: string;
  state: "OPEN" | "CLOSED" | "MERGED";
  draft: boolean;
  decision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null;
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN";
  mergeState: "BLOCKED" | "CLEAN" | "DIRTY" | "BEHIND" | "UNSTABLE" | "UNKNOWN";
  behind: number;
  checks: Check[];
  required: string[];
  reviews: { login: string; state: "APPROVED" | "CHANGES_REQUESTED" | "COMMENTED" }[];
  requested: ({ team: string } | { login: string })[];
  users: User[];
  threads: Thread[];
  // The gh login opened the PR.
  own: boolean;
  // The review the gh login has started and not submitted, and those it has submitted.
  draftReview: { id: string; body: string } | null;
  submitted: { event: string; body: string; comments: number }[];
  items: Item[];
  artifacts: Artifact[];
  // `gh pr ready` exits with this message instead of changing the draft state.
  readyRefusal?: string;
  failures: Failure[];
  // The next REST comment id the fake hands out.
  nextId: number;
};

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, "Z");

export const OWNER: User = { login: "owner", name: "Angus Owner", id: 1 };

export function scenario(head: string): Scenario {
  return {
    repo: "acme/blog",
    number: 128,
    head,
    liveHead: head,
    state: "OPEN",
    draft: false,
    decision: "CHANGES_REQUESTED",
    mergeable: "MERGEABLE",
    mergeState: "BLOCKED",
    behind: 3,
    checks: [
      { kind: "run", name: "build", conclusion: "SUCCESS" },
      { kind: "run", name: "test", conclusion: "SUCCESS" },
      { kind: "run", name: "lint", conclusion: "FAILURE" },
      { kind: "run", name: "typecheck", conclusion: "SUCCESS" },
      { kind: "run", name: "e2e (chromium)", status: "IN_PROGRESS", minutesAgo: 4 },
      { kind: "run", name: "Analyze (javascript-typescript)", workflow: "CodeQL", conclusion: "SKIPPED" },
      {
        kind: "status",
        context: "netlify/acme-blog/deploy-preview",
        state: "SUCCESS",
        url: "https://app.netlify.com/sites/acme-blog/deploys/1",
      },
    ],
    required: ["build", "test", "lint", "security/snyk (acme)"],
    reviews: [
      { login: "alice-w", state: "APPROVED" },
      { login: "bkoh", state: "CHANGES_REQUESTED" },
      { login: "copilot-pull-request-reviewer", state: "COMMENTED" },
    ],
    requested: [{ team: "web-platform" }, { login: "dee-r" }],
    users: [
      OWNER,
      { login: "alice-w", name: "Alice Wong", id: 2 },
      { login: "bkoh", name: "Ben Koh", id: 3 },
      { login: "dee-r", name: "Dee Rao", id: 5 },
      { login: "carol", name: null, id: 6 },
    ],
    threads: [
      {
        id: "T_1",
        path: "src/posts.ts",
        line: 4,
        comments: [
          {
            id: 1001,
            author: "bkoh",
            body: "Should we keep a redirect from `/posts/:slug`? Old links in last month's newsletter will 404.",
            at: ago(60 * 26),
            reactions: { THUMBS_UP: ["alice-w", "dee-r"], EYES: ["owner"] },
          },
          { id: 1002, author: "owner", body: "Good call. I'll add one in a follow-up, see #131.", at: ago(60 * 25) },
          { id: 1003, author: "alice-w", body: "+1, the RSS feed links `/posts` too.", at: ago(60 * 24), reactions: { HEART: ["bkoh"] } },
        ],
      },
      {
        id: "T_2",
        path: "src/slug.ts",
        line: 4,
        resolved: true,
        comments: [
          {
            id: 1004,
            author: "alice-w",
            body: "nit: this pattern could be a named constant, it's used in two places now.",
            at: ago(60 * 26),
          },
          { id: 1005, author: "owner", body: "Done in 2845ed2.", at: ago(60 * 25) },
        ],
      },
      {
        id: "T_3",
        path: "tests/posts.test.ts",
        line: null,
        comments: [
          { id: 1006, author: "bkoh", body: "Why is the first test skipped? If it's flaky, can we link an issue?", at: ago(60 * 26) },
        ],
      },
      {
        id: "T_4",
        path: "src/util.ts",
        line: 9,
        side: "LEFT",
        outdated: true,
        comments: [
          {
            id: 1007,
            author: "copilot-pull-request-reviewer",
            body: "The arrow function's parameter could be typed explicitly.",
            at: ago(60 * 48),
          },
        ],
      },
    ],
    own: true,
    draftReview: null,
    submitted: [],
    items: [
      { number: 131, title: "Redirect old /posts links to /blog", state: "open", pr: {} },
      { number: 128, title: "Serve blog posts under /blog and give slugify its own module", state: "open", pr: {} },
      { number: 97, title: "Old /posts links 404 after the move", state: "open" },
      { number: 94, title: "Redirect /posts to /blog", state: "closed", pr: { merged: true } },
      { number: 90, title: "RSS feed shows the wrong dates", state: "closed", reason: "completed" },
      { number: 88, title: "Dark mode for code blocks", state: "closed", reason: "not_planned" },
      { number: 85, title: "WIP: tag pages", state: "open", pr: { draft: true } },
    ],
    artifacts: [
      {
        number: 1,
        name: "Coverage report",
        type: "generic",
        body: "## Coverage\n\n| File | Lines |\n| --- | --- |\n| src/posts.ts | 100% |\n| src/slug.ts | 92% |\n\nTotal: **96%**",
        commit: head,
        creator: "github-actions[bot]",
        minutesAgo: 30,
      },
      {
        number: 2,
        name: "Lighthouse",
        type: "embedded_html",
        body: "<p>Scores</p>",
        commit: "2845ed23ccc160461b92ee950c2d89219c7a42ac",
        creator: "lhci[bot]",
        minutesAgo: 60 * 30,
      },
    ],
    failures: [],
    nextId: 2001,
  };
}

export const avatarUrl = (s: Scenario, login: string) =>
  `https://avatars.githubusercontent.com/u/${s.users.find(u => u.login === login)?.id ?? 9}`;

export { ago };
