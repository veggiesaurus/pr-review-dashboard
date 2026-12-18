import { z } from "zod";

import { NOTE_INTENTS, type NoteIntent } from "./intents";
import {
  DISMISS_REASONS,
  type DismissReason,
  RATINGS,
  type Rating,
  REVIEW_EFFORTS,
  type ReviewEffort,
  SEVERITIES,
  type Severity,
} from "./reviews";
import { TABS, type Tab } from "./tabs";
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
  // Only the owner may answer it: an approval Claude needs before acting on a guest's request.
  owner: z.boolean().optional(),
});
export type Question = z.infer<typeof questionSchema>;

export type Message = {
  id: string;
  from: "user" | "claude";
  // On a user's message: who sent it, set by the server. Left out means the owner, as on messages from before guests.
  author?: Author;
  // On a follow-up: the owner answering an owner-only question.
  answer?: boolean;
  // A note is held as a draft until the batch is sent; chat goes at once.
  kind: "chat" | "note" | "post";
  text: string;
  // A reply and a follow-up carry their thread's anchor.
  anchor: ResolvedAnchor;
  replyTo?: string;
  status: "draft" | "sent" | "delivered";
  // Kept on a thread's first message.
  state: NoteState;
  resolved: boolean;
  // The user put the thread away; the page hides it until they bring it back or follow up.
  archived?: boolean;
  // On a thread's first message: the id of the last message in it the user has had on screen.
  seen?: string;
  // The same for each guest, by their id; the server shows each reader only their own, as seen.
  seenBy?: Record<string, string>;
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
    // On a finding: what Claude says of it, and the change it proposes.
    severity?: Severity;
    recommended?: boolean;
    patch?: string;
    // The head it was last checked against, whether an earlier review read the same code, and why the user dismissed it.
    seen?: string;
    missed?: boolean;
    dismissed?: DismissReason;
    // On a finding: how useful the user found it, and why in a line.
    rating?: Rating;
    ratingWhy?: string;
  };
  // On the user's ask for REVIEW.md changes: the repo they are for.
  suggest?: { repo: string };
  // On a note, when the user said what it asks for.
  intent?: NoteIntent;
  // Screenshots the user or Claude attached, by id under GET /api/attachments/<id>.
  images?: string[];
  // On Claude's answer to a step it tried by hand: how it went, and the head it was tried at.
  tried?: { outcome: Tried; head: string };
  // On Claude's answer that a thread is dealt with: where the change is, and what it ran to check it.
  fix?: Fix;
  checks?: Check[];
  // On a thread a person started about the change: the head it was last looked at against.
  head?: string;
  // Ids of the people the text mentions.
  mentions?: number[];
  // Which send took this note, from 1, and when.
  batch?: number;
  sentAt?: string;
  // Put on the pull request as a review comment; pending until submitted on GitHub.
  posted?: { at: string; pending: boolean; url: string | null };
  at: string;
  edited?: string;
};

