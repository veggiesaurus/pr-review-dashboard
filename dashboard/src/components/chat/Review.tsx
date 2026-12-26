import { Crosshair, Ellipsis, Layers, MessagesSquare, ScanSearch, ShieldCheck } from "lucide-react";
import { Fragment } from "react";
import type { Message } from "shared/messages";
import {
  alike,
  covers,
  fixable,
  REVIEW_EFFORTS,
  REVIEWER_NAME,
  REVIEWERS,
  type ReviewEffort,
  type Reviewer,
  STANDINGS,
  standing,
} from "shared/reviews";

import { useChatStore } from "src/components/chat/chat.store";
import { jumpTo, oneLine, shortLabel } from "src/components/chat/notes";
import { RateFinding, SuggestReviewMd } from "src/components/chat/Rating";
import { FindingBadges, RunningReview, SeverityBadge, StateBadge } from "src/components/chat/ThreadBlock";
import { type ClaudeThread, useThreads } from "src/components/chat/useThreads";
import { MessageText } from "src/components/links/Markdown";
import { Button } from "src/components/ui/button";
import { ButtonGroup } from "src/components/ui/button-group";
import { BLOCK_LIST, Block, Summary } from "src/components/ui/disclosure";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "src/components/ui/dropdown-menu";
import { errorText, useFixRecommended, useRequestReview } from "src/queries/messages.mutation";
import { useLayer, useReview } from "src/queries/review.query";
import { useReviewers } from "src/queries/reviewers.query";
import { progressKeys, useTickedCount } from "src/store/ticks.store";
import { cn } from "src/utils/cn";

const layerOf = (message: Message) => ("layer" in message.anchor ? message.anchor.layer : undefined);

type Kind = { security?: boolean; by?: Reviewer };

// The newest code review by one reviewer, or security review, of one PR, or with layer undefined of the whole stack,
// that hasn't been archived: the user's request and the findings on that PR (on every layer for the stack), those the
// user dismissed among them, in the order of where they stand. Those the check refuted are apart.
function useLatestReview(layer: number | undefined, { security = false, by = "claude" }: Kind = {}) {
  const { threads, archived } = useThreads();
  const request = threads.findLast(
    t =>
      t.root.review &&
      t.root.from === "user" &&
      Boolean(t.root.review.security) === security &&
      (t.root.by ?? "claude") === by &&
      (layer === undefined ? t.root.review.stack !== undefined : covers(t.root, layer)),
  );
  const all = [...threads, ...archived.filter(t => t.root.review?.dismissed || standing(t.root) === "refuted")]
    .filter(
      (t): t is ClaudeThread =>
        t.root.from === "claude" && t.root.review?.n === request?.root.review?.n && (layer === undefined || layerOf(t.root) === layer),
    )
    .sort((a, b) => STANDINGS.indexOf(standing(a.root)) - STANDINGS.indexOf(standing(b.root)));
  const refuted = all.filter(t => standing(t.root) === "refuted");
  return { request, findings: all.filter(t => !refuted.includes(t)), refuted };
}

const DEFAULT_EFFORT: ReviewEffort = "medium";

