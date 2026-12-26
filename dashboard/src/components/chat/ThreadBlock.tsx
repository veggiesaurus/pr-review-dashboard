import { Check, ChevronDown, ChevronRight, ExternalLink, Reply, RotateCcw, SmilePlus } from "lucide-react";
import { type FormEvent, Fragment, useEffect, useMemo, useRef, useState } from "react";
import type { GithubComment, GithubThread } from "shared/comments";
import type { Anchor, Message, NoteState } from "shared/messages";
import type { Layer } from "shared/payload";
import { REACTION_EMOJI, REACTIONS, type ReactionContent } from "shared/reactions";
import { DISMISS_REASONS, DISMISS_TEXT, fixable, reviewerName, standing, type Verdict } from "shared/reviews";
import { turnOf } from "shared/turn";

import { draftText, replyKey, saveDraftText } from "src/components/chat/chat.store";
import { GithubButtons } from "src/components/chat/GithubReview";
import { MarkdownEditor } from "src/components/chat/MarkdownEditor";
import { oneLine, STATE_TEXT, STATE_TONE } from "src/components/chat/notes";
import { MissBadge, MissButton, RateFinding } from "src/components/chat/Rating";
import { Screenshots, useScreenshots } from "src/components/chat/Screenshots";
import { SEND_KEYS, SendControls } from "src/components/chat/SendControls";
import { Ask, Note, Steps, timeline } from "src/components/chat/Timeline";
import { FixNote, TurnBadge } from "src/components/chat/Turn";
import { type ClaudeThread, type GithubThreadView, type Thread, unseenReply } from "src/components/chat/useThreads";
import { awaited, verbFor } from "src/components/chat/verbs";
import { CodeText } from "src/components/diff/CodeText";
import { useHighlighter } from "src/components/diff/hooks";
import { handleOf, PersonFace } from "src/components/links/Github";
import { MessageText } from "src/components/links/Markdown";
import { TriedBadge } from "src/components/ready/Tried";
import { Avatar, AvatarFallback, AvatarImage } from "src/components/ui/avatar";
import { Badge, type Tone } from "src/components/ui/badge";
import { ClaudeMark } from "src/components/ui/brands";
import { Button } from "src/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "src/components/ui/dropdown-menu";
import { useComments, useEditDraft, useReactOnGithub, useReplyOnGithub, useResolveOnGithub } from "src/queries/comments.query";
import { useMe } from "src/queries/me.query";
import { errorText, useAddMessage, useArchiveThread, useMarkSeen } from "src/queries/messages.mutation";
import { useSession } from "src/queries/messages.query";
import { useLayer } from "src/queries/review.query";
import { useCancelReview, useReviewRun } from "src/queries/reviewers.query";
import { useViewStore } from "src/store/view.store";
import { anchorKey } from "src/utils/anchors";
import { cn } from "src/utils/cn";
import { ago, fullDate } from "src/utils/dates";
import { languageOf } from "src/utils/diff";
import { arrived } from "src/utils/motion";

const SEVERITY_TONE = { high: "danger", medium: "warning", low: "neutral" } as const;

// How bad Claude says a review finding is.
export function SeverityBadge({ message }: { message: Message }) {
  const severity = message.review?.severity;
  return severity ? <Badge tone={SEVERITY_TONE[severity]}>{severity} severity</Badge> : null;
}

export function StateBadge({ state }: { state: NoteState }) {
  const text = STATE_TEXT[state];
  return text ? <Badge tone={STATE_TONE[state]}>{text}</Badge> : null;
}

// Where a thread stands: its state, or for a step Claude tried by hand or the app it ran, how that went, since
// either is answered whatever happened. How it went at an earlier head says so.
export function ThreadState({ thread }: { thread: ClaudeThread }) {
  const { root, replies } = thread;
  const tried = root.state === "answered" ? replies.findLast(m => m.from === "claude" && m.tried)?.tried : undefined;
  const head = useLayer("layer" in root.anchor ? (root.anchor.layer ?? null) : null)?.meta.headSha;
  if (!tried) {
    return <StateBadge state={root.state} />;
  }
  return <TriedBadge outcome={tried.outcome} ran={root.action?.skill === "run"} old={head !== undefined && tried.head !== head} />;
}

