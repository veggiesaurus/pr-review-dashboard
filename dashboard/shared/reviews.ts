import type { Message } from "./messages";

// The code-review skill's effort levels the page offers; its costliest, max, is left to the terminal.
export const REVIEW_EFFORTS = ["low", "medium", "high", "xhigh"] as const;
export type ReviewEffort = (typeof REVIEW_EFFORTS)[number];

// How bad a finding is. The skill ranks its findings; the session puts each in one of these.
export const SEVERITIES = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

// Where a finding stands, in the order a review lists them. One whose code left the diff is outdated unless it was
// settled first.
export const STANDINGS = ["open", "fixed", "declined", "answered", "dismissed", "outdated"] as const;
export type Standing = (typeof STANDINGS)[number];
type Finding = Pick<Message, "state" | "anchor" | "review">;
export function standing({ review, state, anchor }: Finding): Standing {
  if (review?.dismissed) {
    return "dismissed";
  }
  if (state === "done") {
    return "fixed";
  }
  if (state === "declined" || state === "answered") {
    return state;
  }
  return anchor.outdated ? "outdated" : "open";
}

// A finding that can still be asked to be fixed: open, Claude not at work on it, and no ask of the user's waiting
// on an answer. A reply of Claude's that settles nothing, as a re-check's is, leaves it so, as does a post left from when reviews could be shared.
export const fixable = (finding: Finding, replies: Pick<Message, "from" | "kind">[]) =>
  standing(finding) === "open" && finding.state === "open" && replies.findLast(m => m.kind !== "post")?.from !== "user";

// Why the user put a finding away. The first two are told to later reviews of the same repo, so they don't come back.
export const DISMISS_REASONS = ["false-positive", "intentional", "later"] as const;
export type DismissReason = (typeof DISMISS_REASONS)[number];
export const DISMISS_TEXT: Record<DismissReason, string> = {
  "false-positive": "False positive",
  intentional: "Intentional",
  later: "Fix later",
};

// How useful the user found a finding, which later reviews and the suggested REVIEW.md changes learn from.
export const RATINGS = ["useful", "noise", "wrong"] as const;
export type Rating = (typeof RATINGS)[number];
export const RATING_TEXT: Record<Rating, string> = { useful: "Useful", noise: "Noise", wrong: "Wrong" };
export const RATING_HINT: Record<Rating, string> = {
  useful: "Worth raising",
  noise: "True, but not worth raising",
  wrong: "Not true of the code",
};

// A finding's rating: the user's own, else what became of it says. A fixed finding was useful, one dismissed as a
// false positive was wrong, one dismissed as intended was noise, and one put off for later was useful still.
export type Rated = { rating: Rating; why?: string; auto: boolean };
const BY_DISMISSAL: Record<DismissReason, Rating> = { "false-positive": "wrong", intentional: "noise", later: "useful" };
export function ratingOf(finding: Pick<Message, "state" | "anchor" | "review">): Rated | null {
  const { review } = finding;
  if (review?.rating) {
    return { rating: review.rating, ...(review.ratingWhy && { why: review.ratingWhy }), auto: false };
  }
  if (review?.dismissed) {
    return { rating: BY_DISMISSAL[review.dismissed], auto: true };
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
