import { useState } from "react";
import type { Anchor } from "shared/messages";

import { composerText, saveComposerText, useChatStore } from "src/components/chat/chat.store";
import { MarkdownEditor } from "src/components/chat/MarkdownEditor";
import { describe } from "src/components/chat/notes";
import { Screenshots, useScreenshots } from "src/components/chat/Screenshots";
import { SEND_KEYS } from "src/components/chat/SendControls";
import { ClaudeMark, GithubMark } from "src/components/ui/brands";
import { Button } from "src/components/ui/button";
import { useCommentOnLine, useComments } from "src/queries/comments.query";
import { useIsOwner } from "src/queries/me.query";
import { errorText, useAddMessage } from "src/queries/messages.mutation";
import { useLayer, useReview } from "src/queries/review.query";
import { anchorKey } from "src/utils/anchors";

// What is typed goes to Claude now or, for the owner on a line of a pull request, onto GitHub as a comment. It is kept
// in this browser as it is typed, so a reload doesn't lose it.
// bare leaves out the line saying what it is about, for where the drawer already says so.
export function Composer({
  anchor,
  label,
  bare = false,
  autoFocus = true,
}: {
  anchor: Anchor;
  label?: string;
  bare?: boolean;
  autoFocus?: boolean;
}) {
  const [text, setText] = useState(() => composerText(anchor));
  const close = useChatStore(state => state.closeComposer);
  const review = useReview().data;
  const add = useAddMessage();
  const shots = useScreenshots();
  // The owner can also put what is typed on a line straight onto the pull request, as their own GitHub comment.
  const layerId = "layer" in anchor && anchor.layer !== undefined ? anchor.layer : 0;
  const layer = useLayer(layerId);
  const owner = useIsOwner();
  const onLine = anchor.kind === "line" && owner && Boolean(layer?.capabilities.github);
  const { data: comments } = useComments(layerId, onLine);
  const toGithub = onLine && comments?.canPost ? comments : null;
  const github = useCommentOnLine(layerId);
  const empty = text.trim() === "";
  const blocked = empty || add.isPending || github.isPending || shots.uploading;
  const where = label ?? describe(anchor, review);

  const done = () => {
    saveComposerText(anchor, "");
    setText("");
    shots.clear();
    if (anchor.kind === "line") {
      close();
    }
  };
  const update = (value: string) => {
    setText(value);
    saveComposerText(anchor, value);
  };
  const cancel = () => {
    saveComposerText(anchor, "");
    close();
  };
  const toClaude = () => {
    if (!blocked) {
      add.mutate({ kind: "chat", text, anchor, ...(shots.images.length && { images: shots.images }) }, { onSuccess: done });
    }
  };
  const comment = () => {
    if (!blocked && toGithub && anchor.kind === "line" && shots.images.length === 0) {
      github.mutate({ anchor, body: text }, { onSuccess: done });
    }
  };

  return (
    <div className="grid gap-2 border-y bg-card px-3 py-2.5 font-sans" {...shots.handlers}>
      {!bare && <p className="font-mono text-muted-foreground text-xs [overflow-wrap:anywhere]">{where}</p>}
      <MarkdownEditor
        autoFocus={autoFocus}
        value={text}
        onChange={update}
        onSend={toClaude}
        onEscape={close}
        onFiles={shots.take}
        sendKey="mod-enter"
        label={`Message about ${where}`}
        placeholder={toGithub ? "A question for Claude, or a comment for GitHub" : "A question for Claude"}
        className="[&_.ProseMirror]:min-h-16"
        github={toGithub ? { layer: layerId, people: toGithub.people } : undefined}
      />
      <Screenshots ids={shots.images} onRemove={shots.remove} />
      <div className="flex flex-wrap items-center justify-end gap-2">
        {shots.uploading && <span className="mr-auto text-muted-foreground text-sm">Attaching…</span>}
        {shots.error && <span className="mr-auto text-danger text-sm">{shots.error}</span>}
        {add.isError && <span className="mr-auto text-danger text-sm">{errorText(add.error, "That didn't go through.")}</span>}
        {github.isError && <span className="mr-auto text-danger text-sm">{errorText(github.error, "GitHub didn't take it.")}</span>}
        <Button size="sm" variant="ghost" className="px-2 pointer-coarse:h-11" onClick={cancel}>
          Cancel
        </Button>
        {toGithub && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="pointer-coarse:h-11"
            onClick={comment}
            disabled={blocked || shots.images.length > 0}
            title={
              shots.images.length > 0
                ? "Screenshots can't go to GitHub from here; remove them or add them on GitHub"
                : `Posts it on the pull request now, as @${toGithub.login ?? "your gh login"}. Claude doesn't see it.`
            }
          >
            <GithubMark />
            {github.isPending ? "Posting…" : "Post to GitHub"}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          className="pointer-coarse:h-11"
          onClick={toClaude}
          disabled={blocked}
          title={`Claude acts on it now (${SEND_KEYS})`}
        >
          <ClaudeMark />
          Send to Claude
        </Button>
      </div>
    </div>
  );
}

// Where a composer for this anchor opens, such as under a line; renders nothing until it is opened for it.
export function ComposerSlot({ anchor }: { anchor: Anchor }) {
  const key = anchorKey(anchor);
  const open = useChatStore(state => (state.composer ? anchorKey(state.composer) === key : false));
  return open ? <Composer anchor={anchor} /> : null;
}