// Asks for a code review of this PR, or with no layer of the whole stack in one run. The button itself asks Claude, with
// the code-review skill at medium effort; the menu joined to its right has Claude's other efforts, and as extras,
// where there is an agy to run them, Gemini's and both together's. One reviewer at work doesn't hold up the other. The button stays quiet until
// every guide section it covers is ticked: a review read first narrows where its reader looks.
export function ReviewButton({ layer }: { layer?: number }) {
  const stack = layer === undefined;
  const claude = useLatestReview(layer).request;
  const gemini = useLatestReview(layer, { by: "gemini" }).request;
  const both = useLatestReview(layer, { by: "both" }).request;
  const reviewers = useReviewers();
  const ask = useRequestReview();
  const layers = useReview().data?.layers ?? [];
  const shown = layers.filter(item => stack || item.id === layer);
  const keys = shown.flatMap(progressKeys);
  const read = useTickedCount(keys) === keys.length;
  const variant = read ? "default" : "outline";
  // A review of the stack covers every layer, so one running anywhere holds that reviewer's other buttons too.
  const runningOf = (request?: ClaudeThread) => (request && !request.root.resolved ? request.root.review?.n : undefined);
  const running = { claude: runningOf(claude), gemini: runningOf(gemini), both: runningOf(both) };
  // The running review that has one of these reviewers at work, if any.
  const holder = (by: Reviewer) => REVIEWERS.find(other => alike(by, other) && running[other] !== undefined);
  const busy = (by: Reviewer) => holder(by) !== undefined || ask.isPending;
  const held = running.claude ?? running.both;
  const offered = REVIEWERS.filter(by => by === "claude" || reviewers?.[by]);
  const what = stack ? "the whole stack" : "this pull request";
  const send = (effort: ReviewEffort, by: Reviewer = "claude") =>
    ask.mutate({ ...(layer === undefined ? { stack: true } : { layer }), effort, by });
  return (
    <span className="flex flex-wrap items-center justify-end gap-2">
      {ask.isError && <span className="text-danger text-sm">{errorText(ask.error, "That didn't go through.")}</span>}
      <ButtonGroup>
        <Button
          size="sm"
          variant={variant}
          disabled={busy("claude")}
          title={`Claude reviews ${what} at ${DEFAULT_EFFORT} effort`}
          onClick={() => send(DEFAULT_EFFORT)}
        >
          {stack ? <Layers /> : <ScanSearch />}
          {held !== undefined ? `Review ${held} running…` : stack ? "Review the stack" : "Claude Review"}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              size="sm"
              variant={variant}
              // The group drops the border between its parts, so the primary pair is divided by a shadow.
              className={cn(
                "px-2",
                variant === "default" && "shadow-[inset_1px_0_0_color-mix(in_oklch,var(--primary-foreground)_35%,transparent)]",
              )}
              disabled={offered.every(busy)}
              aria-label="Review options"
            >
              <Ellipsis />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent>
            {offered.map((by, i) => {
              const at = holder(by);
              const name = `${REVIEWER_NAME[by]}'s review effort`;
              return (
                <Fragment key={by}>
                  {i > 0 && <DropdownMenuSeparator />}
                  <DropdownMenuGroup aria-label={name}>
                    <DropdownMenuLabel className="flex justify-between gap-6">
                      <span>{at ? `${REVIEWER_NAME[at]}'s review is running` : name}</span>
                      {by === "claude" && !at && <span className="font-normal">default {DEFAULT_EFFORT}</span>}
                    </DropdownMenuLabel>
                    {/* A row each, so the menu fits a phone. */}
                    <div className="flex">
                      {REVIEW_EFFORTS.map(effort => (
                        <DropdownMenuItem
                          key={effort}
                          className="flex-1 justify-center px-3"
                          disabled={busy(by)}
                          onSelect={() => send(effort, by)}
                        >
                          {effort}
                        </DropdownMenuItem>
                      ))}
                    </div>
                  </DropdownMenuGroup>
                </Fragment>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </ButtonGroup>
    </span>
  );
}

// Asks Claude to run the security-review skill. It reviews against the default branch, so on a stack one run covers
// every layer, and the button asks for that wherever it is.
export function SecurityButton({ layer }: { layer: number }) {
  const { request } = useLatestReview(layer, { security: true });
  const ask = useRequestReview();
  const stack = (useReview().data?.layers.length ?? 0) > 1;
  const running = request && !request.root.resolved ? request.root.review?.n : undefined;
  const label =
    running !== undefined ? `Security review ${running} running…` : stack ? "Security review of the whole stack" : "Security review";
  return (
    <Button
      size="sm"
      variant="outline"
      className="px-2"
      disabled={running !== undefined || ask.isPending}
      title={ask.isError ? errorText(ask.error, "That didn't go through.") : label}
      aria-label={label}
      onClick={() => ask.mutate({ security: true })}
    >
      <ShieldCheck className={cn(ask.isError && "text-danger")} />
    </Button>
  );
}

function OpenThread({ id }: { id: string }) {
  const openThread = useChatStore(state => state.openThread);
  return (
    <button
      type="button"
      title="Open this finding's thread"
      aria-label="Open this finding's thread"
      className="hit ml-1 inline-flex cursor-pointer align-middle text-muted-foreground hover:text-primary"
      onClick={() => openThread(id)}
    >
      <MessagesSquare className="size-3.5" />
    </button>
  );
}

// Which findings are folded away under the serious ones: those neither rated high nor called worth fixing before the
// merge by the check. One with no severity might be serious, so it isn't.
const small = ({ root }: ClaudeThread) =>
  ["medium", "low"].includes(root.review?.severity ?? "") && root.review?.checked?.worth !== "before_merge";

const NOTE = "mt-1.5 text-sm text-muted-foreground";

// One finding in a review's list: whether Claude says to act on it, where it is, what it says, and what has become of it.
function Finding({ root }: { root: Message }) {
  const review = useReview().data;
  const open = standing(root) === "open";
  return (
    <li className={cn(!open && "text-muted-foreground")}>
      {root.review?.recommended && open && <b className="font-semibold">Act on this: </b>}
      {root.anchor.loc && (
        <>
          <button
            type="button"
            className="cursor-pointer font-mono text-xs underline decoration-dotted decoration-muted-foreground underline-offset-[3px] hover:text-primary"
            onClick={() => jumpTo(root.anchor, review)}
          >
            <Crosshair className="mr-1 inline size-3" />
            {shortLabel(root.anchor)}
          </button>{" "}
        </>
      )}
      {oneLine(root.text.split("\n")[0] ?? "")} {/* Kept together, so the button isn't left on a line of its own. */}
      <span className="inline-flex max-w-full flex-wrap items-center gap-1 align-middle">
        <SeverityBadge message={root} />
        <StateBadge state={root.state} />
        <FindingBadges message={root} />
        <RateFinding finding={root} className="ml-1" />
        <OpenThread id={root.id} />
      </span>
    </li>
  );
}

// What the latest review found, in the same list as the other things to settle: Claude's recommendation, how many
// findings stand where, then the serious ones. The smaller ones and those the check refuted are folded under them.
export function ReviewBlock({ layer, security = false, by = "claude" }: { layer: number } & Kind) {
  const fix = useFixRecommended();
  const { request, findings, refuted } = useLatestReview(layer, { security, by });
  const repo = useLayer(layer)?.meta.repo;
  const n = request?.root.review?.n;
  if (!request || n === undefined) {
    return null;
  }
  // A review of the whole stack shows here with this PR's findings, and fixes them a layer at a time.
  const ofStack = request.root.review?.stack !== undefined;
  // On one the server runs, the session may have said something too.
  const { background, answer: answered, failed: stopped } = request.root.review ?? {};
  const answer = background ? request.replies.find(m => m.id === answered) : request.replies.findLast(m => m.from === "claude");
  const name = REVIEWER_NAME[by];
  // One that couldn't run, or was cancelled: its answer is why.
  const failed = answer !== undefined && (background ? stopped === true : request.root.state === "declined");
  const counts = STANDINGS.map(name => ({ name, count: findings.filter(t => standing(t.root) === name).length })).filter(c => c.count);
  const smaller = findings.filter(small);
  const serious = findings.filter(t => !small(t));
  const toActOn = smaller.filter(t => t.root.review?.recommended && standing(t.root) === "open").length;
  // The same findings the server sends: recommended, with nothing asked of them still waiting on an answer.
  const toFix = findings.filter(t => t.root.review?.recommended && fixable(t.root, t.replies)).length;
  return (
    <Block
      tone={
        findings.some(t => standing(t.root) === "open" && t.root.review?.severity === "high")
          ? "bad"
          : findings.some(t => standing(t.root) === "open")
            ? "warn"
            : answer && !failed
              ? "good"
              : "quiet"
      }
      title={`${name}'s ${security ? "security " : ""}review${ofStack ? " of the stack" : ""}${failed ? " didn't finish" : answer ? ` (${findings.length}${ofStack ? " on this PR" : ""})` : ""}`}
      note={
        <>
          {answer ? (
            <MessageText text={answer.text} layer={layer} className={NOTE} />
          ) : (
            <p className={NOTE}>
              {security ? "Claude is running a security review of" : `${name} ${by === "both" ? "are" : "is"} reviewing`}{" "}
              {ofStack ? "the whole stack" : "this pull request"}. Findings show here {background ? "when it's done" : "as they arrive"}.
            </p>
          )}
          <RunningReview n={n} className="mt-1.5" />
          {answer && !failed && findings.length === 0 && (
            <p className={NOTE}>No findings isn't a pass: a review like this catches a minority of what people flag.</p>
          )}
          {findings.length > 0 && (
            <p className={cn(NOTE, "flex flex-wrap items-center gap-x-3 gap-y-1.5")}>
              {counts.map(c => `${c.count} ${c.name}`).join(", ")}
              {serious.length === 0 && answer && !failed && " (none serious)"}
              {toFix > 0 && (
                <Button
                  size="sm"
                  variant="outline"
                  className="text-foreground"
                  disabled={fix.isPending}
                  onClick={() => fix.mutate({ n, layer: ofStack ? layer : undefined })}
                >
                  Fix recommended ({toFix})
                </Button>
              )}
            </p>
          )}
          {answer && !failed && repo && !security && (
            <p className={NOTE}>
              <SuggestReviewMd layer={layer} repo={repo} />
            </p>
          )}
        </>
      }
      after={
        <>
          {smaller.length > 0 && (
            <details className="mt-1.5 text-sm">
              <Summary>
                {smaller.length} smaller {smaller.length === 1 ? "problem" : "problems"}
                {toActOn > 0 && `, ${toActOn} to act on`}
              </Summary>
              <ul className={BLOCK_LIST}>
                {smaller.map(({ root }) => (
                  <Finding key={root.id} root={root} />
                ))}
              </ul>
            </details>
          )}
          {refuted.length > 0 && (
            <details className="mt-1.5 text-muted-foreground text-sm">
              <Summary>
                {refuted.length} {refuted.length === 1 ? "finding" : "findings"} the check refuted
              </Summary>
              <ul className={BLOCK_LIST}>
                {refuted.map(({ root }) => (
                  <li key={root.id}>
                    {root.anchor.loc && <span className="font-mono text-xs">{shortLabel(root.anchor)}</span>}{" "}
                    {oneLine(root.text.split("\n")[0] ?? "")} <OpenThread id={root.id} />
                    <MessageText text={`Refuted: ${root.review?.checked?.why ?? ""}`} layer={layer} className="mt-0.5" />
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      }
    >
      {serious.map(({ root }) => (
        <Finding key={root.id} root={root} />
      ))}
    </Block>
  );
}
