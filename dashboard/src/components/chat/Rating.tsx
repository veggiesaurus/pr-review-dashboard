import { FileText, Meh, SearchX, ThumbsDown, ThumbsUp } from "lucide-react";
import { type FormEvent, useState } from "react";
import type { Message } from "shared/messages";
import { RATING_HINT, RATING_TEXT, RATINGS, type Rating, type RepoFeedback, ratingOf } from "shared/reviews";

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
import { useIsOwner } from "src/queries/me.query";
import { errorText } from "src/queries/messages.mutation";
import { cn } from "src/utils/cn";

const ICON = { useful: ThumbsUp, noise: Meh, wrong: ThumbsDown } as const;
const ON = { useful: "text-success bg-success/12", noise: "text-warning bg-warning/14", wrong: "text-danger bg-danger/12" } as const;

// Why a rating is what it is, for its button's title: the user's reason, or what became of the finding.
function titleOf(rating: Rating, current: ReturnType<typeof ratingOf>) {
  const base = `${RATING_TEXT[rating]}: ${RATING_HINT[rating].toLowerCase()}`;
  if (current?.rating !== rating) {
    return base;
  }
  if (current.auto) {
    return `${base}. Rated so by what became of it; click to say so yourself`;
  }
  return `${base}${current.why ? `. Why: ${current.why}` : ""}. Click to take the rating back`;
}

// Three buttons that say how useful a finding was: useful, noise (true but not worth raising) or wrong. Noise and
// wrong ask for a line on why, which the suggested REVIEW.md changes learn from. A rating that what became of the
// finding gives shows lighter, until the user gives their own.
export function RateFinding({ finding, className }: { finding: Message; className?: string }) {
  const rate = useRateFinding();
  const [asking, setAsking] = useState<Rating | null>(null);
  const [why, setWhy] = useState("");
  const owner = useIsOwner();
  if (!owner || finding.from !== "claude" || !finding.review) {
    return null;
  }
  const current = ratingOf(finding);
  const pick = (rating: Rating) => {
    if (current?.rating === rating && !current.auto) {
      rate.mutate({ id: finding.id, rating: null });
      return;
    }
    rate.mutate({ id: finding.id, rating });
    if (rating !== "useful") {
      setWhy(current?.rating === rating ? (current.why ?? "") : "");
      setAsking(rating);
    }
  };
  const save = (event?: FormEvent) => {
    event?.preventDefault();
    if (asking && why.trim()) {
      rate.mutate({ id: finding.id, rating: asking, why: why.trim() });
    }
    setAsking(null);
  };
  return (
    <Popover open={asking !== null} onOpenChange={open => !open && setAsking(null)}>
      <PopoverAnchor asChild>
        <fieldset
          aria-label="Rate this finding"
          className={cn("m-0 inline-flex min-w-0 items-center gap-0.5 border-0 p-0 align-middle", className)}
        >
          {RATINGS.map(rating => {
            const Icon = ICON[rating];
            const on = current?.rating === rating;
            return (
              <button
                key={rating}
                type="button"
                disabled={rate.isPending}
                aria-pressed={on}
                aria-label={RATING_TEXT[rating]}
                title={titleOf(rating, current)}
                onClick={() => pick(rating)}
                className={cn(
                  "hit inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground pointer-coarse:size-9",
                  on && ON[rating],
                  on && current?.auto && "opacity-60",
                )}
              >
                <Icon className="size-3.5" />
              </button>
            );
          })}
        </fieldset>
      </PopoverAnchor>
      <PopoverContent className="w-72">
        <form onSubmit={save} className="grid gap-2">
          <label className="grid gap-1 text-xs">
            <span className="text-muted-foreground">
              Rated {asking ? RATING_TEXT[asking].toLowerCase() : ""}. Why, in a line? It helps the next REVIEW.md.
            </span>
            <input
              // biome-ignore lint/a11y/noAutofocus: the box opens because the user asked to rate, to take the reason
              autoFocus
              value={why}
              maxLength={200}
              onChange={event => setWhy(event.target.value)}
              placeholder={asking === "wrong" ? "e.g. the caller already checks for null" : "e.g. style the formatter handles"}
              className="h-8 rounded-md border bg-background px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </label>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setAsking(null)}>
              Skip
            </Button>
            <Button type="submit" size="sm" disabled={!why.trim()}>
              Save
            </Button>
          </div>
        </form>
      </PopoverContent>
      {rate.isError && <span className="text-danger text-xs">{errorText(rate.error)}</span>}
    </Popover>
  );
}

// Marks a thread people started on the code as something a review of its PR should have found, or takes that back.
// Only offered once a review of the PR was asked for.
export function MissButton({ source, request, layer }: { source: string; request: MissRequest; layer: number | undefined }) {
  const owner = useIsOwner();
  const reviewed = useReviewed(layer);
  const miss = useMiss(source);
  const mark = useMarkMiss();
  const unmark = useUnmarkMiss();
  if (!owner || !reviewed) {
    return null;
  }
  const busy = mark.isPending || unmark.isPending;
  const error = mark.error ?? unmark.error;
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="pointer-coarse:h-11"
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