// What the check after a review made of a finding.
const CHECKED: Record<Verdict, { text: string; title: string; tone: Tone }> = {
  confirmed: { text: "Confirmed", title: "A second look at the code found it true", tone: "success" },
  unsure: { text: "Unsure", title: "A second look at the code couldn't settle it", tone: "warning" },
  refuted: { text: "Refuted", title: "A second look at the code found it isn't so", tone: "neutral" },
};

// What else is known of a review finding: what the check made of it, whether both reviewers found it, an earlier review read the same code, the
// user dismissed it, or its code is gone.
export function FindingBadges({ message }: { message: Message }) {
  const { missed, dismissed, checked } = message.review ?? {};
  return (
    <>
      {checked && (
        <Badge tone={CHECKED[checked.verdict].tone} title={CHECKED[checked.verdict].title}>
          {CHECKED[checked.verdict].text}
        </Badge>
      )}
      {message.by === "both" && <Badge tone="outline">Found by both</Badge>}
      {missed && <Badge tone="outline">Missed before</Badge>}
      {dismissed && <Badge>Dismissed: {DISMISS_TEXT[dismissed].toLowerCase()}</Badge>}
      {standing(message) === "outdated" && <Badge tone="outline">Outdated</Badge>}
    </>
  );
}

// The change Claude proposes for a finding, as the few lines of diff it sent, coloured as the code of the finding's file.
function Patch({ text, path }: { text: string; path: string | null }) {
  const highlighter = useHighlighter();
  // ponytail: a file or @@ header line is coloured as code too; leave those plain if findings start to carry them.
  const rows = useMemo(
    () => text.split("\n").map((line): [string, string] => (/^[-+ ]/.test(line) ? [line.charAt(0), line.slice(1)] : ["", line])),
    [text],
  );
  const segments = useMemo(() => highlighter?.highlightSides(rows, path ? languageOf(path) : null), [highlighter, rows, path]);
  return (
    <figure className="grid gap-1">
      <figcaption className="text-muted-foreground text-xs">Proposed patch</figcaption>
      <pre className="overflow-x-auto rounded-md border bg-muted/60 py-1.5 font-mono text-[12.5px] leading-normal">
        {rows.map(([sign, code], index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: a patch's lines have no id and keep their order
          <span key={index} className={cn("block px-2.5", sign === "+" ? "bg-diff-add" : sign === "-" && "bg-diff-del")}>
            {sign}
            {code ? <CodeText text={code} segments={segments?.[index]} /> : !sign && " "}
          </span>
        ))}
      </pre>
    </figure>
  );
}

function Delivery({ message }: { message: Message }) {
  if (message.from === "claude" || message.review?.background) {
    return null;
  }
  if (message.kind === "post") {
    return <span className="text-muted-foreground text-xs">For reviewers only</span>;
  }
  if (message.status === "sent" && message.state === "open") {
    return <Badge tone="outline">Waiting for a session</Badge>;
  }
  return message.status === "delivered" && message.state === "open" ? <span className="text-muted-foreground">Claude has it</span> : null;
}

// Three dots that rise in turn while Claude is at work.
export function Thinking() {
  return (
    <span className="motion-thinking inline-flex shrink-0 items-center gap-[3px]" aria-hidden>
      <span />
      <span />
      <span />
    </span>
  );
}

// Under a thread Claude owes an answer on: what the session says it's doing for it, or one of Claude Code's verbs.
function Working({ thread, waiting }: { thread: string; waiting: Message | null }) {
  const { data: session } = useSession();
  const activity = session?.listening && session.activity?.thread === thread ? session.activity : null;
  if (!activity && !(waiting && session?.listening)) {
    return null;
  }
  return (
    <p className="motion-fade flex items-center gap-2 text-muted-foreground text-xs" aria-live="polite">
      <Thinking />
      {activity ? activity.text : `${verbFor(waiting?.id ?? "")}…`}
    </p>
  );
}

