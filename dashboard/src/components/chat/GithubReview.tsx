import { useState } from "react";
import type { CommentsResponse, DraftReview, GithubThread, ReviewAction } from "shared/comments";

import { draftText, saveDraftText } from "src/components/chat/chat.store";
import { MarkdownEditor } from "src/components/chat/MarkdownEditor";
import { oneLine } from "src/components/chat/notes";
import { plural } from "src/components/guide/visible";
import { GithubMark } from "src/components/ui/brands";
import { Button } from "src/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "src/components/ui/dialog";
import { useComments, useSubmitReview } from "src/queries/comments.query";
import { errorText } from "src/queries/messages.mutation";
import { useLayer } from "src/queries/review.query";
import { cn } from "src/utils/cn";

// The two ways a box's text goes onto the pull request: into the login's draft review, which nobody else sees until it
// is submitted, or straight away as a comment of its own. GitHub takes no comment of its own while a review is open.
export function GithubButtons({
  comments,
  sending,
  disabled,
  why,
  onSend,
}: {
  comments: Pick<CommentsResponse, "login" | "review">;
  // Which of the two is on its way.
  sending: "review" | "now" | null;
  disabled: boolean;
  // Why neither can be used, when the box knows.
  why?: string;
  onSend: (review: boolean) => void;
}) {
  const { login, review } = comments;
  const as = `@${login ?? "your gh login"}`;
  return (
    <>
      <Button
        size="sm"
        variant="outline"
        className="pointer-coarse:h-11"
        onClick={() => onSend(true)}
        disabled={disabled}
        title={
          why ??
          `${review ? "Adds it to your review" : "Starts a review"} on GitHub, as ${as}. Only you see it until you submit the review.`
        }
      >
        <GithubMark />
        {sending === "review" ? "Adding…" : "Add to review"}
      </Button>
      {!review && (
        <Button
          size="sm"
          variant="outline"
          className="pointer-coarse:h-11"
          onClick={() => onSend(false)}
          disabled={disabled}
          title={why ?? `Posts it on the pull request now, as ${as}. Claude doesn't see it.`}
        >
          <GithubMark />
          {sending === "now" ? "Posting…" : "Post to GitHub"}
        </Button>
      )}
    </>
  );
}

const VERDICTS: { action: Exclude<ReviewAction, "discard">; label: string; hint: string }[] = [
  { action: "comment", label: "Comment", hint: "Feedback without a verdict" },
  { action: "approve", label: "Approve", hint: "The change is good to merge" },
  { action: "request-changes", label: "Request changes", hint: "Something has to change before it merges" },
];

const whereOf = ({ path, line, onFile }: GithubThread) => (onFile || line === null ? path : `${path}:${line}`);