// A screenshot kept on the server: its content's sha256 and its type.
export const IMAGE_TYPES = { png: "image/png", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif" } as const;
export const IMAGE_ID = new RegExp(`^[0-9a-f]{64}\\.(?:${Object.keys(IMAGE_TYPES).join("|")})$`);

export const newMessageSchema = z.object({
  kind: z.enum(["chat", "note", "post"]),
  // The editor stops at 4,000 characters; its markdown escapes can make the stored text longer.
  text: z.string().trim().min(1).max(8000),
  // Left out means general; ignored on a follow-up, which takes its thread's.
  anchor: anchorSchema.optional(),
  replyTo: messageId.optional(),
  // Kept on a note only.
  intent: z.enum(NOTE_INTENTS).optional(),
  images: z.array(z.string().regex(IMAGE_ID)).max(6).optional(),
  // On a follow-up: it answers Claude's questions. Only the owner's may answer an owner-only one.
  answer: z.boolean().optional(),
});

export const editSchema = z.object({ text: z.string().trim().min(1).max(8000) });
// reason says why a review finding is being put away.
export const archiveSchema = z.object({ archived: z.boolean(), reason: z.enum(DISMISS_REASONS).optional() });
// One PR by its layer, or with stack the whole stack, which the session reviews with the skill's --stack.
export const reviewRequestSchema = z.union([
  z.object({ layer, effort: z.enum(REVIEW_EFFORTS) }),
  z.object({ stack: z.literal(true), effort: z.enum(REVIEW_EFFORTS) }),
  // The security-review skill has no effort, and on a stack covers every layer.
  z.object({ security: z.literal(true) }),
]);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;
// Fix recommended on a review of the whole stack fixes one layer's findings at a time.
export const fixRequestSchema = z.object({ layer: layer.optional() });
export const triesRequestSchema = z.object({ layer });
// The user rates a finding, or takes the rating back with null; why is a line, and only kept with a rating.
export const ratingSchema = z.object({ rating: z.enum(RATINGS).nullable(), why: z.string().trim().max(200).optional() });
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
// A skill the session can run, as its own list names it, for the owner's `/` menu.
export const skillSchema = z.object({ name: z.string().regex(/^[\w.-]{1,80}(:[\w.-]{1,80})?$/), description: oneLine(200).optional() });
export const skillsSchema = z.array(skillSchema).max(300);
export type Skill = z.infer<typeof skillSchema>;
// thread is the first message of the thread the work is for, when the session named one.
export type Activity = { text: string; thread: string | null; at: string };
// The session is stopped at a prompt in its terminal, such as a request for permission, which only the user can answer.
export type Attention = { text: string; at: string };
export type SessionInfo = { listening: boolean; activity: Activity | null; attention: Attention | null };

// A GitHub user: the owner, read with gh at start, or a guest who signed in.
// A guest who only typed a name has an empty login and avatar, and a negative id.
export type Person = { id: number; login: string; name: string | null; avatar: string };
export type Role = "owner" | "guest";
export type Author = Person & { role: Role };
// Someone else's reviewed ticks. person is null for an owner gh couldn't name, or a guest who has since left.
export type PersonTicks = { role: Role; person: Person | null; keys: string[] };
// sharing: whether the share link works right now.
export type Me = { role: Role; person: Person | null; sharing: boolean };
// Where a guest's sign-in stands. code is what the owner sees beside them, to check it is really them.
export type SignInStatus =
  | { state: "pending"; userCode: string; verificationUri: string; expiresAt: string }
  | { state: "waiting"; person: Person; code: string }
  | { state: "done"; person: Person }
  | { state: "failed"; reason: "expired" | "denied" | "not-collaborator" | "turned-away" | "error" };
// A guest who waits for the owner. id is a public handle, never the guest's sign-in id.
export type WaitingGuest = {
  id: string;
  person: Person;
  code: string;
  country: string | null;
  browser: string | null;
  alreadyIn: boolean;
  at: string;
};
export const guestAnswerSchema = z.object({ allow: z.boolean() });
// Guests sign in with GitHub when the owner set up an OAuth app, else they type a name.
export type SignInWith = "github" | "name";
// No brackets or line breaks, so a name can't pass for "(owner)" or a frame line in what the session reads.
export const signInNameSchema = z.object({
  name: z
    .string()
    .trim()
    .regex(/^[\p{L}\p{M}\p{N}][\p{L}\p{M}\p{N} .'’-]{0,39}$/u),
});
// unpushed: some layer's head isn't on GitHub, so guests would read code that is only on this machine.
// blocked: why sharing can't start, from the checks that don't ask GitHub, or null.
// waiting: guests the owner hasn't answered, oldest first.
export type ShareInfo = {
  sharing: boolean;
  link: string | null;
  signInWith: SignInWith;
  signedIn: Person[];
  waiting: WaitingGuest[];
  unpushed: boolean;
  blocked: string | null;
};

export type NewMessage = z.infer<typeof newMessageSchema>;
export type Reply = z.infer<typeof replySchema>;

// What the page's socket says changed; the page refetches it.
export type Push = { type: "review" | "messages" | "session" | "github" | "ticks" | "presence"; layer?: number };

// Where a page says its reader is. section is the data-section index on the Guide tab, else null.
export const whereSchema = z.object({
  type: z.literal("where"),
  layer: z.number().int(),
  tab: z.enum(TABS),
  section: z.number().int().nullable(),
  hidden: z.boolean(),
});
export type Where = z.infer<typeof whereSchema>;
// since: when hidden last changed, so the page can dim someone who has been away a while.
export type PresenceEntry = { person: Person; role: Role; layer: number; tab: Tab; section: number | null; hidden: boolean; since: string };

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
// A permission prompt the session's terminal is showing, put in words for the owner's page.
export type PermissionPrompt = { id: string; text: string; code: string | null; description: string | null; at: string };
// answerable: false on the tunnel, where the owner can see prompts but not answer them.
export type PermissionsInfo = { prompts: PermissionPrompt[]; answerable: boolean };
export type PermissionState = "waiting" | "allow" | "deny" | "dropped";