// Under a review the server is running, or on the ready check: the last thing its reviewer was seen doing, and a way
// to stop it.
export function RunningReview({ n, className }: { n: number | undefined; className?: string }) {
  const run = useReviewRun(n);
  const cancel = useCancelReview();
  return run ? (
    <div className={cn("motion-fade flex items-center gap-2 text-muted-foreground text-xs", className)}>
      <Thinking />
      {/* A line for each reviewer when there are two. */}
      <span className="grid min-w-0" title={run.text}>
        {run.text.split("\n").map(line => (
          <span key={line} className="truncate">
            {line}
          </span>
        ))}
      </span>
      <span className="shrink-0" title={fullDate(run.at)}>
        Started {ago(run.at)}
      </span>
      <Button
        size="sm"
        variant="outline"
        className="ml-auto text-foreground"
        disabled={cancel.isPending}
        onClick={() => cancel.mutate(run.n)}
      >
        Cancel
      </Button>
    </div>
  ) : null;
}

// The PR a message's links resolve in: its own, else the one on screen.
export const layerOf = (message: Message, shown: number | null) =>
  "layer" in message.anchor && message.anchor.layer !== undefined ? message.anchor.layer : (shown ?? 0);

export function Bubble({ message }: { message: Message }) {
  const shown = useViewStore(state => state.layer);
  const layer = layerOf(message, shown);
  const mine = message.from === "user";
  const me = useMe();
  const { author } = message;
  // Someone else's only on a review shared before sharing was taken out; no author is when gh couldn't say who.
  const own = !author || author.id === me?.person?.id;
  return (
    <div className={cn("rounded-md border px-2.5 py-2", mine ? "bg-background" : "border-primary/25 bg-primary/6")}>
      <div className="flex flex-wrap items-center gap-x-2 text-xs">
        <span className={cn("inline-flex items-center gap-1.5 font-medium", mine ? "text-foreground/75" : "text-primary")}>
          {mine && !own && author && <PersonFace person={author} />}
          {!mine ? reviewerName(message) : own ? "You" : handleOf(author)}
        </span>
        <time dateTime={message.at} title={fullDate(message.at)} className="text-muted-foreground">
          {ago(message.at)}
        </time>
        {mine && message.replyTo && <Delivery message={message} />}
      </div>
      <MessageText text={message.text} layer={layer} className="mt-1" />
      <FixNote message={message} layer={layer} />
      {message.images && (
        <div className="mt-1.5">
          <Screenshots ids={message.images} />
        </div>
      )}
    </div>
  );
}

// A follow-up takes its thread's anchor; a new message from the drawer takes anchor. What is typed is kept as a
// composer's is, so it outlives the thread folding or the drawer closing.
export function ReplyBox({
  replyTo,
  anchor,
  placeholder,
  autoFocus,
  onEscape,
}: {
  replyTo?: string;
  anchor?: Anchor;
  placeholder: string;
  autoFocus?: boolean;
  onEscape?: () => void;
}) {
  const key = replyTo ? replyKey(replyTo) : anchor ? anchorKey(anchor) : "";
  const [text, setText] = useState(() => draftText(key));
  const add = useAddMessage();
  const shots = useScreenshots();
  const blocked = !text.trim() || add.isPending || shots.uploading;

  const update = (value: string) => {
    setText(value);
    saveDraftText(key, value);
  };
  const submit = (event?: FormEvent) => {
    event?.preventDefault();
    if (text.trim() && !add.isPending && !shots.uploading) {
      add.mutate(
        { text, replyTo, anchor, ...(shots.images.length && { images: shots.images }) },
        {
          onSuccess: () => {
            update("");
            shots.clear();
          },
        },
      );
    }
  };

  return (
    <form onSubmit={event => submit(event)} className="grid grid-cols-[minmax(0,1fr)] gap-1.5" {...shots.handlers}>
      <Screenshots ids={shots.images} onRemove={shots.remove} />
      <MarkdownEditor
        autoFocus={autoFocus}
        value={text}
        onChange={update}
        onSend={() => submit()}
        onEscape={onEscape}
        onFiles={shots.take}
        sendKey="enter"
        label={placeholder}
        placeholder={placeholder}
        skills
      />
      <SendControls onSend={() => submit()} disabled={blocked} sendKeys="↵">
        {shots.error && <span className="mr-auto text-danger text-sm">{shots.error}</span>}
        {add.isError && <span className="mr-auto text-danger text-sm">{errorText(add.error, "That didn't go through.")}</span>}
      </SendControls>
    </form>
  );
}

