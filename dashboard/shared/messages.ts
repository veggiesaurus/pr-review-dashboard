import { z } from "zod";

import {
  type Checked,
  DISMISS_REASONS,
  type DismissReason,
  DOWN_TAGS,
  type DownTag,
  type Rating,
  REVIEW_EFFORTS,
  REVIEWERS,
  type ReviewEffort,
  type Reviewer,
  SEVERITIES,
  type Severity,
} from "./reviews";
import { TRIED, type Tried } from "./tries";

const layer = z.number().int().min(0).max(999_999_999);
const fileId = z.string().regex(/^f\d{1,6}$/);
const hunkId = z.string().regex(/^f\d{1,6}h\d{1,6}$/);
const index = z.number().int().min(0).max(100_000);
const lineNo = z.number().int().positive();
const messageId = z.string().regex(/^m\d{1,9}$/);

// What a message is about. The server checks each one against the payload and quotes the code itself.
export const anchorSchema = z.discriminatedUnion("kind", [
  // A line, or with endLine a range on the same side of one hunk. side L numbers in the base, R in the head.
  z.object({
    kind: z.literal("line"),
    layer,
    file: fileId,
    hunk: hunkId,
    side: z.enum(["L", "R"]),
    line: lineNo,
    endLine: lineNo.optional(),
  }),
  z.object({ kind: z.literal("hunk"), layer, file: fileId, hunk: hunkId }),
  z.object({ kind: z.literal("file"), layer, file: fileId }),
  // index into layer.sections, from 0.
  z.object({ kind: z.literal("section"), layer, index }),
  // A flagged line: the file and the tell's line, "R12" or "L3".
  z.object({ kind: z.literal("tell"), layer, file: fileId, line: z.string().regex(/^[LR]\d{1,7}$/) }),
  // index into layer.annotations.
  z.object({ kind: z.literal("annotation"), layer, index }),
  // A CI check by name, one line of text. Checks are live, so the server says what it knows of it rather than refusing.
  z.object({
    kind: z.literal("check"),
    layer,
    name: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^[^\p{Cc}]+$/u),
  }),
  // One finding of the description check: list names the array in layer.descriptionCheck, index the row.
  z.object({ kind: z.literal("claim"), layer, list: z.enum(["checklist", "unsupported", "missing", "issue"]), index }),
  // index into layer.try.
  z.object({ kind: z.literal("try"), layer, index }),
  // One part of the summary written for a persona, by its id: index into summaryParts(layer.summary[reader]).
  z.object({ kind: z.literal("summary"), layer, reader: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/), index }),
  // index into layer.diagrams, and the id of one part of a diagram written as data; without part, the whole diagram.
  z.object({
    kind: z.literal("diagram"),
    layer,
    index,
    part: z
      .string()
      .regex(/^[a-z][a-z0-9_]{0,39}$/)
      .optional(),
  }),
  // index into stack.check.issues.
  z.object({ kind: z.literal("stackIssue"), index }),
  // Nothing in particular, optionally while looking at one layer.
  z.object({ kind: z.literal("general"), layer: layer.optional() }),
]);

export type Anchor = z.infer<typeof anchorSchema>;
export type AnchorKind = Anchor["kind"];
export type LineAnchor = Extract<Anchor, { kind: "line" }>;

// An anchor as the server found it in the payload; label is null for general.
export type ResolvedAnchor = Anchor & {
  label: string | null;
  // The lines the session gets under the label: numbered code, a section's files, a claim's reason.
  detail: string | null;
  path: string | null;
  code: string | null;
  // The skill's location, "src/a.ts:R12@abc1234", with "#12 " in front on a stack.
  loc: string | null;
  // What a reload looks for to find the same thing again; outdated when it found nothing.
  match: string | null;
  // On a line: the few lines just above and below it, which tell it from another line with the same text.
  around?: [string[], string[]];
  outdated?: boolean;
};

// What the session says it did with a thread. done, answered and declined settle it, and the page folds it away.
export const NOTE_STATES = ["open", "working", "done", "answered", "declined"] as const;
export type NoteState = (typeof NOTE_STATES)[number];
export const settled = (state: NoteState) => state === "done" || state === "answered" || state === "declined";

// What happened on a thread between its messages: a step Claude took, or a note such as a change of state.
export type ThreadEvent = { kind: "step" | "note"; text: string; at: string };

// Something Claude wants answered, with the choices it offers; the answer comes back as a follow-up.
export const questionSchema = z.object({
  question: z.string().trim().min(1).max(300),
  options: z.array(z.string().trim().min(1).max(200)).min(2).max(6),
  multiple: z.boolean().optional(),
});
export type Question = z.infer<typeof questionSchema>;

