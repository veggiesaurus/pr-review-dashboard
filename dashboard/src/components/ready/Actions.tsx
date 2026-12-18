import { MessagesSquare, Play, WandSparkles } from "lucide-react";
import type { ReactNode } from "react";
import type { Message, SkillAction } from "shared/messages";

import { useChatStore } from "src/components/chat/chat.store";
import { useThreads } from "src/components/chat/useThreads";
import { MessageText } from "src/components/links/Markdown";
import { TriedAnswer } from "src/components/ready/Tried";
import { Button } from "src/components/ui/button";
import { Block, type BlockTone } from "src/components/ui/disclosure";
import { useIsOwner } from "src/queries/me.query";
import { errorText, useRequestAction } from "src/queries/messages.mutation";
import { useReview } from "src/queries/review.query";
import { cn } from "src/utils/cn";

const layerOf = (message: Message) => ("layer" in message.anchor ? message.anchor.layer : undefined);

// The owner's newest Simplify or Run request on one PR that hasn't been archived, with Claude's answer to it.
function useLatestAction(layer: number, skill: SkillAction) {
  const { threads } = useThreads();
  const request = threads.findLast(t => t.root.from === "user" && t.root.action?.skill === skill && layerOf(t.root) === layer);
  return { request, answer: request?.replies.findLast(m => m.from === "claude") };
}

const BUTTON: Record<SkillAction, { icon: ReactNode; label: string; running: string }> = {
  simplify: {
    icon: <WandSparkles />,
    label: "Simplify: Claude cleans up this pull request's code in your checkout, unstaged",
    running: "Simplify running…",
  },
  run: {
    icon: <Play />,
    label: "Run the app: Claude launches it at this head and shows the change working",
    running: "Run in progress…",
  },
};

// Asks Claude to run Claude Code's simplify or run skill on this PR, one at a time for each.
export function ActionButton({ layer, skill }: { layer: number; skill: SkillAction }) {
  const { request } = useLatestAction(layer, skill);
  const ask = useRequestAction();
  const running = request !== undefined && !request.root.resolved;
  const label = running ? BUTTON[skill].running : BUTTON[skill].label;
  if (!useIsOwner()) {
    return null;
  }
  return (
    <Button
      size="sm"
      variant="outline"
      className={cn("px-2", ask.isError && "text-danger")}
      disabled={running || ask.isPending}
      title={ask.isError ? errorText(ask.error, "That didn't go through.") : label}
      aria-label={label}
      onClick={() => ask.mutate({ layer, skill })}
    >
      {BUTTON[skill].icon}
    </Button>
  );
}

const NOTE = "mt-1.5 text-sm text-muted-foreground";

// What came of the latest Simplify or Run on this PR, beside the reviews in the ready check.
export function ActionBlock({ layer, skill }: { layer: number; skill: SkillAction }) {
  const head = useReview().data?.layers.find(item => item.id === layer)?.meta.headSha ?? "";
  const openThread = useChatStore(state => state.openThread);
  const { request, answer } = useLatestAction(layer, skill);
  if (!request) {
    return null;
  }
  const { state } = request.root;
  const earlier = request.root.action?.head !== head;
  const tone: BlockTone =
    state === "declined" || answer?.tried?.outcome === "failed"
      ? "warn"
      : answer?.tried?.outcome === "blocked"
        ? "quiet"
        : request.root.resolved
          ? "good"
          : "quiet";
  const thread = (
    <button
      type="button"
      title="Open its thread"
      aria-label="Open its thread"
      className="hit ml-1 inline-flex cursor-pointer align-middle text-muted-foreground hover:text-primary"
      onClick={() => openThread(request.root.id)}
    >
      <MessagesSquare className="size-3.5" />
    </button>
  );
  return (
    <Block
      tone={tone}
      title={skill === "simplify" ? "Claude's cleanups" : "Claude ran the app"}
      note={
        <>
          {!answer && (
            <p className={NOTE}>
              {skill === "simplify"
                ? "Claude is simplifying this pull request's code in your checkout."
                : "Claude is launching the app at this head to show the change working."}
              {thread}
            </p>
          )}
          {answer && skill === "run" && <TriedAnswer answer={answer} layer={layer} head={head} open ran />}
          {answer && !answer.tried && <MessageText text={answer.text} layer={layer} className={NOTE} />}
          {answer && (
            <p className={NOTE}>
              {earlier && !answer.tried && "Before the latest changes. "}
              {skill === "simplify" &&
                state === "done" &&
                "Its edits are in your checkout, unstaged: the eye on a changed line previews them. "}
              {thread}
            </p>
          )}
        </>
      }
    >
      {null}
    </Block>
  );
}