// A thread with Claude. A settled one folds to its last answer and opens again on a click.
export function ClaudeThreadBlock({ thread, className, expanded }: { thread: ClaudeThread; className?: string; expanded?: boolean }) {
  const { root, replies } = thread;
  // A finding of a review the user asked for, which Claude wrote first, and whether its code has left the diff.
  const finding = root.from === "claude" && root.review !== undefined;
  const gone = finding && standing(root) === "outdated";
  // A follow-up left half typed keeps its thread open, so it isn't out of sight when Claude settles the thread.
  const typing = () => draftText(replyKey(root.id)) !== "";
  const [open, setOpen] = useState(() => expanded ?? (!(root.resolved || gone) || typing()));
  const [toggled, setToggled] = useState(false);
  const [replying, setReplying] = useState(typing);
  const [wasResolved, setWasResolved] = useState(root.resolved);
  const add = useAddMessage();
  const archive = useArchiveThread();
  // An answer counts as seen once its thread has been on screen, open, wherever on the page that is.
  const box = useRef<HTMLDivElement>(null);
  const { mutate: markSeen } = useMarkSeen();
  const { data: session } = useSession();
  const unseen = open ? unseenReply(thread)?.id : undefined;
  useEffect(() => {
    if (!unseen || !box.current) {
      return;
    }
    const watch = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) {
        watch.disconnect();
        markSeen(root.id);
      }
    });
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [unseen, root.id, markSeen]);
  if (wasResolved !== root.resolved) {
    setWasResolved(root.resolved);
    setOpen(!root.resolved || typing());
  }
  const answer = replies.findLast(m => m.from === "claude");
  const Toggle = open ? ChevronDown : ChevronRight;
  const entries = timeline(root, replies);
  // The session is saying what it's doing for this thread right now.
  const live = Boolean(session?.listening && session.activity?.thread === root.id);
  // Questions stand until the user has said something after them.
  const last = replies.findLast(m => m.kind !== "post");
  const asking = last?.from === "claude" && last.ask?.length && !root.archived ? last : undefined;
  const fixing = finding && fixable(root, replies);
  // A person's thread on the code of a PR a review was asked for can say the review missed it.
  const anchorLayer = "layer" in root.anchor ? root.anchor.layer : undefined;
  const onCode =
    root.from === "user" &&
    !root.review &&
    !root.suggest &&
    Boolean(root.anchor.path) &&
    ["line", "hunk", "file"].includes(root.anchor.kind);
  return (
    <div
      ref={box}
      id={`t-${root.id}`}
      className={cn("grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 border-l-2 border-l-primary/50 bg-card px-3 py-2.5 font-sans", className)}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => {
            setOpen(!open);
            setToggled(true);
          }}
          aria-expanded={open}
          className="hit inline-flex cursor-pointer items-center gap-1 font-medium text-foreground/80 hover:text-foreground"
        >
          <Toggle className="size-3.5" />
          {finding
            ? `${root.by ? `${reviewerName(root)}'s finding` : "Finding"} from review ${root.review?.n}`
            : root.kind === "note"
              ? "Note to Claude"
              : root.kind === "post"
                ? "Post"
                : root.review?.background
                  ? `${reviewerName(root)}'s review`
                  : "Chat with Claude"}
          {root.anchor.kind === "line" && root.anchor.endLine && root.anchor.endLine !== root.anchor.line
            ? `, lines ${root.anchor.line} to ${root.anchor.endLine}`
            : ""}
        </button>
        <SeverityBadge message={root} />
        {finding && root.review?.recommended && !root.resolved && !gone && <Badge tone="primary">Act on this</Badge>}
        <ThreadState thread={thread} />
        <TurnBadge thread={thread} />
        {finding && <FindingBadges message={root} />}
        {onCode && <MissBadge source={root.id} />}
        {/* Who has it is the turn's to say once Claude has asked something back. */}
        {turnOf(root, replies) !== "you" && <Delivery message={root} />}
        {replies.length > 0 && !open && (
          <span className="text-muted-foreground">
            {replies.length} {replies.length === 1 ? "reply" : "replies"}
          </span>
        )}
      </div>
      {open ? (
        <div className={cn("grid grid-cols-[minmax(0,1fr)] gap-2", toggled && "motion-grow")}>
          {entries.map((entry, index) => {
            if ("steps" in entry) {
              return <Steps key={entry.steps[0]?.at} steps={entry.steps} running={live && index === entries.length - 1} />;
            }
            if ("note" in entry) {
              return <Note key={entry.note.at} note={entry.note} />;
            }
            const { message } = entry;
            return message === root ? (
              <Fragment key={message.id}>
                <Bubble message={message} />
                {finding && root.review?.checked && (
                  <div className="text-muted-foreground text-sm">
                    <MessageText
                      text={`**${CHECKED[root.review.checked.verdict].text} by a second look:** ${root.review.checked.why}`}
                      layer={anchorLayer ?? 0}
                    />
                  </div>
                )}
                {finding && root.review?.patch && <Patch text={root.review.patch} path={root.anchor.path} />}
              </Fragment>
            ) : (
              // The gap is padding inside the box that grows, so the space opens with the message.
              <div key={message.id} className={cn("-mt-2", arrived(message.at) && "motion-arrive")}>
                <div className="pt-2">
                  <Bubble message={message} />
                </div>
              </div>
            );
          })}
          {asking && <Ask message={asking} pending={add.isPending} onAnswer={text => add.mutate({ text, replyTo: root.id })} />}
          {asking && add.isError && <span className="text-danger text-sm">{errorText(add.error, "That didn't go through.")}</span>}
          {!(live && "steps" in (entries.at(-1) ?? {})) && <Working thread={root.id} waiting={awaited(root, replies)} />}
          {root.review?.background && !finding && <RunningReview n={root.review.n} />}
          {(fixing || !replying || finding) && (
            <div className="flex flex-wrap items-center gap-2">
              {fixing && (
                <Button size="sm" disabled={add.isPending} onClick={() => add.mutate({ text: "Fix this.", replyTo: root.id })}>
                  Fix this
                </Button>
              )}
              {!replying && (
                <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => setReplying(true)}>
                  <Reply />
                  Reply
                </Button>
              )}
              {fixing && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button size="sm" variant="ghost" disabled={archive.isPending}>
                      Dismiss
                      <ChevronDown />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start">
                    {DISMISS_REASONS.map(reason => (
                      <DropdownMenuItem key={reason} onSelect={() => archive.mutate({ id: root.id, archived: true, reason })}>
                        {DISMISS_TEXT[reason]}
                      </DropdownMenuItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
              {finding && <RateFinding finding={root} className="ml-auto" />}
              {onCode && !replying && <MissButton source={root.id} request={{ thread: root.id }} layer={anchorLayer} />}
            </div>
          )}
          {replying && (
            <ReplyBox
              replyTo={root.id}
              autoFocus
              onEscape={() => setReplying(false)}
              placeholder={
                root.kind === "post" ? "Reply to the thread" : root.resolved ? "Reopen it with a reply to Claude" : "Reply to Claude"
              }
            />
          )}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            setToggled(true);
          }}
          className="cursor-pointer truncate text-left text-muted-foreground text-sm hover:text-foreground"
        >
          {answer ? `${reviewerName(answer)}: ${oneLine(answer.text)}` : oneLine(root.text)}
        </button>
      )}
    </div>
  );
}