export type Message = {
  id: string;
  from: "user" | "claude";
  // On a review Gemini was asked for, alone or with Claude, its findings and its answer; without it the reviewer is
  // Claude. A finding of a review by both says which of them found it.
  by?: Reviewer;
  // On a user's message: their GitHub account, set by the server when gh could read it.
  author?: Person;
  // What the user says goes to Claude at once. A note was held as a draft and sent in a batch, and a post was left
  // for other people on a shared review; both were taken out, and what was sent of them still shows as a thread.
  kind: "chat" | "note" | "post";
  text: string;
  // A reply and a follow-up carry their thread's anchor.
  anchor: ResolvedAnchor;
  replyTo?: string;
  status: "sent" | "delivered";
  // Kept on a thread's first message.
  state: NoteState;
  resolved: boolean;
  // The user put the thread away; the page hides it until they bring it back or follow up.
  archived?: boolean;
  // On a thread's first message: the id of the last message in it the user has had on screen.
  seen?: string;
  // On a thread's first message: the steps Claude took and notes on what became of it, in the order they happened.
  events?: ThreadEvent[];
  // On a message from Claude: questions it wants answered before it goes on.
  ask?: Question[];
  // On the threads of a review the user asked Claude for: its number, on the request and on each finding.
  review?: {
    n: number;
    // On the request: the effort, and every hunk's signature at the time.
    effort?: ReviewEffort;
    sigs?: string[];
    // On a request for the whole stack: its layers, bottom first. Each finding is on the layer whose line it is about.
    stack?: number[];
    // On a request: it ran the security-review skill rather than code-review.
    security?: boolean;
    // On a request: the server runs it in the background, so the session is never sent it.
    background?: boolean;
    // On one of those: the server that took it, by its process, and the message that answered it.
    pid?: number;
    answer?: string;
    // It couldn't run, or was cancelled. The request's state can't say so for long: a follow-up opens it again.
    failed?: boolean;
    // On a finding: what Claude says of it, and the change it proposes.
    severity?: Severity;
    recommended?: boolean;
    patch?: string;
    // The head it was last checked against, whether an earlier review read the same code, and why the user dismissed it.
    seen?: string;
    missed?: boolean;
    dismissed?: DismissReason;
    // On a finding of a review the server ran: what the check after it made of it.
    checked?: Checked;
    // On a finding: how useful the user found it, and why in a line.
    rating?: Rating;
    ratingTag?: DownTag;
    ratingWhy?: string;
  };
  // On the user's ask for REVIEW.md changes: the repo they are for.
  suggest?: { repo: string };
  // Screenshots the user or Claude attached, by id under GET /api/attachments/<id>.
  images?: string[];
  // On the owner's request for one of Claude Code's built-in skills on a PR (Simplify, Run): which, and the head then.
  action?: { skill: SkillAction; head: string };
  // On Claude's answer to a step it tried by hand, or to Run: how it went, and the head it was tried at.
  tried?: { outcome: Tried; head: string };
  // On Claude's answer that a thread is dealt with: where the change is, and what it ran to check it.
  fix?: Fix;
  checks?: Check[];
  // On a thread a person started about the change: the head it was last looked at against.
  head?: string;
  at: string;
};

// A screenshot kept on the server: its content's sha256 and its type.
export const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" } as const;
export const IMAGE_ID = new RegExp(`^[0-9a-f]{64}\\.(?:${Object.keys(IMAGE_TYPES).join("|")})$`);

export const newMessageSchema = z.object({
  // Only chat: notes and posts were taken out, and a page from before them is told so rather than sending at once.
  kind: z.literal("chat").optional(),
  // The editor stops at 4,000 characters; its markdown escapes can make the stored text longer.
  text: z.string().trim().min(1).max(8000),
  // Left out means general; ignored on a follow-up, which takes its thread's.
  anchor: anchorSchema.optional(),
  replyTo: messageId.optional(),
  images: z.array(z.string().regex(IMAGE_ID)).max(6).optional(),
});

