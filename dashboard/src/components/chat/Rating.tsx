import { FileText, SearchX, ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import type { Message } from "shared/messages";
import { DOWN_TAG, DOWN_TAGS, type DownTag, RATING_TEXT, RATINGS, type Rated, type RepoFeedback, ratingOf } from "shared/reviews";

import { Badge } from "src/components/ui/badge";
import { Button } from "src/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "src/components/ui/popover";
import {
  type MissRequest,
  useFeedback,
  useMarkMiss,
  useMiss,
  useRateFinding,
  useReviewed,
  useSuggestReviewMd,
  useUnmarkMiss,
} from "src/queries/feedback.query";
import { errorText } from "src/queries/messages.mutation";
import { cn } from "src/utils/cn";

// Why a vote is what it is, for its button's title: the user's tag and reason, or what became of the finding.
function titleOf(up: boolean, current: Rated | null) {
  const on = current && (current.rating === "useful") === up;
  if (!on) {
    return up ? "Useful: worth raising" : "Not useful: pick why";
  }
  const what = current.tag ? `${DOWN_TAG[current.tag].text}: ${DOWN_TAG[current.tag].hint.toLowerCase()}` : "Useful";
  if (current.auto) {
    return `${what}. ${current.rating === "useful" ? "Fixed or put off for later" : "Rated so by its dismissal"}; click to vote yourself`;
  }
  return `${what}${current.why ? `. Why: ${current.why}` : ""}. ${up ? "Click to take the vote back" : "Click to change why"}`;
}

const VOTE =
  "hit inline-flex h-6 min-w-6 cursor-pointer items-center justify-center gap-1 rounded-md px-1 text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:h-9 pointer-coarse:min-w-9";

// A thumbs up or down on a finding. Down opens tags for why (wrong, already handled, a nit, intended, out of scope)
// and a line to add; the suggested REVIEW.md changes learn from both. A finding that was fixed counts as a thumbs up
// without a press, and one dismissed counts as its dismissal says.
export function RateFinding({ finding, className }: { finding: Message; className?: string }) {
  const rate = useRateFinding();
  const [asking, setAsking] = useState(false);
  const [why, setWhy] = useState("");
  if (finding.from !== "claude" || !finding.review) {
    return null;
  }
  const current = ratingOf(finding);
  const up = current?.rating === "useful";
  const down = current !== null && !up;
  const pickTag = (tag: DownTag) => {
    rate.mutate({ id: finding.id, vote: "down", tag, ...(why.trim() && { why: why.trim() }) });
    setAsking(false);
  };
  const open = () => {
    setWhy(current && !current.auto ? (current.why ?? "") : "");
    setAsking(true);
  };
  return (
    <Popover open={asking} onOpenChange={setAsking}>
      <PopoverAnchor asChild>
        <fieldset
          aria-label="Rate this finding"
          className={cn("m-0 inline-flex min-w-0 items-center gap-0.5 border-0 p-0 align-middle", className)}
        >
          <button
            type="button"
            disabled={rate.isPending}
            aria-pressed={up}
            aria-label="Useful"
            title={titleOf(true, current)}
            onClick={() => rate.mutate({ id: finding.id, vote: up && !current?.auto ? null : "up" })}
            className={cn(VOTE, up && "bg-success/12 text-success-ink")}
          >
            <ThumbsUp className="size-3.5" />
          </button>
          <button
            type="button"
            disabled={rate.isPending}
            aria-pressed={down}
            aria-label="Not useful"
            title={titleOf(false, current)}
            onClick={open}
            className={cn(VOTE, down && "bg-danger/12 text-danger-ink")}
          >
            <ThumbsDown className="size-3.5" />
            {down && current?.tag && <span className="text-xs">{DOWN_TAG[current.tag].text}</span>}
          </button>
        </fieldset>
      </PopoverAnchor>
      <PopoverContent
        className="grid w-76 gap-2.5"
        onOpenAutoFocus={event => {
          // On a touch screen the line would bring up the keyboard, over the tags. The box takes the focus instead.
          if (matchMedia("(pointer: coarse)").matches) {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }
        }}
      >
        <p className="text-muted-foreground text-xs">
          Why isn't it useful? Add a line if you like, then pick a tag. It helps the next REVIEW.md.
        </p>
        {/* First, since picking a tag saves the vote, with the line, and closes the box. */}
        <input
          aria-label="A line on why, if you like"
          value={why}
          maxLength={200}
          onChange={event => setWhy(event.target.value)}
          onKeyDown={event => {
            if (event.key === "Enter" && current?.tag && !current.auto) {
              pickTag(current.tag);
            }
          }}
          placeholder="A line on why, if you like"
          className="h-8 rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
        />
        <div className="flex flex-wrap gap-1.5">
          {DOWN_TAGS.map(tag => (
            <button
              key={tag}
              type="button"
              title={DOWN_TAG[tag].hint}
              aria-pressed={current?.tag === tag && !current.auto}
              onClick={() => pickTag(tag)}
              className={cn(
                "cursor-pointer rounded-full border px-2.5 py-1 text-xs hover:border-primary/50 hover:bg-primary/10 pointer-coarse:py-2",
                current?.tag === tag && !current.auto && "border-primary/50 bg-primary/12 text-primary-ink",
              )}
            >
              {DOWN_TAG[tag].text}
            </button>
          ))}
        </div>
        {down && !current?.auto && (
          <Button
            size="sm"
            variant="ghost"
            className="justify-self-start px-2"
            onClick={() => {
              rate.mutate({ id: finding.id, vote: null });
              setAsking(false);
            }}
          >
            Take the vote back
          </Button>
        )}
      </PopoverContent>
      {rate.isError && <span className="text-danger text-xs">{errorText(rate.error)}</span>}
    </Popover>
  );
}

// Marks a thread people started on the code as something a review of its PR should have found, or takes that back.
// Only offered once a review of the PR was asked for.
export function MissButton({ source, request, layer }: { source: string; request: MissRequest; layer: number | undefined }) {
  const reviewed = useReviewed(layer);
  const miss = useMiss(source);
  const mark = useMarkMiss();
  const unmark = useUnmarkMiss();
  if (!reviewed) {
    return null;
  }
  const busy = mark.isPending || unmark.isPending;
  const error = mark.error ?? unmark.error;
  return (
    <>
      {/* A quiet link at the end of the row: it is for the few threads a review should have caught. */}
      <Button
        size="sm"
        variant="ghost"
        className="ml-auto h-7 px-2 font-normal text-xs underline-offset-4 hover:bg-transparent hover:underline aria-pressed:text-foreground pointer-coarse:h-11 [&_svg]:size-3.5"
        disabled={busy}
        aria-pressed={Boolean(miss)}
        title={
          miss
            ? "Marked as missed by Claude's review. Click to take it back"
            : "Claude's review should have found this. The suggested REVIEW.md changes learn from it"
        }
        onClick={() => (miss ? unmark.mutate(source) : mark.mutate(request))}
      >
        <SearchX />
        {miss ? "Not missed" : "Review missed this"}
      </Button>
      {error && <span className="text-danger text-sm">{errorText(error)}</span>}
    </>
  );
}

const summary = (repo: RepoFeedback) =>
  [
    ...RATINGS.filter(rating => repo.ratings[rating]).map(rating => `${repo.ratings[rating]} ${RATING_TEXT[rating].toLowerCase()}`),
    ...(repo.misses ? [`${repo.misses} missed`] : []),
  ].join(", ");

// What the owner has said of this repo's reviews, and the ask for Claude to turn it into a pull request that changes
// the repo's REVIEW.md.
export function SuggestReviewMd({ layer, repo }: { layer: number; repo: string }) {
  const feedback = useFeedback()?.repos.find(r => r.repo === repo);
  const suggest = useSuggestReviewMd();
  if (!feedback) {
    return null;
  }
  const said = summary(feedback);
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
      <span>
        {said ? `Rated across ${repo}'s reviews: ${said}.` : "Rate findings, and mark what a review missed, to improve REVIEW.md."}
      </span>
      {said && (
        <Button
          size="sm"
          variant="outline"
          className="text-foreground"
          disabled={suggest.isPending}
          title={`Claude reads the ratings and misses, and opens a pull request on ${repo} that changes its REVIEW.md`}
          onClick={() => suggest.mutate(layer)}
        >
          <FileText />
          Suggest REVIEW.md changes
        </Button>
      )}
      {suggest.isError && <span className="text-danger">{errorText(suggest.error)}</span>}
    </span>
  );
}

// On a thread's header, so a folded thread still says it is marked as one the review missed.
export function MissBadge({ source }: { source: string }) {
  return useMiss(source) ? <Badge tone="warning">Missed by the review</Badge> : null;
}