const initials = (login: string | null) => (login ?? "?").slice(0, 2).toUpperCase();

const REACTION_NAME: Record<ReactionContent, string> = {
  THUMBS_UP: "thumbs up",
  THUMBS_DOWN: "thumbs down",
  LAUGH: "laugh",
  HOORAY: "hooray",
  CONFUSED: "confused",
  HEART: "heart",
  ROCKET: "rocket",
  EYES: "eyes",
};

// GitHub's reactions on a comment. The owner adds theirs from the picker, and a click on one of theirs takes it away.
function Reactions({ comment, layer, canReact }: { comment: GithubComment; layer: number; canReact: boolean }) {
  const react = useReactOnGithub(layer);
  if (comment.reactions.length === 0 && !canReact) {
    return null;
  }
  const toggle = (content: ReactionContent, on: boolean) => react.mutate({ comment: comment.id, content, on });
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1">
      {comment.reactions.map(({ content, count, mine }) => (
        <button
          key={content}
          type="button"
          disabled={!canReact || react.isPending}
          onClick={() => toggle(content, !mine)}
          aria-pressed={mine}
          title={`${REACTION_NAME[content]}${canReact ? (mine ? ", click to take yours away" : ", click to add yours") : ""}`}
          className={cn(
            "inline-flex h-6 items-center gap-1 rounded-full border px-2 text-xs tabular-nums pointer-coarse:h-9",
            mine ? "border-primary/50 bg-primary/10 text-primary-ink" : "bg-background",
            canReact ? "cursor-pointer hover:border-primary/50" : "cursor-default",
          )}
        >
          <span>{REACTION_EMOJI[content]}</span>
          {count}
        </button>
      ))}
      {canReact && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="icon"
              variant="ghost"
              className="size-6 pointer-coarse:size-9"
              aria-label="Add a reaction on GitHub"
              title="Add a reaction on GitHub"
            >
              <SmilePlus className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="flex gap-0.5 p-1">
            {REACTIONS.map(content => {
              const mine = comment.reactions.some(r => r.content === content && r.mine);
              return (
                <DropdownMenuItem
                  key={content}
                  aria-label={REACTION_NAME[content]}
                  title={REACTION_NAME[content]}
                  onSelect={() => toggle(content, !mine)}
                  className={cn("justify-center px-1.5 text-base", mine && "bg-primary/10")}
                >
                  {REACTION_EMOJI[content]}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {react.isError && <span className="text-danger text-xs">{errorText(react.error, "GitHub didn't take it.")}</span>}
    </div>
  );
}

// A comment waiting in the owner's review, open for a change of wording.
function DraftEditor({ comment, layer, onDone }: { comment: GithubComment; layer: number; onDone: () => void }) {
  const [text, setText] = useState(comment.body);
  const { data: comments } = useComments(layer, true);
  const edit = useEditDraft(layer);
  const blocked = !text.trim() || edit.isPending;
  const save = () => {
    if (!blocked) {
      edit.mutate({ comment: comment.id, body: text }, { onSuccess: onDone });
    }
  };
  return (
    <div className="mt-1 grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <MarkdownEditor
        autoFocus
        value={text}
        onChange={setText}
        onSend={save}
        onEscape={onDone}
        sendKey="mod-enter"
        label="Edit your comment"
        placeholder="Your comment"
        skills={false}
        github={{ layer, people: comments?.people ?? [] }}
        className="bg-background [&_.ProseMirror]:min-h-12"
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {edit.isError && <span className="mr-auto text-danger text-sm">{errorText(edit.error, "GitHub didn't take it.")}</span>}
        <Button size="sm" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button size="sm" onClick={save} disabled={blocked}>
          {edit.isPending ? "Saving…" : "Save"}
        </Button>
      </div>
    </div>
  );
}

// can is for the owner where the page may post: react to what is posted, and change what waits in their review.
function CommentView({ comment, layer, can }: { comment: GithubComment; layer: number; can: boolean }) {
  const [editing, setEditing] = useState(false);
  const remove = useEditDraft(layer);
  return (
    <div className="flex gap-2.5">
      <Avatar size="sm" className="mt-0.5">
        {comment.avatar && comment.author && (
          <AvatarImage src={`/api/layers/${layer}/comments/avatar/${encodeURIComponent(comment.author)}`} alt="" />
        )}
        <AvatarFallback>{initials(comment.author)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 text-xs">
          <span className="font-medium">{comment.author ?? "someone"}</span>
          <time dateTime={comment.at} title={fullDate(comment.at)} className="text-muted-foreground">
            {ago(comment.at)}
          </time>
          {comment.pending && <Badge tone="warning">In your review, only you can see it</Badge>}
          {comment.pending && can && !editing && (
            <span className="ml-auto flex items-center">
              <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setEditing(true)}>
                Edit
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-6 px-2 text-xs"
                disabled={remove.isPending}
                onClick={() => remove.mutate({ comment: comment.id, body: null })}
              >
                Delete
              </Button>
            </span>
          )}
        </div>
        {remove.isError && <p className="text-danger text-xs">{errorText(remove.error, "GitHub didn't take it.")}</p>}
        {/* At the size of the thread's other messages: Markdown on its own is set for a PR's description. */}
        {editing ? (
          <DraftEditor comment={comment} layer={layer} onDone={() => setEditing(false)} />
        ) : (
          <MessageText text={comment.body} layer={layer} className="mt-0.5" />
        )}
        <Reactions comment={comment} layer={layer} canReact={can && !comment.pending} />
      </div>
    </div>
  );
}

// What a GitHub thread is about, for a question to Claude: its line where it has one, else its file.
function threadAnchor(layer: Layer | undefined, thread: GithubThread): Anchor | null {
  if (!layer) {
    return null;
  }
  if (thread.place) {
    const { file, hunk, side, line } = thread.place;
    return { kind: "line", layer: layer.id, file, hunk, side, line };
  }
  const file = layer.files.find(f => f.path === thread.path);
  return file ? { kind: "file", layer: layer.id, file: file.id } : { kind: "general", layer: layer.id };
}

// The thread quoted into the message, so Claude reads what was said and where, ahead of what the user asks.
function quoteThread(thread: GithubThread) {
  const said = thread.comments
    .map(c => `**@${c.author ?? "someone"}**${c.url ? ` ([on GitHub](${c.url}))` : ""}:\n${c.body.trim()}`)
    .join("\n\n");
  const cut = said.length > 2500 ? `${said.slice(0, 2500)}…` : said;
  return `${cut
    .split("\n")
    .map(line => (line ? `> ${line}` : ">"))
    .join("\n")}\n\n`;
}

// One box under a GitHub thread: what is typed goes onto the thread on GitHub as the owner's gh login, or to Claude
// with the thread quoted ahead of it, so Claude reads what was said and where. What is typed outlives the thread folding.
function GithubReplyBox({
  layer,
  thread,
  ask,
  toGithub,
  onDone,
}: {
  layer: number;
  thread: GithubThread;
  ask: Anchor | null;
  toGithub: boolean;
  onDone: () => void;
}) {
  const key = `gh:${replyKey(thread.id)}`;
  const [text, setText] = useState(() => draftText(key));
  const { data: comments } = useComments(layer, toGithub);
  const reply = useReplyOnGithub(layer, thread.id);
  const add = useAddMessage();
  const busy = reply.isPending || add.isPending;
  const update = (value: string) => {
    setText(value);
    saveDraftText(key, value);
  };
  const done = () => {
    update("");
    onDone();
  };
  const toClaude = () => {
    if (ask && text.trim() && !busy) {
      add.mutate({ text: quoteThread(thread) + text, anchor: ask }, { onSuccess: done });
    }
  };
  const post = (review: boolean) => {
    if (toGithub && text.trim() && !busy) {
      reply.mutate({ body: text, ...(review && { review }) }, { onSuccess: done });
    }
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-1.5">
      <MarkdownEditor
        autoFocus
        value={text}
        onChange={update}
        onSend={ask ? toClaude : () => post(Boolean(comments?.review))}
        onEscape={onDone}
        sendKey="mod-enter"
        label="Reply"
        placeholder={toGithub ? (ask ? "A reply on GitHub, or a question for Claude" : "A reply on GitHub") : "A question for Claude"}
        skills={false}
        github={toGithub ? { layer, people: comments?.people ?? [] } : undefined}
        className="bg-background [&_.ProseMirror]:min-h-12"
      />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {reply.isError && <span className="mr-auto text-danger text-sm">{errorText(reply.error, "GitHub didn't take it.")}</span>}
        {add.isError && <span className="mr-auto text-danger text-sm">{errorText(add.error, "That didn't go through.")}</span>}
        <Button size="sm" variant="ghost" className="px-2 pointer-coarse:h-11" onClick={onDone}>
          Cancel
        </Button>
        {toGithub && comments && (
          <GithubButtons
            comments={comments}
            sending={reply.isPending ? (reply.variables.review ? "review" : "now") : null}
            disabled={!text.trim() || busy}
            onSend={post}
          />
        )}
        {ask && (
          <Button
            size="sm"
            className="pointer-coarse:h-11"
            onClick={toClaude}
            disabled={!text.trim() || busy}
            title={`Claude gets it now, with this thread quoted (${SEND_KEYS})`}
          >
            <ClaudeMark />
            Send to Claude
          </Button>
        )}
      </div>
    </div>
  );
}

// A review thread already on the pull request, in GitHub's grey rather than Claude's colour. The owner can reply to
// it and resolve it there.
export function GithubThreadBlock({ view, className }: { view: GithubThreadView; className?: string }) {
  const { thread, layer } = view;
  const [open, setOpen] = useState(!thread.resolved);
  const [toggled, setToggled] = useState(false);
  const [replying, setReplying] = useState(() => draftText(`gh:${replyKey(thread.id)}`) !== "");
  const { data: comments } = useComments(layer, true);
  const canPost = Boolean(comments?.canPost);
  const resolve = useResolveOnGithub(layer, thread.id);
  const link = thread.comments.find(c => c.url)?.url;
  const Toggle = open ? ChevronDown : ChevronRight;
  const canResolve = canPost && !thread.comments[0]?.pending && (thread.resolved ? thread.can.unresolve : thread.can.resolve);
  const shownLayer = useLayer(layer);
  const ask = threadAnchor(shownLayer, thread);
  const first = thread.comments[0];
  // A thread of the owner's own draft review has nobody to answer yet: it is edited or deleted instead.
  const draft = Boolean(first?.pending);
  const toGithub = canPost && thread.can.reply && !draft;
  const miss = {
    layer,
    github: {
      id: thread.id,
      path: thread.path,
      line: thread.line,
      text: thread.comments
        .map(c => `@${c.author ?? "someone"}: ${c.body.trim()}`)
        .join("\n\n")
        .slice(0, 4000),
      author: first?.author ?? null,
      url: first?.url ?? null,
    },
  };
  return (
    <div
      id={`t-gh-${thread.id}`}
      className={cn("grid gap-2.5 border-l-2 border-l-foreground/30 bg-muted/50 px-3 py-2.5 font-sans", className)}
    >
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <button
          type="button"
          onClick={() => {
            setOpen(!open);
            setToggled(true);
          }}
          aria-expanded={open}
          className="inline-flex cursor-pointer items-center gap-1 font-medium text-foreground/80 hover:text-foreground"
        >
          <Toggle className="size-3.5" />
          On GitHub
          {view.where ? `, ${view.where}` : ""}
          {thread.startLine && thread.line && thread.startLine !== thread.line ? `, lines ${thread.startLine} to ${thread.line}` : ""}
        </button>
        {thread.resolved && <Badge tone="success">Resolved</Badge>}
        {thread.outdated && <Badge tone="outline">Outdated</Badge>}
        <MissBadge source={`gh:${thread.id}`} />
        {!open && (
          <span className="min-w-0 truncate text-muted-foreground">
            {thread.comments.length} {thread.comments.length === 1 ? "comment" : "comments"}
          </span>
        )}
        {link && (
          <a href={link} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-primary hover:underline">
            Open on GitHub <ExternalLink className="size-3" />
          </a>
        )}
      </div>
      {open && (
        <div className={cn("grid gap-2.5", toggled && "motion-grow")}>
          {thread.comments.map(comment => (
            <CommentView key={comment.id} comment={comment} layer={layer} can={canPost} />
          ))}
          {replying && <GithubReplyBox layer={layer} thread={thread} ask={ask} toGithub={toGithub} onDone={() => setReplying(false)} />}
          {!replying && (
            <div className="flex flex-wrap items-center gap-2">
              {(ask || toGithub) && (
                <Button size="sm" variant="outline" className="pointer-coarse:h-11" onClick={() => setReplying(true)}>
                  <Reply />
                  {draft ? "Ask Claude" : "Reply"}
                </Button>
              )}
              {canResolve && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="pointer-coarse:h-11"
                  disabled={resolve.isPending}
                  onClick={() => resolve.mutate(!thread.resolved, { onSuccess: () => setOpen(thread.resolved) })}
                >
                  {thread.resolved ? <RotateCcw /> : <Check />}
                  {thread.resolved ? "Unresolve" : "Resolve"}
                </Button>
              )}
              {!draft && <MissButton source={`gh:${thread.id}`} request={miss} layer={layer} />}
              {resolve.isError && <span className="text-danger text-sm">{errorText(resolve.error, "GitHub didn't take it.")}</span>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// A thread as it shows under the thing it is about.
export function ThreadBlock({ thread }: { thread: Thread }) {
  return thread.kind === "github" ? <GithubThreadBlock view={thread} /> : <ClaudeThreadBlock thread={thread} />;
}