// reason says why a review finding is being put away.
export const archiveSchema = z.object({ archived: z.boolean(), reason: z.enum(DISMISS_REASONS).optional() });
// One PR by its layer, or with stack the whole stack in one run; by says who reviews, Claude when left out.
const by = z.enum(REVIEWERS).optional();
export const reviewRequestSchema = z.union([
  z.object({ layer, effort: z.enum(REVIEW_EFFORTS), by }),
  z.object({ stack: z.literal(true), effort: z.enum(REVIEW_EFFORTS), by }),
  // The security-review skill has no effort, and on a stack covers every layer.
  z.object({ security: z.literal(true) }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;
// Fix recommended on a review of the whole stack fixes one layer's findings at a time.
export const fixRequestSchema = z.object({ layer: layer.optional() });
export const triesRequestSchema = z.object({ layer });
// The user votes a finding up, or down with a tag for why and maybe a line, or takes the vote back with null.
export const ratingSchema = z.union([
  z.object({ vote: z.literal("up") }),
  z.object({ vote: z.literal("down"), tag: z.enum(DOWN_TAGS), why: z.string().trim().max(200).optional() }),
  z.object({ vote: z.null() }),
]);
export type RatingRequest = z.infer<typeof ratingSchema>;
// A line the user says a review missed: a thread of the page's by id, or a GitHub review thread as the page shows it.
export const missSchema = z.union([
  z.object({ thread: messageId }),
  z.object({
    layer,
    github: z.object({
      id: z.string().regex(/^[A-Za-z0-9_=-]{1,100}$/),
      path: z.string().min(1).max(500),
      line: z.number().int().positive().nullable(),
      text: z.string().max(4000),
      author: z.string().max(100).nullable(),
      url: z.string().url().max(500).nullable(),
    }),
  }),
]);
export const suggestSchema = z.object({ layer });
// Built-in skills the ready check runs on one PR besides the reviews: simplify cleans up the checked-out branch's
// code in the working tree, run launches the app at the PR's head and shows the change working.
export const SKILL_ACTIONS = ["simplify", "run"] as const;
export type SkillAction = (typeof SKILL_ACTIONS)[number];
export const actionRequestSchema = z.object({ layer, skill: z.enum(SKILL_ACTIONS) });
export const ACTION_TEXT: Record<SkillAction, string> = {
  simplify: "Simplify this pull request.",
  run: "Run the app and show this pull request working.",
};
// What the code-review skill reports for each finding, plus whether Claude says to act on it.
export const findingsSchema = z.object({
  findings: z
    .array(
      z.object({
        file: z.string().trim().min(1).max(500),
        line: z.union([z.number(), z.string()]).nullish(),
        // On a review of the whole stack: the PR number of the layer the line is in.
        layer: z.union([z.number(), z.string()]).nullish(),
        summary: z.string().trim().min(1).max(2000),
        failure_scenario: z.string().trim().max(4000).nullish(),
        severity: z.enum(SEVERITIES).optional(),
        recommended: z.boolean().optional(),
        // The change Claude proposes, as a few lines of unified diff.
        patch: z.string().max(3000).nullish(),
      }),
    )
    .max(40),
});
export type Finding = z.infer<typeof findingsSchema>["findings"][number];

// What a review the server runs answers with, as the JSON schema both command lines hold their model to. It has no
// limits, which the models don't keep to; fitReport cuts what comes back to findingsSchema's.
export const reviewReportSchema = z.object({
  summary: z.string().describe("Two to four sentences for the author: which findings to act on and why, or that there are none."),
  findings: z.array(
    z.object({
      file: z.string().describe("Path from the repository's root"),
      line: z.number().int().optional().describe("Line number in the new version of the file"),
      code: z.string().optional().describe("The text of that line, copied exactly, which places the finding if the number is off"),
      layer: z.number().int().optional().describe("On a stack: the number of the pull request whose diff has the line"),
      summary: z.string().describe("The bug, in one sentence"),
      failure_scenario: z.string().describe("The input or state that triggers it, and what goes wrong"),
      severity: z.enum(SEVERITIES),
      recommended: z.boolean().describe("Whether the author should act on it"),
      patch: z.string().optional().describe("A few lines of unified diff, only when the fix is that small"),
    }),
  ),
});
export type ReviewReport = NonNullable<ReturnType<typeof fitReport>>;

// A model writes null for what it leaves out, and a finding short of a field or two still says something.
const loose = z.object({ summary: z.string().catch(""), findings: z.array(z.unknown()) });
const looseFinding = z.preprocess(
  raw => (raw && typeof raw === "object" ? Object.fromEntries(Object.entries(raw).filter(([, value]) => value !== null)) : raw),
  reviewReportSchema.shape.findings.element.extend({
    failure_scenario: z.string().default(""),
    severity: z.enum(SEVERITIES).optional().catch(undefined),
    recommended: z.boolean().default(false),
  }),
);

// The code-review skill can start a finding with what kind it is, as in "[review-md] …", for programs that sort by it.
const CATEGORY = /^\[[a-z]+(?:-[a-z]+)*\]\s+/;

// Null when it isn't a report at all; a finding that can't be read is left out and the rest are kept.
export function fitReport(raw: unknown) {
  const report = loose.safeParse(raw).data;
  if (!report) {
    return null;
  }
  const findings = report.findings
    .flatMap(f => looseFinding.safeParse(f).data ?? [])
    .filter(f => f.file.trim() && f.summary.trim())
    .slice(0, 40)
    .map(f => ({
      ...f,
      file: f.file.trim().slice(0, 500),
      summary: f.summary.trim().replace(CATEGORY, "").slice(0, 2000),
      failure_scenario: f.failure_scenario.trim().slice(0, 4000),
      // Half a patch is worse than none.
      patch: f.patch && f.patch.length <= 3000 ? f.patch : undefined,
    }));
  return { summary: report.summary.trim().slice(0, 8000), findings };
}

// Reviewed ticks, by the page's own keys.
export const ticksSchema = z.object({ keys: z.array(z.string().min(1).max(1000)).max(500), done: z.boolean() });

// One line each, so neither can start a line of its own where the page or a frame quotes it.
const oneLine = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}]+$/u);
// Where a change is: a path from the repo's root, and a line of the new file when one line says it.
export const fixSchema = z.object({ file: oneLine(500), line: lineNo.optional() });
export type Fix = z.infer<typeof fixSchema>;
// A command Claude ran to check a change, and whether it passed.
export const checkSchema = z.object({ run: oneLine(300), passed: z.boolean() });
export type Check = z.infer<typeof checkSchema>;