function SubmitForm({
  layer,
  comments,
  review,
  onDone,
}: {
  layer: number;
  comments: CommentsResponse;
  review: DraftReview;
  onDone: () => void;
}) {
  const key = `gh-review:${layer}`;
  const [text, setText] = useState(() => draftText(key) || review.body);
  const [action, setAction] = useState<(typeof VERDICTS)[number]["action"]>("comment");
  const [discarding, setDiscarding] = useState(false);
  const submit = useSubmitReview(layer);
  const waiting = comments.threads.flatMap(thread => thread.comments.filter(c => c.pending).map(comment => ({ thread, comment })));
  const update = (value: string) => {
    setText(value);
    saveDraftText(key, value);
  };
  const send = (chosen: ReviewAction) =>
    submit.mutate(
      { action: chosen, body: chosen === "discard" ? "" : text },
      {
        onSuccess: () => {
          saveDraftText(key, "");
          onDone();
        },
      },
    );
  // GitHub wants something said: comments in the review, or a summary.
  const empty = review.count === 0 && !text.trim() && action !== "approve";
  return (
    <>
      {waiting.length > 0 && (
        <ul className="grid max-h-48 gap-1 overflow-y-auto rounded-md border bg-card px-3 py-2 text-sm" aria-label="Comments in the review">
          {waiting.map(({ thread, comment }) => (
            <li key={comment.id} className="grid min-w-0">
              <span className="truncate font-mono text-muted-foreground text-xs" title={whereOf(thread)}>
                {whereOf(thread)}
              </span>
              <span className="truncate">{oneLine(comment.body)}</span>
            </li>
          ))}
        </ul>
      )}
      <MarkdownEditor
        value={text}
        onChange={update}
        onSend={() => !submit.isPending && !empty && send(action)}
        sendKey="mod-enter"
        label="Summary"
        placeholder="A summary, if you want one"
        skills={false}
        github={{ layer, people: comments.people }}
        className="[&_.ProseMirror]:min-h-20"
      />
      <fieldset className="grid gap-1.5">
        <legend className="sr-only">Verdict</legend>
        {VERDICTS.map(({ action: value, label, hint }) => {
          const off = comments.ownPr && value !== "comment";
          return (
            <label
              key={value}
              className={cn(
                "flex items-baseline gap-2 text-sm pointer-coarse:min-h-11 pointer-coarse:items-center",
                off ? "opacity-50" : "cursor-pointer",
              )}
            >
              <input
                type="radio"
                name="verdict"
                value={value}
                checked={action === value}
                disabled={off}
                onChange={() => setAction(value)}
                className="accent-primary"
              />
              <span className="shrink-0 font-medium">{label}</span>
              <span className="text-muted-foreground">{hint}</span>
            </label>
          );
        })}
        {comments.ownPr && <p className="text-muted-foreground text-xs">It's your own pull request, so GitHub only takes comments.</p>}
      </fieldset>
      {submit.isError && <p className="text-danger text-sm">{errorText(submit.error, "GitHub didn't take it.")}</p>}
      <div className="flex flex-wrap items-center justify-end gap-2">
        {discarding ? (
          <>
            <span className="mr-auto text-sm">
              {review.count > 0 ? `Discard the review and its ${plural(review.count, "comment")}?` : "Discard the review?"} It can't be
              undone.
            </span>
            <Button size="sm" variant="ghost" onClick={() => setDiscarding(false)}>
              Keep it
            </Button>
            <Button
              size="sm"
              variant="outline"
              className="border-danger text-danger hover:bg-danger/10"
              disabled={submit.isPending}
              onClick={() => send("discard")}
            >
              Discard
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" className="mr-auto" disabled={submit.isPending} onClick={() => setDiscarding(true)}>
              Discard review
            </Button>
            <Button
              size="sm"
              disabled={submit.isPending || empty}
              title={`Everyone on the pull request sees it, from @${comments.login ?? "your gh login"}`}
              onClick={() => send(action)}
            >
              <GithubMark />
              {submit.isPending ? "Submitting…" : "Submit review"}
            </Button>
          </>
        )}
      </div>
    </>
  );
}

// Shows while the login has a review started on this PR, here or on GitHub: how many comments wait in it, and the way
// to send them all with a verdict. short is for a phone's header.
export function SubmitReview({ layer, short = false }: { layer: number; short?: boolean }) {
  const shown = useLayer(layer);
  const { data: comments } = useComments(layer, Boolean(shown?.capabilities.github));
  const [open, setOpen] = useState(false);
  const review = comments?.review;
  if (!comments?.canPost || !review) {
    return null;
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button
          size="sm"
          className={cn("shrink-0", short && "px-2")}
          aria-label={`Submit review, ${plural(review.count, "comment")} waiting`}
          title={`${plural(review.count, "comment")} waiting in your review on GitHub`}
        >
          <GithubMark />
          <span>
            Submit{!short && <span className="max-[96rem]:hidden"> review</span>} ({review.count})
          </span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogTitle>Submit your review of #{shown?.meta.number}</DialogTitle>
        <DialogDescription>
          {plural(review.count, "comment")}, counting any you wrote on GitHub. Only you can see the review until you submit it.
        </DialogDescription>
        <SubmitForm layer={layer} comments={comments} review={review} onDone={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}
