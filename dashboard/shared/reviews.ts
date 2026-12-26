import type { Message } from "./messages";

// The code-review skill's effort levels the page offers; its costliest, max, is left to the terminal.
export const REVIEW_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type ReviewEffort = (typeof REVIEW_EFFORTS)[number];

// Who can review from the page: Claude, with Claude Code's code-review skill, Gemini, through Google's Antigravity CLI
// (agy) with a review prompt of the dashboard's own, or both at once for one list of findings.
export const REVIEWERS = ["claude", "gemini", "both"] as const;
export type Reviewer = (typeof REVIEWERS)[number];
export const REVIEWER_NAME: Record<Reviewer, string> = { claude: "Claude", gemini: "Gemini", both: "Claude and Gemini" };
// Whether two reviews have a reviewer in common.
export const alike = (a: Reviewer = "claude", b: Reviewer = "claude") => a === b || a === "both" || b === "both";

// Who wrote a message on the reviewer's side of a thread.
export const reviewerName = ({ by = "claude" }: { by?: Reviewer }) => REVIEWER_NAME[by];

// A review the server runs by itself in the background, and the last thing it was seen doing, with a line for each
// reviewer when there are two.
export type ReviewRun = { n: number; by: Reviewer; text: string; at: string };
// Which reviewers this machine has besides the session, and what is running now.
export type ReviewersInfo = { gemini: boolean; both: boolean; running: ReviewRun[] };

// What a second look at a finding made of it, the best first, and why, in markdown.
export const VERDICTS = ["confirmed", "unsure", "refuted"] as const;
export type Verdict = (typeof VERDICTS)[number];
// What to do about it: fix it before merging, fix it some time, or leave it be.
export const WORTHS = ["before_merge", "later", "skip"] as const;
export type Worth = (typeof WORTHS)[number];
export type Checked = { verdict: Verdict; why: string; worth?: Worth };

// Whether a request covers a layer: a review of that PR, or of the whole stack it is in.
export const covers = ({ anchor, review }: Pick<Message, "anchor" | "review">, layer: number) =>
  ("layer" in anchor && anchor.layer === layer) || (review?.stack?.includes(layer) ?? false);

// Whether a review of this PR was asked for and didn't fail, so there was one to miss what people flag on it.
export const wasReviewed = (messages: Pick<Message, "from" | "replyTo" | "anchor" | "review">[], layer: number) =>
  messages.some(m => m.review && !m.review.failed && m.from === "user" && !m.replyTo && covers(m, layer));

// How bad a finding is. The skill ranks its findings; the session puts each in one of these.
export const SEVERITIES = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

// Where a finding stands, in the order a review lists them. One whose code left the diff is outdated unless it was
// settled first. One the check refuted is put away from the start, and is like any other once the user brings it back.
export const STANDINGS = ["open", "fixed", "declined", "answered", "dismissed", "outdated", "refuted"] as const;
export type Standing = (typeof STANDINGS)[number];
type Finding = Pick<Message, "state" | "anchor" | "review" | "archived">;
export function standing({ review, state, anchor, archived }: Finding): Standing {
  if (review?.dismissed) {
    return "dismissed";
  }
  if (state === "done") {
    return "fixed";
  }
  if (state === "declined" || state === "answered") {
    return state;
  }
  if (archived && review?.checked?.verdict === "refuted") {
    return "refuted";
  }
  return anchor.outdated ? "outdated" : "open";
}

// A finding that can still be asked to be fixed: open, Claude not at work on it, and nothing on it waiting for an
// answer, neither the user's ask nor a question of Claude's. A reply of Claude's that settles nothing, as a re-check's
// is, leaves it so, as does a post left from when reviews could be shared.
export function fixable(finding: Finding, replies: Pick<Message, "from" | "kind" | "ask">[]) {
  const last = replies.findLast(m => m.kind !== "post");
  return standing(finding) === "open" && finding.state === "open" && last?.from !== "user" && !last?.ask?.length;
}

// Why the user put a finding away. The first two are told to later reviews of the same repo, so they don't come back.
export const DISMISS_REASONS = ["false-positive", "intentional", "later"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];
export const DISMISS_TEXT: Record<DismissReason, string> = {
  "false-positive": "False positive",
  intentional: "Intentional",
  later: "Fix later",
};

// How useful the user found a finding, which later reviews and the suggested REVIEW.md changes learn from. The page
// asks with a thumbs up or down; a down vote picks a tag for why, and each tag says whether the finding was wrong or
// only noise (true, but not worth raising).
export const RATINGS = ["useful", "noise", "wrong"] as const;
export type Rating = (typeof RATINGS)[number];
export const RATING_TEXT: Record<Rating, string> = { useful: "Useful", noise: "Noise", wrong: "Wrong" };

export const DOWN_TAGS = ["wrong", "handled", "nit", "intended", "out-of-scope"] as const;
export type DownTag = (typeof DOWN_TAGS)[number];
export const DOWN_TAG: Record<DownTag, { text: string; hint: string; rating: Exclude<Rating, "useful"> }> = {
  wrong: { text: "Wrong", hint: "Not true of the code", rating: "wrong" },
  handled: { text: "Already handled", hint: "The code deals with it elsewhere", rating: "wrong" },
  nit: { text: "Nit", hint: "Style or taste, not worth raising", rating: "noise" },
  intended: { text: "Intended", hint: "True, but the code means to do it", rating: "noise" },
  "out-of-scope": { text: "Out of scope", hint: "True, but not this PR's job", rating: "noise" },
};

// A finding's rating: the user's own, else what became of it says. A fixed finding was useful, one dismissed as a
// false positive was wrong, one dismissed as intended was noise, and one put off for later was useful still.
export type Rated = { rating: Rating; tag?: DownTag; why?: string; auto: boolean };
const BY_DISMISSAL: Record<DismissReason, Omit<Rated, "auto">> = {
  "false-positive": { rating: "wrong", tag: "wrong" },
  intentional: { rating: "noise", tag: "intended" },
  later: { rating: "useful" },
};
export function ratingOf(finding: Finding): Rated | null {
  const { review } = finding;
  if (review?.rating) {
    const { rating, ratingTag: tag, ratingWhy: why } = review;
    return { rating, ...(tag && { tag }), ...(why && { why }), auto: false };
  }
  if (review?.dismissed) {
    return { ...BY_DISMISSAL[review.dismissed], auto: true };
  }
  return standing(finding) === "fixed" ? { rating: "useful", auto: true } : null;
}

// A line people flagged that a review of its PR didn't: a thread started on the page, or a review thread on GitHub.
// source is the thread's id, the page's own or GitHub's.
export type Miss = {
  source: string;
  repo: string;
  // The PR as stored records name it, and its layer in this review when it is in it.
  pr: string;
  layer?: number;
  path: string;
  line: number | null;
  text: string;
  author: string | null;
  url: string | null;
  at: string;
};

// What the owner has said of reviews of one repo, over every PR of it this machine has seen.
export type RepoFeedback = { repo: string; ratings: Record<Rating, number>; misses: number };
export type FeedbackResponse = { repos: RepoFeedback[]; misses: Miss[] };

// A background review still running after this is stopped.
export const REVIEW_LIMIT_MS = 60 * 60_000;
