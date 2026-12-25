import { z } from "zod";

import { anchorSchema } from "./messages";
import { REACTIONS, type ReactionContent } from "./reactions";

export { REACTION_EMOJI, REACTIONS, type ReactionContent } from "./reactions";

// GitHub's review threads on a layer's pull request, read through gh, and notes posted there as a review.

export type GithubComment = {
  id: string;
  author: string | null;
  // Whether the server has a picture for the author: GET /api/layers/:layer/comments/avatar/:login.
  avatar: boolean;
  body: string;
  at: string;
  url: string | null;
  // In a review the viewer hasn't submitted yet, so only they can see it.
  pending: boolean;
  // GitHub's reactions on it that anyone has made, in GitHub's order; mine is the gh login's own.
  reactions: Reaction[];
};

export type Reaction = { content: ReactionContent; count: number; mine: boolean };
export const reactSchema = z.object({ comment: z.string().regex(/^[A-Za-z0-9_=-]{1,100}$/), content: z.enum(REACTIONS), on: z.boolean() });
export type ReactRequest = z.input<typeof reactSchema>;

// Where the page shows a thread: a line of the layer's diff, as a line anchor would name it.
export type ThreadPlace = { file: string; hunk: string; side: "L" | "R"; line: number; endLine?: number };

export type GithubThread = {
  id: string;
  path: string;
  line: number | null;
  startLine: number | null;
  side: "LEFT" | "RIGHT";
  resolved: boolean;
  outdated: boolean;
  // A comment on the whole file rather than a line.
  onFile: boolean;
  // What GitHub lets the gh login do with it.
  can: { reply: boolean; resolve: boolean; unresolve: boolean };
  comments: GithubComment[];
  // Null when it isn't on a line of this diff: outdated, on the file, or on a line the diff doesn't show.
  place: ThreadPlace | null;
};

export type CommentsResponse = {
  threads: GithubThread[];
  // More threads than one read takes.
  more: boolean;
  // GitHub's head isn't the commit the guide was built from, so line numbers may be off.
  headMoved: boolean;
  // Whether the server lets the owner post (on unless started with --no-github-comments), and the page is the owner's.
  canPost: boolean;
  // Whose login posts would go under, when canPost.
  login: string | null;
  // The login's own review of this PR that it has started and not submitted, here or on GitHub, when canPost.
  review: DraftReview | null;
  // The login opened this PR, and GitHub takes neither an approval nor a request for changes from its author.
  ownPr: boolean;
  // Who an @ in a comment to GitHub can name; pictures at GET /api/layers/:layer/comments/avatar/:login.
  people: GithubUser[];
  error: string | null;
  at: string;
};

// count is how many comments wait in it, and body the summary written so far.
export type DraftReview = { count: number; body: string };

// An issue or pull request of the repo, for the # list: state is a key of the page's state icons, such as "pr:merged".
export type IssueOption = { number: number; title: string; state: string };

export type GithubUser = { login: string; name: string | null; avatar: boolean };

const commentText = z.string().trim().min(1).max(16_000);

// One comment on a line of the diff: straight to GitHub, or with review into the login's draft review there, which is
// started when there is none.
export const lineCommentSchema = z.object({
  anchor: anchorSchema.refine(anchor => anchor.kind === "line", "only a line can take a comment"),
  body: commentText,
  review: z.boolean().optional(),
});
export const threadReplySchema = z.object({ body: commentText, review: z.boolean().optional() });
export type ThreadReplyRequest = z.input<typeof threadReplySchema>;
// Rewords a comment of the draft review, or with null takes it out.
export const draftSchema = z.object({ comment: z.string().regex(/^[A-Za-z0-9_=-]{1,100}$/), body: commentText.nullable() });
export type DraftRequest = z.input<typeof draftSchema>;
export const REVIEW_ACTIONS = ["comment", "approve", "request-changes", "discard"] as const;
export type ReviewAction = (typeof REVIEW_ACTIONS)[number];
// Submits the draft review with a summary, or discards it with every comment in it.
export const submitReviewSchema = z.object({ action: z.enum(REVIEW_ACTIONS), body: z.string().trim().max(16_000).default("") });
export type SubmitReviewRequest = z.input<typeof submitReviewSchema>;
export const resolveSchema = z.object({ resolved: z.boolean() });
export type LineCommentRequest = z.input<typeof lineCommentSchema>;

// Where GitHub's API puts an inline comment.
export type InlinePlace = {
  path: string;
  line: number;
  side: "LEFT" | "RIGHT";
  startLine?: number;
  startSide?: "LEFT" | "RIGHT";
};

// url is null for one that went into the draft review, which nobody else can open yet.
export type CommentResult = { url: string | null };