// Text, a state, or both. A state needs replyTo, and declining needs the reason as text.
export const replySchema = z
  .object({
    text: z.string().trim().min(1).max(8000).optional(),
    replyTo: messageId.optional(),
    state: z.enum(NOTE_STATES).optional(),
    resolved: z.boolean().optional(),
    ask: z.array(questionSchema).min(1).max(4).optional(),
    // On the answer to a step tried by hand: how it went, and screenshots that show it.
    tried: z.enum(TRIED).optional(),
    images: z.array(z.string().regex(IMAGE_ID)).max(6).optional(),
    // On an answer that the thread is dealt with: where the change is, and the checks run on it.
    fix: fixSchema.optional(),
    checks: z.array(checkSchema).min(1).max(8).optional(),
  })
  .refine(r => r.ask === undefined || (r.text !== undefined && r.replyTo !== undefined), "questions need text and replyTo")
  .refine(r => r.tried === undefined || (r.text !== undefined && r.replyTo !== undefined), "a tried step needs text and replyTo")
  .refine(r => r.images === undefined || r.text !== undefined, "images need text")
  .refine(
    r => (r.fix === undefined && r.checks === undefined) || (r.text !== undefined && r.replyTo !== undefined),
    "a fix and its checks need text and replyTo",
  )
  .refine(r => r.text !== undefined || r.state !== undefined || r.resolved !== undefined, "send text, a state or both")
  .refine(r => (r.state === undefined && r.resolved === undefined) || r.replyTo !== undefined, "a state needs replyTo")
  .refine(r => r.state !== "declined" || r.text !== undefined, "say why in text when declining");

// What the session says it is doing, in a line. An empty line says it has stopped.
export const activitySchema = z.object({ text: z.string().max(400), replyTo: messageId.optional() });
export const attentionSchema = z.object({ text: z.string().max(400) });
// A skill the session can run, as its own list names it, for the `/` menu.
export const skillSchema = z.object({ name: z.string().regex(/^[\w.-]{1,80}(:[\w.-]{1,80})?$/), description: oneLine(200).optional() });
export const skillsSchema = z.array(skillSchema).max(300);
export type Skill = z.infer<typeof skillSchema>;
// thread is the first message of the thread the work is for, when the session named one.
export type Activity = { text: string; thread: string | null; at: string };
// The session is stopped at a prompt in its terminal, such as a request for permission, which only the user can answer.
export type Attention = { text: string; at: string };
export type SessionInfo = { listening: boolean; activity: Activity | null; attention: Attention | null };

// The user's GitHub account, read with gh at start.
export type Person = { id: number; login: string; name: string | null; avatar: string };
// person is null when gh couldn't say who the user is.
export type Me = { person: Person | null };

export type NewMessage = z.infer<typeof newMessageSchema>;
export type Reply = z.infer<typeof replySchema>;

// What the page's socket says changed; the page refetches it.
export type Push = { type: "review" | "messages" | "session" | "github" | "ticks"; layer?: number };

export const permissionRequestSchema = z.object({
  tool: z.string().min(1).max(200),
  input: z.record(z.string(), z.unknown()),
  deadline: z.string().datetime(),
});
export const permissionClearSchema = z.object({
  tool: z.string().max(200).optional(),
  input: z.record(z.string(), z.unknown()).optional(),
});
export const permissionAnswerSchema = z.object({ behavior: z.enum(["allow", "deny"]) });
// A permission prompt the session's terminal is showing, put in words for the page.
export type PermissionPrompt = { id: string; text: string; code: string | null; description: string | null; at: string };
export type PermissionsInfo = { prompts: PermissionPrompt[] };
export type PermissionState = "waiting" | "allow" | "deny" | "dropped";
