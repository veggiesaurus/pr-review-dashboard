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
  // Who an @ in a comment to GitHub can name; pictures at GET /api/layers/:layer/comments/avatar/:login.
  people: GithubUser[];
  error: string | null;
  at: string;
};

// An issue or pull request of the repo, for the # list: state is a key of the page's state icons, such as "pr:merged".
export type IssueOption = { number: number; title: string; state: string };

export type GithubUser = { login: string; name: string | null; avatar: boolean };

const commentText = z.string().trim().min(1).max(16_000);

// One comment straight to GitHub on a line of the diff, outside any review.
export const lineCommentSchema = z.object({
  anchor: anchorSchema.refine(anchor => anchor.kind === "line", "only a line can take a comment"),
  body: commentText,
});
export const threadReplySchema = z.object({ body: commentText });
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

export const postModeSchema = z.enum(["pending", "now"]);
export type PostMode = z.infer<typeof postModeSchema>;

export const previewSchema = z.object({
  ids: z
    .array(z.string().regex(/^m\d{1,9}$/))
    .min(1)
    .max(50),
  mode: postModeSchema,
  summary: z.string().trim().max(4000).default(""),
});

export const postSchema = previewSchema.extend({
  // From the preview: the post goes only if it is still exactly what was shown.
  confirm: z.string().regex(/^[0-9a-f]{64}$/),
  // Keep the posted drafts as notes for Claude as well.
  keep: z.boolean().default(false),
});

export type PreviewRequest = z.input<typeof previewSchema>;
export type PostRequest = z.input<typeof postSchema>;

export type ReviewComment = InlinePlace & { id: string; body: string };

export type PostPreview = {
  login: string;
  repo: string;
  number: number;
  commit: string;
  mode: PostMode;
  summary: string;
  comments: ReviewComment[];
  // Notes that can't go, with why.
  refused: { id: string; reason: string }[];
  // GitHub allows one pending review per person on a pull request.
  pendingExists: boolean;
  confirm: string;
};

export type PostResult = { posted: number; url: string | null; pending: boolean };
export type CommentResult = { url: string | null };
